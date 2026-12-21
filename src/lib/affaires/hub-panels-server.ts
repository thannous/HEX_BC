import "server-only";

import {
  parseAffaireRegisterCursorSearchParam,
  parseAffaireRegisterFocusSearchParam,
  parseAffaireRegisterKindSearchParam,
  parseAffaireRegisterRevalidationSearchParam,
  parseAffaireRegisterSeveritySearchParam,
  parseAffaireRegisterStatusSearchParam,
} from "@/lib/affaires/register";
import { fetchAffaireRegisterPage } from "@/lib/affaires/register-read-server";
import { fetchAffaireHubTimeline } from "@/lib/affaires/server";
import type { AffaireHubPanel, AffaireHubPanelData } from "@/lib/affaires/hub-panels";
import {
  APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM,
  APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM,
  parseApprovalDecisionJournalAuthorSearchParam,
  parseApprovalDecisionJournalStatusSearchParam,
} from "@/lib/estimates/approval-decision-journal";
import { listEstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal-server";

type SearchParams = Record<string, string | string[] | undefined>;

/** What the page's address asks of its panels: the timeline's page, the register's filters, the journal's filters. */
export function parseAffaireHubPanelQuery(search: SearchParams) {
  const timelinePage = typeof search.timelinePage === "string" ? Number.parseInt(search.timelinePage, 10) : undefined;
  return {
    timelinePage: typeof timelinePage === "number" && Number.isInteger(timelinePage) && timelinePage > 0 ? timelinePage : undefined,
    register: {
      status: parseAffaireRegisterStatusSearchParam(search.registerStatus),
      severity: parseAffaireRegisterSeveritySearchParam(search.registerSeverity),
      kind: parseAffaireRegisterKindSearchParam(search.registerKind),
      revalidationRequired: parseAffaireRegisterRevalidationSearchParam(search.registerRevalidation),
      closedOnly: search.registerClosed === "1",
      search: typeof search.registerSearch === "string" ? search.registerSearch.trim().slice(0,100) : "",
      blockingOnly: search.registerBlocking === "1",
      cursor: parseAffaireRegisterCursorSearchParam(search.registerCursor),
      focusEntryId: parseAffaireRegisterFocusSearchParam(search.registerFocus),
    },
    journal: {
      actorUserId: parseApprovalDecisionJournalAuthorSearchParam(search[APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM]),
      decision: parseApprovalDecisionJournalStatusSearchParam(search[APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM]),
    },
  };
}

export type AffaireHubPanelQuery = ReturnType<typeof parseAffaireHubPanelQuery>;

/** The register's page as the address filters it. */
export function readAffaireHubRegisterPage(projectId: string, versionId: string | null, query: AffaireHubPanelQuery) {
  return fetchAffaireRegisterPage({ projectId, versionId, ...query.register });
}

export function readAffaireHubJournal(versionId: string, query: AffaireHubPanelQuery) {
  return listEstimateApprovalDecisionJournal({ versionId, ...query.journal });
}

/**
 * A panel the page did not read in its first response, read when its section opens: the loader the page calls, with the
 * same arguments. The loader is the rule: it checks the member and the affaire's read rule (`fetchAffaireHubProjectOrThrow`,
 * the 404 the page answers) before it reads anything else. In the route's request scope (`runInRouteRequestScope`) that
 * check and the member's context are read once for the call.
 */
export async function readAffaireHubPanel<Panel extends AffaireHubPanel>(
  projectId: string,
  panel: Panel,
  query: AffaireHubPanelQuery,
): Promise<AffaireHubPanelData[Panel]> {
  switch (panel) {
    case "timeline":
      return fetchAffaireHubTimeline(projectId, query.timelinePage) as Promise<AffaireHubPanelData[Panel]>;
  }
  throw new Error(`Unknown affaire panel ${String(panel)}`);
}
