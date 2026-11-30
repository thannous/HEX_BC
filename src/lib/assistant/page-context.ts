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

export function assistantPageInfo(page: AssistantPage) {
  return {
    page: pageLabels[page],
    ...(page === "home" ? {
      description: "Retrouvez vos affaires récentes. Cliquez sur le nom d’une affaire pour l’ouvrir ou utilisez les accès rapides pour rejoindre un espace de travail.",
    } : {}),
  };
}
