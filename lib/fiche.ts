export type FicheVisible = ReturnType<typeof ficheVisible>;

/** Ce que la personne voit de son profil dans le panneau latéral (pas de SIREN, d'adresse ni de dirigeants). */
export function ficheVisible(p: any) {
  const s = p.sirene ?? {};
  return {
    company_name: p.company_name || null,
    city: p.city || null,
    contact_name: p.contact_name || null,
    activity_description: p.activity_description || null,
    is_solicitable: p.onboarded_at ? p.is_solicitable : p.onboarding?.is_solicitable ?? null,
    headcount_band: p.headcount_band || null,
    revenue_band: p.revenue_band || null,
    identification: p.identification,
    officiel:
      p.identification === "identifiee"
        ? {
            nom: s.nom ?? null,
            // l'API ne fournit parfois que le code NAF : on ne l'affiche pas tel quel
            activite: s.activite && !String(s.activite).startsWith("code NAF") ? s.activite : null,
            creee: s.date_creation?.slice(0, 4) ?? null,
          }
        : null,
    onboarded: !!p.onboarded_at,
  };
}

export const INTRO_INSCRIPTION =
  "Bonjour et bienvenue sur Entremise ! Je vais constituer avec vous le profil de votre entreprise, en quelques échanges — pas de formulaire, pas de numéro à chercher.\n\nPour commencer : **comment s'appelle votre entreprise, et dans quelle ville est-elle installée ?**";

export const INTRO_MODIFICATION =
  "Votre profil est enregistré (résumé à droite). **Que souhaitez-vous modifier ?** Par exemple votre description d'activité, votre choix d'être sollicitable, ou vos références.";

/** Clé de stockage de la conversation selon le mode. */
export const convKey = (onboarded: boolean) => (onboarded ? "modif" : "messages");
