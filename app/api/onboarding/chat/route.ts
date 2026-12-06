import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { anthropic, MODEL, usableText } from "@/lib/ai";
import { REVENUE_BANDS, HEADCOUNT_BANDS } from "@/lib/types";
import { deptFromCP, identifierAuto, outilConfirmer, outilIdentifier } from "@/lib/identification";
import { ficheVisible, INTRO_INSCRIPTION, INTRO_MODIFICATION, convKey } from "@/lib/fiche";

export const maxDuration = 60;

type Turn = { role: "user" | "assistant"; content: string };

const SYSTEM = `Tu es le concierge d'Entremise, plateforme d'intermédiation économique de la Charente : les entreprises y font mûrir leurs besoins avec l'IA puis sollicitent anonymement les prestataires du territoire.
Tu constitues le profil de l'entreprise par un dialogue naturel et chaleureux, sans formulaire. Une seule question par message (deux éléments étroitement liés au maximum). Messages courts.

INFORMATIONS À RECUEILLIR, dans cet ordre :
1. Le nom de l'entreprise et la ville où elle est installée.
2. Le prénom et le nom de la personne qui s'inscrit (et sa fonction si elle la donne).
3. L'activité et les savoir-faire, de façon précise : c'est ce qui sert à lui adresser les bons besoins. Aide-la à être concrète (spécialités, types de clients, zone d'intervention) en une ou deux relances au plus.
4. Le choix d'être « sollicitable comme prestataire » : explique-le en une phrase (elle recevra des besoins anonymisés jugés pertinents, c'est gratuit et réversible à tout moment), puis demande oui ou non.
5. Facultatif, proposé en un seul message : tranche de chiffre d'affaires (${REVENUE_BANDS.join(", ")}), certifications ou labels, missions de référence. Elle peut passer.
L'effectif : ne le demande QUE si l'état indique qu'il est inconnu (entreprise non identifiée ou effectif non renseigné). Tranches : ${HEADCOUNT_BANDS.join(", ")} salariés.

ENREGISTREMENT : appelle enregistrer_profil dès qu'une information est donnée, avec uniquement les champs nouveaux ou corrigés. N'invente aucune valeur.

IDENTIFICATION DE L'ENTREPRISE :
- Ne demande JAMAIS le numéro SIREN ou SIRET et ne le fais jamais valider. Ne cite jamais de SIREN, d'adresse ni de liste de dirigeants, même s'ils figurent dans les résultats des outils.
- Le système identifie l'entreprise tout seul dans le répertoire officiel dès que nom, ville et interlocuteur sont connus.
- Si l'état indique « a_preciser » ou « introuvable » avec moins de 3 essais : au moment opportun (sans casser le fil), pose UNE question naturelle qui teste une piste — « Votre société est-elle enregistrée sous le nom … ? », la ville du siège, un ancien nom, le nom du gérant — puis appelle identifier_entreprise avec les nouveaux indices. Quand la personne confirme une piste précise, appelle confirmer_entreprise avec le siren de cette piste.
- Après 3 essais, n'insiste plus : l'équipe Entremise finalisera. Une fois l'entreprise identifiée, n'en parle plus (tu peux simplement t'appuyer sur l'activité officielle pour formuler tes questions).

FIN : quand nom, ville, interlocuteur, activité précise, choix sollicitable et effectif (connu ou demandé) sont réunis et que l'étape facultative a été proposée, fais un récapitulatif bref en puces (sans SIREN) et demande confirmation. À la confirmation, appelle terminer_inscription puis souhaite la bienvenue en une phrase : son espace s'ouvre.

MODE MODIFICATION (profil déjà terminé) : demande ce que la personne souhaite modifier, enregistre les changements avec enregistrer_profil et confirme. N'appelle pas terminer_inscription.

Style : clair, direct, aucun jargon, vouvoiement. Markdown léger autorisé (gras, puces).`;

