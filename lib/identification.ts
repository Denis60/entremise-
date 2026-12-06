// Identification de l'entreprise à l'inscription, sans SIREN demandé.
// Adaptation à Entremise (table profiles) de la mécanique Club'IA :
// identifierAuto (silencieuse) + outils du concierge identifier_entreprise / confirmer_entreprise.
import type { SupabaseClient } from "@supabase/supabase-js";
import { chercher, evaluer, parSiren, pourConcierge, type Fiche, type Indices } from "@/lib/sirene";

export const MAX_ESSAIS = 3;

/** Département déduit du code postal du siège (Corse : 2A/2B, DOM : 3 chiffres). */
export function deptFromCP(cp: string | null | undefined): string | null {
  const c = String(cp ?? "").trim();
  if (!/^\d{5}$/.test(c)) return null;
  if (c.startsWith("97") || c.startsWith("98")) return c.slice(0, 3);
  if (c.startsWith("20")) return Number(c) < 20200 ? "2A" : "2B";
  return c.slice(0, 2);
}

/** Tranche d'effectif Entremise à partir de l'effectif minimal INSEE. */
export function bandFromEffectif(min: number | null | undefined, trancheCode?: string | null): string | null {
  if (min == null || trancheCode === "NN") return null;
  if (min < 10) return "1-9";
  if (min < 50) return "10-49";
  if (min < 250) return "50-249";
  return "250+";
}

type Piste = ReturnType<typeof pourConcierge> & { score: number; raisons: string[] };

const pistes = (candidats: { f: Fiche; score: number; raisons: string[] }[], n = 5): Piste[] =>
  candidats.slice(0, n).map((c) => ({ ...pourConcierge(c.f), score: c.score, raisons: c.raisons }));

/**
 * Enregistre une entreprise identifiée sur le profil.
 * Refuse un doublon (même SIREN déjà inscrit : index unique profiles_siren_key).
 */
export async function enregistrer(
  supabase: SupabaseClient,
  profileId: string,
  fiche: Fiche
): Promise<{ ok: true } | { ok: false; raison: "doublon" | "erreur"; detail?: string }> {
  const { data: cur } = await supabase
    .from("profiles")
    .select("city, headcount_band, department")
    .eq("id", profileId)
    .maybeSingle();
  const { error } = await supabase
    .from("profiles")
    .update({
      siren: fiche.siren,
      identification: "identifiee",
      sirene: fiche,
      department: deptFromCP(fiche.code_postal) ?? cur?.department ?? null,
      city: cur?.city || fiche.ville || null,
      headcount_band: cur?.headcount_band ?? bandFromEffectif(fiche.effectif_min, fiche.tranche_code),
      updated_at: new Date().toISOString(),
    })
    .eq("id", profileId);
  if (error) {
    if (error.code === "23505") {
      await supabase
        .from("profiles")
        .update({ identification: "a_preciser", sirene: { doublon: fiche.siren, candidats: [] } })
        .eq("id", profileId);
      return { ok: false, raison: "doublon" };
    }
    return { ok: false, raison: "erreur", detail: error.message };
  }
  return { ok: true };
}

/** Identification silencieuse dès que nom, ville et interlocuteur sont connus. */
export async function identifierAuto(
  supabase: SupabaseClient,
  profileId: string,
  ind: Indices
): Promise<{ statut: "clair" | "ambigu" | "aucun" | "doublon"; fiche?: Fiche; pistes: Piste[] }> {
  const fiches = await chercher(ind);
  const v = evaluer(fiches, ind);
  if (v.statut === "clair" && v.meilleur) {
    const r = await enregistrer(supabase, profileId, v.meilleur.f);
    if (r.ok) return { statut: "clair", fiche: v.meilleur.f, pistes: [] };
    if (r.raison === "doublon") return { statut: "doublon", pistes: [] };
  }
  const p = pistes(v.candidats);
  await supabase
    .from("profiles")
    .update({
      identification: v.statut === "aucun" ? "introuvable" : "a_preciser",
      sirene: { essais: 0, candidats: p, indices: ind },
    })
    .eq("id", profileId);
  return { statut: v.statut === "clair" ? "ambigu" : v.statut, pistes: p };
}

