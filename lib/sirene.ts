// Identification d'une entreprise dans la base SIRENE (API Recherche d'entreprises, ouverte, sans clé).
// Version autonome extraite de Club'IA (dépôt Denis60/bni-transfo-ia, supabase/functions/_shared/sirene.ts) : aucune dépendance, aucune clé.
// Le candidat ne donne jamais son SIREN : on le retrouve à partir du nom, de la ville, de l'activité et du dirigeant.

const API = 'https://recherche-entreprises.api.gouv.fr/search';

export const norm = (s: unknown) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// formes juridiques et mots vides retirés pour comparer les noms
const VIDES = new Set(['sarl', 'sas', 'sasu', 'eurl', 'sa', 'sci', 'snc', 'ei', 'eirl', 'scop', 'selarl', 'societe', 'ste', 'ets', 'etablissements', 'et', 'de', 'des', 'du', 'la', 'le', 'les', 'l', 'd', 'and', 'the']);
const mots = (s: unknown) => norm(s).split(' ').filter((m) => m.length > 1 && !VIDES.has(m));

// tranche d'effectif INSEE → effectif minimal et libellé
const TRANCHES: Record<string, [number, string]> = {
  NN: [0, 'non renseigné'], '00': [0, '0 salarié'], '01': [1, '1 ou 2 salariés'], '02': [3, '3 à 5 salariés'],
  '03': [6, '6 à 9 salariés'], '11': [10, '10 à 19 salariés'], '12': [20, '20 à 49 salariés'], '21': [50, '50 à 99 salariés'],
  '22': [100, '100 à 199 salariés'], '31': [200, '200 à 249 salariés'], '32': [250, '250 à 499 salariés'],
  '41': [500, '500 à 999 salariés'], '42': [1000, '1 000 à 1 999 salariés'], '51': [2000, '2 000 à 4 999 salariés'],
  '52': [5000, '5 000 à 9 999 salariés'], '53': [10000, '10 000 salariés et plus'],
};

export type Fiche = {
  siren: string; nom: string; sigle: string | null; enseignes: string[];
  ville: string; code_postal: string; adresse: string; communes: string[];
  naf: string | null; activite: string | null; tranche_code: string | null; effectif_min: number | null; effectif: string;
  dirigeants: string[]; date_creation: string | null; actif: boolean;
};

// deno-lint-ignore no-explicit-any
function fiche(r: any): Fiche {
  const s = r.siege ?? {};
  // deno-lint-ignore no-explicit-any
  const etabs: any[] = [s, ...(r.matching_etablissements ?? [])];
  const t = r.tranche_effectif_salarie ?? s.tranche_effectif_salarie ?? null;
  const enseignes = Array.from(new Set(etabs.flatMap((e) => [...(e.liste_enseignes ?? []), e.nom_commercial].filter(Boolean)))) as string[];
  return {
    siren: String(r.siren),
    nom: r.nom_raison_sociale ?? String(r.nom_complet ?? '').replace(/\s*\(.*\)\s*$/, ''),
    sigle: r.sigle ?? null,
    enseignes,
    ville: s.libelle_commune ?? s.commune ?? '',
    code_postal: s.code_postal ?? '',
    adresse: s.adresse ?? s.geo_adresse ?? '',
    communes: Array.from(new Set(etabs.map((e) => e.libelle_commune ?? '').filter(Boolean))),
    naf: r.activite_principale ?? s.activite_principale ?? null,
    activite: r.libelle_activite_principale ?? s.libelle_activite_principale
      ?? ((r.activite_principale ?? s.activite_principale) ? `code NAF ${r.activite_principale ?? s.activite_principale}` : null),
    tranche_code: t,
    effectif_min: t && TRANCHES[t] ? TRANCHES[t][0] : null,
    effectif: t && TRANCHES[t] ? TRANCHES[t][1] : 'non renseigné',
    // deno-lint-ignore no-explicit-any
    dirigeants: (r.dirigeants ?? []).map((d: any) => d.type_dirigeant === 'personne morale'
      ? d.denomination ?? '' : `${d.prenoms ?? ''} ${d.nom ?? ''}`.trim()).filter(Boolean).slice(0, 6),
    date_creation: r.date_creation ?? null,
    actif: (r.etat_administratif ?? 'A') === 'A',
  };
}

