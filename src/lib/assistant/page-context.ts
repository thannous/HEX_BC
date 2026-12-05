import { z } from "zod";

import { ASSISTANT_CONTEXT_LABELS, assistantContextForPath, type AssistantSessionContext } from "./session-context";

const sectionLabels = {
  admin: "Administration",
  analytics: "Performances",
  direction: "Cockpit direction",
  imports: "Imports",
  indices: "Indices",
  mappings: "Correspondances",
  memberships: "Membres",
  notifications: "Notifications",
  profile: "Mon profil",
  referentiel: "Référentiel",
  sites: "Chantiers",
  tenants: "Entreprises",
};

const nestedLabels = {
  affairePlans: "Plans",
  affairePrices: "Prix fournisseurs",
  estimateDiff: "Comparaison de versions",
  estimateRequirements: "Exigences du CCTP",
  estimateSources: "Référence CCTP",
  takeoff: "Métrés",
  takeoff_review: "Revue du métré",
};

const pageLabels = { ...ASSISTANT_CONTEXT_LABELS, ...sectionLabels, ...nestedLabels };
type PageLabel = keyof typeof pageLabels;
export const assistantPageSchema = z.enum(Object.keys(pageLabels) as PageLabel[]).exclude(["help"]);
export type AssistantPage = z.infer<typeof assistantPageSchema>;

const projectPages = {
  plans: "affairePlans",
  prices: "affairePrices",
} satisfies Record<string, AssistantPage>;

export const assistantPageTool = {
  name: "lire_page_assistant",
  description: "Identifie la page MergeOne actuellement ouverte et indique ce qu’elle permet de faire si ce parcours est documenté.",
  input: z.object({}).strict(),
};

export function assistantPageForContext(context: AssistantSessionContext): AssistantPage | undefined {
  if (context.kind === "project") {
    if (context.screen.screen === "takeoff_review") return context.screen.jobId ? "takeoff_review" : "takeoff";
    if (context.screen.screen === "estimate_editor") return "estimate";
  }
  return context.kind === "help" ? undefined : context.kind;
}

export function assistantPageForPath(pathname: string): AssistantPage | undefined {
  const [, root, section = "", , detail = "", subdetail] = pathname.split("/");
  if (root !== "dashboard") return;
  if (Object.hasOwn(sectionLabels, section)) return section as keyof typeof sectionLabels;
  const context = assistantContextForPath(pathname);
  if (context.kind === "project" && Object.hasOwn(projectPages, detail)) return projectPages[detail as keyof typeof projectPages];
  if (context.kind === "estimate") {
    if (detail === "diff") return "estimateDiff";
    if (detail === "source-review") return subdetail === "requirements" ? "estimateRequirements" : "estimateSources";
  }
  return assistantPageForContext(context);
}

export const assistantPageDestinations = {
  affaire: { path: "", label: "Ouvrir l’affaire" },
  plans: { path: "/plans", label: "Plans de l’affaire" },
  metre: { path: "/takeoff", label: "Métrés de l’affaire" },
  prix: { path: "/prices", label: "Prix fournisseurs de l’affaire" },
} as const;
export type AssistantPageDestination = keyof typeof assistantPageDestinations;

export function assistantPageDestinationLink(projectId: string, destination: AssistantPageDestination) {
  const { path, label } = assistantPageDestinations[destination];
  return { href: `/dashboard/affaires/${projectId}${path}`, label };
}