/** Outil identifier_entreprise : relance avec les nouveaux indices, 3 essais max. */
export async function outilIdentifier(
  supabase: SupabaseClient,
  profile: any,
  args: Indices
): Promise<Record<string, unknown>> {
  if (profile.identification === "identifiee")
    return { statut: "deja_identifiee", consigne: "N'en parle plus." };
  const s = profile.sirene ?? {};
  const essais = Number(s.essais ?? 0);
  if (essais >= MAX_ESSAIS)
    return {
      statut: "introuvable",
      consigne: "Trois essais atteints : ne cherche plus. L'équipe Entremise finalisera l'identification. Continue le profil.",
    };
  // complète les indices manquants avec ce que l'on sait déjà
  const ind: Indices = {
    nom: args.nom || profile.company_name || null,
    ville: args.ville || profile.city || null,
    code_postal: args.code_postal || null,
    dirigeant: args.dirigeant || profile.contact_name || null,
  };
  const fiches = await chercher(ind);
  const v = evaluer(fiches, ind);
  if (v.statut === "clair" && v.meilleur) {
    const r = await enregistrer(supabase, profile.id, v.meilleur.f);
    if (r.ok) return { statut: "identifiee", entreprise: pourConcierge(v.meilleur.f), consigne: "Identifiée. N'en parle plus et continue le profil." };
    if (r.raison === "doublon")
      return { statut: "doublon", consigne: "Cette entreprise a déjà un compte Entremise. Dis-le simplement et indique que l'équipe Entremise reprendra contact ; continue le profil." };
  }
  const n = essais + 1;
  // on garde les pistes déjà connues pour que confirmer_entreprise puisse s'y référer
  const anciennes: Piste[] = Array.isArray(s.candidats) ? s.candidats : [];
  const nouvelles = pistes(v.candidats);
  const fusion = [...nouvelles, ...anciennes.filter((a) => !nouvelles.some((x) => x.siren === a.siren))].slice(0, 8);
  const fin = n >= MAX_ESSAIS;
  await supabase
    .from("profiles")
    .update({
      identification: fin || (v.statut === "aucun" && fusion.length === 0) ? "introuvable" : "a_preciser",
      sirene: { essais: n, candidats: fusion, indices: ind },
    })
    .eq("id", profile.id);
  return {
    statut: fin ? "introuvable" : v.statut,
    essais: n,
    pistes: nouvelles.slice(0, 4),
    consigne: fin
      ? "Trois essais atteints : n'insiste plus. Dis que l'équipe Entremise finalisera l'identification et continue le profil."
      : "Si une piste semble la bonne, pose UNE question naturelle pour la tester (nom, ville du siège, ancien nom, gérant), sans citer de SIREN, d'adresse ni de dirigeants. Appelle confirmer_entreprise seulement après confirmation explicite.",
  };
}

/** Outil confirmer_entreprise : uniquement un SIREN déjà présent dans les pistes. */
export async function outilConfirmer(
  supabase: SupabaseClient,
  profile: any,
  siren: string
): Promise<Record<string, unknown>> {
  const clean = String(siren ?? "").replace(/\D/g, "");
  const connus: Piste[] = Array.isArray(profile.sirene?.candidats) ? profile.sirene.candidats : [];
  if (!connus.some((p) => p.siren === clean))
    return { statut: "refuse", consigne: "Ce SIREN ne fait pas partie des pistes trouvées. Utilise identifier_entreprise." };
  const fiche = await parSiren(clean);
  if (!fiche) return { statut: "erreur", consigne: "Fiche officielle indisponible pour l'instant. Continue le profil ; l'équipe Entremise vérifiera." };
  const r = await enregistrer(supabase, profile.id, fiche);
  if (r.ok) return { statut: "identifiee", entreprise: pourConcierge(fiche), consigne: "Identifiée. N'en parle plus et continue le profil." };
  if (r.raison === "doublon")
    return { statut: "doublon", consigne: "Cette entreprise a déjà un compte Entremise. Dis-le simplement et indique que l'équipe Entremise reprendra contact ; continue le profil." };
  return { statut: "erreur", detail: r.detail };
}
