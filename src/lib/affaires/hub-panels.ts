import type { AffaireRegisterPageResult, AffaireRegisterScopeOptions } from "@/lib/affaires/register";
import type {
  AffaireHubFinishLineSummaryResult,
  AffaireHubMarginCardData,
  AffaireHubTimelineResult,
} from "@/lib/affaires/server";
import type { EstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal";

// The affaire page's sections and the panels it reads only once a section shows them. Shared by the page on the
// server (what the first response carries) and by the hub in the browser (what it reads when a section opens).

export type AffaireWorkbenchSection = "overview" | "dossier" | "takeoff" | "estimate" | "register" | "submission";

export const AFFAIRE_WORKBENCH_SECTION_IDS: readonly AffaireWorkbenchSection[] = [
  "overview", "dossier", "takeoff", "estimate", "register", "submission",
];

export function affaireSectionFromLocation(params: URLSearchParams, hash: string): AffaireWorkbenchSection {
  if (hash === "#brief" || hash === "#intake") return "dossier";
  // The takeoff's zone (AffaireTakeoffZone) is shown in the overview and in « Chiffrage ».
  if (hash === "#metre") return params.get("view") === "estimate" ? "estimate" : "overview";
  if (hash === "#register") return "register";
  if (["#financial", "#timeline", "#plans", "#dpgf"].includes(hash)) return "estimate";
  if (["#approval", "#finish-line-orders", "#finish-line-output"].includes(hash)) return "submission";
  const view = params.get("view");
  if (AFFAIRE_WORKBENCH_SECTION_IDS.some((section) => section === view)) return view as AffaireWorkbenchSection;
  if ([...params.keys()].some((key) => key.startsWith("register"))) return "register";
  if ([...params.keys()].some((key) => key.startsWith("approval"))) return "submission";
  if ([...params.keys()].some((key) => key.startsWith("timeline"))) return "estimate";
  return "dossier";
}

/** A panel of the page read when its section opens, through `/api/affaires/[projectId]/hub/[panel]`. */
export type AffaireHubPanel = "timeline" | "margin" | "register" | "journal" | "finish-line";

export const AFFAIRE_HUB_PANELS: readonly AffaireHubPanel[] = ["timeline", "margin", "register", "journal", "finish-line"];

/** What each panel's read answers: the values the page passes to the hub when it reads them in its first response. */
export type AffaireHubPanelData = {
  timeline: AffaireHubTimelineResult;
  margin: AffaireHubMarginCardData;
  register: { page: AffaireRegisterPageResult; scopeOptions: AffaireRegisterScopeOptions };
  journal: EstimateApprovalDecisionJournal | null;
  "finish-line": AffaireHubFinishLineSummaryResult | null;
};

/**
 * Whether a section shows the panel. The margin card shows in « Chiffrage » to an expert only. The finish line feeds the
 * pilotage panel (« Vue d’ensemble », « Remise ») and, on an accepted version, the stage named in the page's heading.
 */
export function affaireSectionShowsPanel(
  panel: AffaireHubPanel,
  section: AffaireWorkbenchSection,
  viewer: { expert: boolean; acceptedVersion: boolean },
) {
  switch (panel) {
    case "timeline":
      return section === "estimate";
    case "margin":
      return section === "estimate" && viewer.expert;
    case "register":
      return section === "register";
    case "journal":
      return section === "submission";
    case "finish-line":
      return viewer.acceptedVersion || section === "overview" || section === "submission";
  }
}
