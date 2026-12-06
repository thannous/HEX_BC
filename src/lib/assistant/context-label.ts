import { assistantPageInfo, type AssistantPage } from "./page-context";
import type { AssistantSessionContext } from "./session-context";
import { assistantWorkflowScope } from "./workflow-contract";

/**
 * What the next message is about, as the composer's label says it, most precise first: what the page selects (the
 * estimate editor's line today), the screen, the affaire. The member removes a label and falls to the next one; with
 * none left, MergeOne's help answers.
 */
export type AssistantContextLevel = "selection" | "screen" | "affaire";
export type AssistantContextLabel = { level: AssistantContextLevel; label: string };

/** A selection of the page a question can be about: the estimate editor's line, with its designation. */
export type AssistantSelection = { versionId: string; lineId: string; label: string };

/** The screen's name in the label: « Ce devis » for the estimate editor, else the page's own name. */
export function assistantScreenLabel(page: AssistantPage | undefined) {
  if (page === "estimate") return "Ce devis";
  return page ? assistantPageInfo(page).page : "Cette page";
}

/**
 * The page's selection a question can carry: a single line of the context's own estimate, named. The server reads the
 * line in that estimate only (`resolveAssistantPageScope`).
 */
export function assistantPageSelection(context: AssistantSessionContext, page: AssistantPage | undefined,
  selection: { versionId: string; lineId: string | null; label?: string | null } | null | undefined): AssistantSelection | null {
  const versionId = assistantWorkflowScope(context, page).versionId;
  const label = selection?.label?.trim();
  return versionId && selection?.lineId && selection.versionId === versionId && label
    ? { versionId, lineId: selection.lineId, label } : null;
}

/**
 * The labels a page offers, most precise first. A page that is only MergeOne's help has no screen label; the affaire's
 * own page is already the affaire.
 */
export function assistantContextLabels({ context, page, selection, projectId }: {
  context: AssistantSessionContext; page: AssistantPage | undefined; selection: AssistantSelection | null;
  /** The affaire the page is about, once known. */
  projectId: string | null | undefined;
}): AssistantContextLabel[] {
  const labels: AssistantContextLabel[] = [];
  if (selection) labels.push({ level: "selection", label: `Ligne · ${selection.label}` });
  if (context.kind !== "help" || page) labels.push({ level: "screen", label: assistantScreenLabel(page) });
  if (projectId && page !== "project") labels.push({ level: "affaire", label: "Affaire" });
  return labels;
}

/**
 * The context the server receives for a label: the page's for its selection or its screen, the affaire's own page for
 * « Affaire » (none of the page's selection or tools), MergeOne's help without a label.
 */
export function assistantLabelContext(level: AssistantContextLevel | null, context: AssistantSessionContext,
  projectId: string | null | undefined): AssistantSessionContext {
  if (level === "selection" || level === "screen") return context;
  if (level === "affaire" && projectId) return { kind: "project", projectId, screen: { screen: "affaire" } };
  return { kind: "help" };
}
