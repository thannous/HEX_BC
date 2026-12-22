import type { AffaireHubTimelineResult } from "@/lib/affaires/server";

// The affaire page's sections and the panels it reads only once a section shows them. Shared by the page on the
// server (what the first response carries) and by the hub in the browser (what it reads when a section opens).

export type AffaireWorkbenchSection = "overview" | "dossier" | "takeoff" | "estimate" | "register" | "submission";

export const AFFAIRE_WORKBENCH_SECTION_IDS: readonly AffaireWorkbenchSection[] = [
  "overview", "dossier", "takeoff", "estimate", "register", "submission",
];

export const AFFAIRE_TAKEOFF_ZONE_ID = "metre";

export function affaireTakeoffZoneHref(projectId: string, options?: { openOptions?: boolean; planSetId?: string; step?: "plans" | "perimetre" }) {
  const query = new URLSearchParams({ view: "takeoff" });
  if (options?.openOptions || options?.step) query.set("metreOptions", "1");
  if (options?.step) query.set("metreEtape", options.step);
  if (options?.planSetId) query.set("launchPlanSet", options.planSetId);
  return `/dashboard/affaires/${projectId}?${query}#${AFFAIRE_TAKEOFF_ZONE_ID}`;
}

/** Opens the reading of one plan of a takeoff, `resume` on the operations left to do. */
export function planReadingHref(projectId: string, jobId: string, resume = false) {
  return `/dashboard/affaires/${projectId}/takeoff?relirePlan=${encodeURIComponent(jobId)}${resume ? "&reprendre=1" : ""}`;
}

export function affaireSectionFromLocation(params: URLSearchParams, hash: string): AffaireWorkbenchSection {
  if (params.get("metreOptions") === "1") return "takeoff";
  const view = params.get("view");
  const named = AFFAIRE_WORKBENCH_SECTION_IDS.find((section) => section === view);
  // The documents' drawer opens over the section the address names (a piece opened from the overview stays there);
  // without one, over the overview, where the affaire opens: the page's first response (which never sees the hash)
  // already shows it. The brief is the dossier's.
  if (hash === "#intake") return named ?? "overview";
  if (hash === "#brief") return "dossier";
  if (hash === `#${AFFAIRE_TAKEOFF_ZONE_ID}`) {
    return params.get("view") === "estimate" ? "estimate" : "takeoff";
  }
  if (hash === "#register") return "register";
  if (["#financial", "#timeline", "#plans", "#dpgf"].includes(hash)) return "estimate";
  if (["#approval", "#finish-line-orders", "#finish-line-output"].includes(hash)) return "submission";
  if (named) return named;
  if ([...params.keys()].some((key) => key.startsWith("register"))) return "register";
  if ([...params.keys()].some((key) => key.startsWith("approval"))) return "submission";
  if ([...params.keys()].some((key) => key.startsWith("timeline"))) return "estimate";
  // The affaire opens on its overview; the dossier is named (`?view=dossier`).
  return "overview";
}

/**
 * A panel of the page read when its section opens, through `/api/affaires/[projectId]/hub/[panel]`: only a panel a call
 * reads for about what the page paid for it. The register, the decision journal and the finish line share most of their
 * reads with the first response (the approval summary's checks, the current version, the register's entries), and the
 * expert's margin card costs 2 reads there against 5 in a call of its own (the member, the affaire, the tenant's flags),
 * so the first response carries them.
 */
export type AffaireHubPanel = "timeline";

export const AFFAIRE_HUB_PANELS: readonly AffaireHubPanel[] = ["timeline"];

/** What each panel's read answers: the values the page passes to the hub when it reads them in its first response. */
export type AffaireHubPanelData = {
  timeline: AffaireHubTimelineResult;
};

/** The overview's tabs, as its address names them (`?view=overview&tab=…`); « avancement » without a tab. */
export type AffaireOverviewTab = "avancement" | "activite" | "versions";

export const AFFAIRE_OVERVIEW_TABS: readonly AffaireOverviewTab[] = ["avancement", "activite", "versions"];

export function affaireOverviewTabFromParam(value: string | string[] | null | undefined): AffaireOverviewTab {
  return AFFAIRE_OVERVIEW_TABS.find((tab) => tab === value) ?? "avancement";
}

/**
 * Whether a section shows the panel, for the page (read it in the first response) and the hub (read it on opening). The
 * versions are also the overview's « Versions » and part of its « Activité ».
 */
export function affaireSectionShowsPanel(panel: AffaireHubPanel, section: AffaireWorkbenchSection, overviewTab: AffaireOverviewTab = "avancement") {
  switch (panel) {
    case "timeline":
      return section === "estimate" || (section === "overview" && overviewTab !== "avancement");
  }
}