async function appel(params: Record<string, string>): Promise<Fiche[]> {
  const u = new URL(API);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  if (!u.searchParams.has('per_page')) u.searchParams.set('per_page', '10');
  for (let essai = 0; essai < 2; essai++) {
    const r = await fetch(u, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(12_000) });
    if (r.status === 429) { await new Promise((ok) => setTimeout(ok, 1200)); continue; }
    if (!r.ok) throw new Error(`SIRENE : HTTP ${r.status}`);
    const d = await r.json();
    return (d.results ?? []).map(fiche);
  }
  throw new Error('SIRENE : trop de requêtes');
}

export type Indices = { nom?: string | null; ville?: string | null; code_postal?: string | null; dirigeant?: string | null; activite?: string | null };

// recherche large : nom seul, nom + ville, nom du dirigeant
export async function chercher(ind: Indices): Promise<Fiche[]> {
  const req: Record<string, string>[] = [];
  const cp = ind.code_postal ?? '';
  if (ind.nom) {
    req.push({ q: ind.nom, code_postal: cp, etat_administratif: 'A' });
    if (ind.ville) req.push({ q: `${ind.nom} ${ind.ville}`, etat_administratif: 'A' });
  }
  if (ind.dirigeant) req.push({ q: ind.dirigeant, code_postal: cp, etat_administratif: 'A' });
  const vus = new Map<string, Fiche>();
  for (const p of req) {
    try { for (const f of await appel(p)) if (!vus.has(f.siren)) vus.set(f.siren, f); } catch { /* requête suivante */ }
  }
  return Array.from(vus.values());
}

export async function parSiren(siren: string): Promise<Fiche | null> {
  const l = await appel({ q: siren.replace(/\D/g, ''), per_page: '1' });
  return l.find((f) => f.siren === siren.replace(/\D/g, '')) ?? null;
}

// score de correspondance avec ce que l'on sait du candidat
export function noter(f: Fiche, ind: Indices) {
  let s = 0;
  const raisons: string[] = [];
  const mn = mots(ind.nom);
  if (mn.length) {
    const noms = [f.nom, f.sigle, ...f.enseignes].filter(Boolean).map((n) => mots(n));
    const meilleur = Math.max(0, ...noms.map((m) => mn.filter((x) => m.includes(x)).length / mn.length));
    const exact = noms.some((m) => m.join(' ') === mn.join(' '));
    if (exact) { s += 3; raisons.push('nom identique'); } else if (meilleur >= 0.6) { s += 2; raisons.push('nom proche'); } else if (meilleur > 0) { s += 1; }
  }
  if (ind.ville) {
    const v = norm(ind.ville);
    if ([f.ville, ...f.communes].some((c) => norm(c) === v || norm(c).startsWith(v + ' ') || v.startsWith(norm(c) + ' '))) { s += 2; raisons.push('même ville'); }
  }
  if (ind.code_postal && f.code_postal === ind.code_postal) s += 1;
  if (ind.dirigeant) {
    const md = mots(ind.dirigeant);
    const nomFamille = md[md.length - 1];
    // dirigeant inscrit, ou nom de l'entrepreneur individuel dans la dénomination
    if (nomFamille && [...f.dirigeants, f.nom].some((d) => mots(d).includes(nomFamille))) { s += 2; raisons.push('dirigeant'); }
  }
  if (!f.actif) s -= 3;
  return { score: s, raisons };
}

// verdict : « clair » seulement si un résultat se détache nettement
export function evaluer(fiches: Fiche[], ind: Indices) {
  const notes = fiches.map((f) => ({ f, ...noter(f, ind) })).sort((a, b) => b.score - a.score);
  const [p, d] = notes;
  if (!p || p.score < 3) return { statut: 'aucun' as const, candidats: notes.slice(0, 5) };
  const clair = p.score >= 4 && (!d || d.score <= p.score - 2);
  return { statut: clair ? 'clair' as const : 'ambigu' as const, meilleur: p, candidats: notes.slice(0, 5) };
}

// vue courte d'une fiche pour le concierge (pas d'adresse complète ni de liste de dirigeants)
export const pourConcierge = (f: Fiche) => ({
  siren: f.siren, nom: f.nom, enseignes: f.enseignes.slice(0, 3), ville: f.ville, activite: f.activite ?? f.naf,
  effectif: f.effectif, creee: f.date_creation?.slice(0, 4) ?? null,
});