const pageGuidance: Partial<Record<AssistantPage, { description: string; next?: AssistantPageDestination }>> = {
  admin: { description: "Ouvrez le réglage de l’entreprise concerné et vérifiez sa portée avant de l’enregistrer." },
  analytics: { description: "Choisissez la période et vérifiez les filtres avant de comparer les indicateurs." },
  direction: { description: "Choisissez la période, puis ouvrez les affaires ou devis qui demandent un suivi." },
  imports: { description: "Ouvrez l’import concerné pour en vérifier l’état, les lignes traitées et les erreurs." },
  indices: { description: "Identifiez l’indice, sa période de publication et la valeur applicable avant de l’utiliser dans une révision." },
  mappings: { description: "Vérifiez les correspondances entre les données importées et les références attendues." },
  memberships: { description: "Retrouvez les membres de l’entreprise et vérifiez leur rôle." },
  notifications: { description: "Ouvrez une notification pour retrouver l’affaire ou l’action associée." },
  profile: { description: "Vérifiez vos préférences et la connexion de votre forfait ChatGPT sur ce poste." },
  referentiel: { description: "Recherchez une référence, puis ouvrez son détail pour vérifier ses caractéristiques et les liens associés." },
  sites: { description: "Ouvrez le chantier concerné pour retrouver ses informations et son suivi." },
  tenants: { description: "Vérifiez l’entreprise active avant de revenir à une affaire, un devis ou un référentiel." },
  home: { description: "Retrouvez vos affaires récentes. Cliquez sur le nom d’une affaire pour l’ouvrir ou utilisez les accès rapides pour rejoindre un espace de travail." },
  affaires: { description: "Ouvrez l’affaire concernée pour retrouver ses pièces, ses métrés et ses devis." },
  project: { description: "Vérifiez les pièces et le périmètre de l’affaire, puis contrôlez les plans qui doivent servir au métré.", next: "plans" },
  affairePlans: { description: "Vérifiez le nom, l’indice et les pages des plans du dossier. Poursuivez dans les métrés pour choisir les plans à lire et confirmer le périmètre.", next: "metre" },
  takeoff: { description: "Préparez le périmètre, les plans et les postes à mesurer. Après la lecture, ouvrez la fiche du poste pour vérifier la mesure, la preuve et l’écart à la DPGF. Retenez la quantité avant d’envoyer le plan vers le devis." },
  takeoff_review: { description: "Contrôlez la preuve sur le plan, les écarts et les postes à revoir. Retournez dans les métrés pour préparer une nouvelle lecture ou poursuivre le report vers le devis.", next: "metre" },
  estimate: { description: "Sélectionnez une ligne pour relire son report de métré et sa preuve. Utilisez la tournée de chiffrage pour traiter les lignes sans prix, puis vérifiez les blocages avant l’envoi.", next: "prix" },
  affairePrices: { description: "Vérifiez les offres fournisseurs de l’affaire et leur fraîcheur. Revenez dans l’affaire pour rouvrir le devis et retenir une offre sur la ligne correspondante.", next: "affaire" },
  estimateSources: { description: "Vérifiez les pièces et pages CCTP retenues comme références du devis, puis ouvrez la revue des exigences." },
  estimateRequirements: { description: "Pour chaque exigence, vérifiez la citation et le lien avec le chiffrage, puis confirmez son traitement à l’écran." },
  estimateDiff: { description: "Comparez les versions du devis et ouvrez les sections dont le total HT a changé pour comprendre l’écart." },
  estimates: { description: "Ouvrez la version du devis dont vous voulez vérifier le prix, les quantités ou les sources." },
  templates: { description: "Ouvrez un gabarit pour vérifier ses postes, leurs unités et leurs synonymes. Prévisualisez son application depuis les postes à mesurer de l’affaire." },
  materials: { description: "Vérifiez les lignes de la demande de matériel et celles qui restent à commander." },
  catalogue: { description: "Cherchez un article par référence ou désignation, puis ouvrez sa fiche." },
  prices: { description: "Filtrez les tarifs par article ou fournisseur et vérifiez la fraîcheur des offres." },
  suppliers: { description: "Consultez les fournisseurs actifs et ouvrez leur fiche depuis le répertoire." },
  orders: { description: "Filtrez les commandes par référence ou statut, puis ouvrez la commande pour vérifier les lignes et son suivi." },
  workbook: { description: "Choisissez le classeur et l’onglet, puis vérifiez l’aperçu et les lignes à écarter avant de confirmer l’import." },
  approvals: { description: "Ouvrez un devis soumis pour vérifier ses exceptions et prendre la décision dans la file de validation." },
};

/** A page hint can refine an authenticated context. It cannot change the affaire or the type of screen. */
export function assistantGuidePage(context: AssistantSessionContext, hint?: AssistantPage) {
  const page = assistantPageForContext(context);
  if (page === "project" && (hint === "affairePlans" || hint === "affairePrices")) return hint;
  if (page === "estimate" && (hint === "estimateDiff" || hint === "estimateSources" || hint === "estimateRequirements")) return hint;
  if (!page && hint && Object.hasOwn(sectionLabels, hint)) return hint;
  return page;
}

export function assistantPageInfo(page: AssistantPage) {
  return { page: pageLabels[page], ...pageGuidance[page] };
}