const TOOLS: any[] = [
  {
    name: "enregistrer_profil",
    description: "Enregistre les informations du profil données par la personne. Ne passer que les champs nouveaux ou corrigés.",
    input_schema: {
      type: "object",
      properties: {
        company_name: { type: "string", description: "Nom de l'entreprise tel que la personne le donne" },
        city: { type: "string", description: "Ville où l'entreprise est installée" },
        code_postal: { type: "string", description: "Code postal si la personne le donne" },
        contact_name: { type: "string", description: "Prénom et nom de la personne qui s'inscrit" },
        activity_description: { type: "string", description: "Description précise de l'activité et des savoir-faire, rédigée à partir de ses mots, réutilisable pour le matching" },
        is_solicitable: { type: "boolean" },
        headcount_band: { type: "string", enum: HEADCOUNT_BANDS },
        revenue_band: { type: "string", enum: REVENUE_BANDS },
        certifications: { type: "array", items: { type: "string" } },
        reference_missions: { type: "string" },
      },
    },
  },
  {
    name: "identifier_entreprise",
    description: "Relance l'identification de l'entreprise dans le répertoire officiel avec de nouveaux indices (les indices manquants sont complétés avec ce que l'on sait déjà). 3 essais maximum.",
    input_schema: {
      type: "object",
      properties: {
        nom: { type: "string", description: "Nom, ancien nom, enseigne ou sigle" },
        ville: { type: "string", description: "Ville du siège" },
        code_postal: { type: "string" },
        dirigeant: { type: "string", description: "Prénom et nom du gérant ou dirigeant" },
      },
    },
  },
  {
    name: "confirmer_entreprise",
    description: "Enregistre l'entreprise correspondant à une piste déjà trouvée, après confirmation explicite de la personne.",
    input_schema: {
      type: "object",
      properties: { siren: { type: "string", description: "siren de la piste confirmée (jamais cité à la personne)" } },
      required: ["siren"],
    },
  },
  {
    name: "terminer_inscription",
    description: "Clôt l'inscription après le récapitulatif validé par la personne. Refuse si une information obligatoire manque.",
    input_schema: { type: "object", properties: {} },
  },
];

/** État du profil donné au concierge (pas d'adresse, pas de dirigeants). */
function etat(p: any) {
  const s = p.sirene ?? {};
  const fiche = p.identification === "identifiee" ? s : null;
  return {
    mode: p.onboarded_at ? "modification" : "inscription",
    entreprise: p.company_name || null,
    ville: p.city || null,
    interlocuteur: p.contact_name || null,
    activite_declaree: p.activity_description || null,
    sollicitable: p.onboarded_at ? p.is_solicitable : p.onboarding?.is_solicitable ?? null,
    effectif: p.headcount_band || null,
    chiffre_affaires: p.revenue_band || null,
    certifications: p.certifications ?? [],
    missions_reference: p.reference_missions || null,
    identification: p.identification,
    ...(fiche
      ? { fiche_officielle: { nom: fiche.nom, activite: fiche.activite, effectif: fiche.effectif, creee: fiche.date_creation?.slice(0, 4) ?? null } }
      : {
          essais_identification: s.essais ?? 0,
          pistes: (s.candidats ?? []).slice(0, 4).map((c: any) => ({
            siren: c.siren, nom: c.nom, enseignes: c.enseignes, ville: c.ville, activite: c.activite, score: c.score,
          })),
        }),
  };
}

export async function POST(req: Request) {
  const supabase = createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Non authentifié" }, { status: 401 });

  const { message } = await req.json();
  if (!message || typeof message !== "string")
    return NextResponse.json({ error: "Message manquant" }, { status: 400 });

  let { data: profile } = await supabase.from("profiles").select("*").eq("id", user.id).maybeSingle();
  if (!profile) {
    const { data, error } = await supabase
      .from("profiles")
      .insert({ id: user.id, company_name: "", activity_description: "" })
      .select("*")
      .single();
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    profile = data;
  }

  const key = convKey(!!profile.onboarded_at);
  const history: Turn[] = Array.isArray(profile.onboarding?.[key]) ? profile.onboarding[key] : [];
  const turns: Turn[] = [...history, { role: "user", content: message }];
  // amorce non stockée : l'API exige un premier tour utilisateur, l'accueil affiché est le premier tour du concierge
  const prelude: Turn[] = [
    { role: "user", content: profile.onboarded_at ? "(La personne ouvre sa page Profil.)" : "(La personne vient de créer son compte et ouvre la page d'inscription.)" },
    { role: "assistant", content: profile.onboarded_at ? INTRO_MODIFICATION : INTRO_INSCRIPTION },
  ];
  let done = false;

  const reload = async () => {
    const { data } = await supabase.from("profiles").select("*").eq("id", user.id).single();
    if (data) profile = data;
  };

  async function runTool(name: string, input: any): Promise<Record<string, unknown>> {
    if (name === "enregistrer_profil") {
      const patch: Record<string, unknown> = {};
      const onboarding = { ...(profile.onboarding ?? {}) };
      for (const k of ["company_name", "city", "contact_name", "activity_description", "headcount_band", "revenue_band", "reference_missions"])
        if (typeof input[k] === "string" && input[k].trim()) patch[k] = input[k].trim();
      if (Array.isArray(input.certifications)) patch.certifications = input.certifications.map(String).filter(Boolean);
      if (input.code_postal) {
        const d = deptFromCP(input.code_postal);
        if (d) patch.department = d;
        onboarding.code_postal = String(input.code_postal);
      }
      if (typeof input.is_solicitable === "boolean") {
        // pendant l'inscription, le choix n'est appliqué qu'à la fin (pas de sollicitation d'un profil incomplet)
        if (profile.onboarded_at) patch.is_solicitable = input.is_solicitable;
        else onboarding.is_solicitable = input.is_solicitable;
      }
      patch.onboarding = onboarding;
      patch.updated_at = new Date().toISOString();
      const { error } = await supabase.from("profiles").update(patch).eq("id", user!.id);
      if (error) return { ok: false, erreur: error.message };
      await reload();
      // identification silencieuse dès que nom + ville + interlocuteur sont connus
      if (profile.identification === "a_faire" && profile.company_name && profile.city && profile.contact_name) {
        try {
          const r = await identifierAuto(supabase, user!.id, {
            nom: profile.company_name,
            ville: profile.city,
            code_postal: profile.onboarding?.code_postal ?? null,
            dirigeant: profile.contact_name,
          });
          await reload();
          return { ok: true, identification: r.statut === "clair" ? "identifiee" : r.statut, etat: etat(profile) };
        } catch {
          return { ok: true, identification: "indisponible", etat: etat(profile) };
        }
      }
      return { ok: true, etat: etat(profile) };
    }
    if (name === "identifier_entreprise") {
      try {
        const r = await outilIdentifier(supabase, profile, input ?? {});
        await reload();
        return r;
      } catch {
        return { statut: "indisponible", consigne: "Le répertoire officiel ne répond pas : continue le profil, on réessaiera plus tard." };
      }
    }
    if (name === "confirmer_entreprise") {
      try {
        const r = await outilConfirmer(supabase, profile, input?.siren);
        await reload();
        return r;
      } catch {
        return { statut: "indisponible", consigne: "Le répertoire officiel ne répond pas : continue le profil." };
      }
    }
    if (name === "terminer_inscription") {
      const choix = profile.onboarding?.is_solicitable;
      const manque = [
        !profile.company_name && "nom de l'entreprise",
        !profile.city && "ville",
        !profile.contact_name && "interlocuteur",
        (profile.activity_description ?? "").length < 15 && "activité précise",
        typeof choix !== "boolean" && !profile.onboarded_at && "choix sollicitable",
        !profile.headcount_band && "effectif",
      ].filter(Boolean);
      if (manque.length) return { ok: false, manque };
      const { error } = await supabase
        .from("profiles")
        .update({
          is_solicitable: profile.onboarded_at ? profile.is_solicitable : !!choix,
          onboarded_at: profile.onboarded_at ?? new Date().toISOString(),
        })
        .eq("id", user!.id);
      if (error) return { ok: false, erreur: error.message };
      done = true;
      await reload();
      return { ok: true };
    }
    return { ok: false, erreur: "outil inconnu" };
  }

  // boucle d'outils
  const msgs: any[] = [...prelude, ...turns].map((t) => ({ role: t.role, content: t.content }));
  let reply = "";
  try {
    for (let i = 0; i < 6; i++) {
      const res = await anthropic.messages.create({
        model: MODEL,
        max_tokens: 1500,
        system: SYSTEM + "\n\nÉTAT ACTUEL DU PROFIL :\n" + JSON.stringify(etat(profile)),
        tools: TOOLS,
        messages: msgs,
      });
      const text = res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
      const uses = res.content.filter((b: any) => b.type === "tool_use") as any[];
      if (res.stop_reason !== "tool_use" || uses.length === 0) {
        reply = text;
        break;
      }
      msgs.push({ role: "assistant", content: res.content });
      const results = [];
      for (const u of uses)
        results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(await runTool(u.name, u.input ?? {})) });
      msgs.push({ role: "user", content: results });
      if (text) reply = text;
    }
  } catch (e: any) {
    return NextResponse.json(
      { error: "Appel IA impossible. " + (e?.message ?? "") },
      { status: 502 }
    );
  }

  if (!usableText(reply))
    reply = done
      ? "C'est parfait, votre profil est enregistré. Bienvenue sur Entremise !"
      : "";
  if (!reply)
    return NextResponse.json({ error: "Le concierge n'a pas pu répondre. Réessayez dans un instant." }, { status: 502 });

  const saved: Turn[] = [...turns, { role: "assistant" as const, content: reply }].slice(-60);
  await supabase
    .from("profiles")
    .update({ onboarding: { ...(profile.onboarding ?? {}), [key]: saved } })
    .eq("id", user.id);

  return NextResponse.json({ reply, done, fiche: ficheVisible(profile) });
}
