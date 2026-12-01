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
import { fetchAffaireRegisterScopeOptions } from "@/lib/affaires/register-scope-server";
import {
  fetchAffaireHubCurrentVersion,
  fetchAffaireHubCurrentVersionAfterApproval,
  fetchAffaireHubFinishLineSummary,
  fetchAffaireHubMarginCardData,
  fetchAffaireHubTimeline,
} from "@/lib/affaires/server";
import type { AffaireHubPanel, AffaireHubPanelData } from "@/lib/affaires/hub-panels";
import {
  APPROVAL_DECISION_JOURNAL_AUTHOR_QUERY_PARAM,
  APPROVAL_DECISION_JOURNAL_STATUS_QUERY_PARAM,
  parseApprovalDecisionJournalAuthorSearchParam,
  parseApprovalDecisionJournalStatusSearchParam,
} from "@/lib/estimates/approval-decision-journal";
import { listEstimateApprovalDecisionJournal } from "@/lib/estimates/approval-decision-journal-server";
import { conflict } from "@/lib/http/api-response";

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

/** The register's page as the address filters it; without its history, the page carries no events and no entry's history. */
export function readAffaireHubRegisterPage(projectId: string, versionId: string | null, query: AffaireHubPanelQuery, history = true) {
  return fetchAffaireRegisterPage({ projectId, versionId, ...query.register, history });
}

export function readAffaireHubJournal(versionId: string, query: AffaireHubPanelQuery) {
  return listEstimateApprovalDecisionJournal({ versionId, ...query.journal });
}

const VERSION_CHANGED = "La version courante de l’affaire a changé. Rechargez la page.";

/** The page's current version still is the one the browser shows (409 otherwise), read behind the hub's check of the affaire. */
async function requireShownCurrentVersion(projectId: string, versionId: string | null) {
  const current = await fetchAffaireHubCurrentVersion(projectId);
  if ((current?.id ?? null) !== versionId) throw conflict(VERSION_CHANGED, undefined, "VERSION_CONFLICT");
  return versionId;
}

/**
 * A panel the page did not read in its first response, read when its section opens: the loader the page calls, with the
 * same arguments, after the same check of the affaire (`fetchAffaireHubProjectOrThrow`, the 404 the page answers).
 */
export async function readAffaireHubPanel<Panel extends AffaireHubPanel>(
  projectId: string,
  panel: Panel,
  input: { versionId: string | null; query: AffaireHubPanelQuery },
): Promise<AffaireHubPanelData[Panel]> {
  const { versionId, query } = input;
  switch (panel) {
    case "timeline":
      return fetchAffaireHubTimeline(projectId, query.timelinePage) as Promise<AffaireHubPanelData[Panel]>;
    case "margin":
      return fetchAffaireHubMarginCardData(projectId) as Promise<AffaireHubPanelData[Panel]>;
    case "register": {
      const shown = await requireShownCurrentVersion(projectId, versionId);
      const [page, scopeOptions] = await Promise.all([
        readAffaireHubRegisterPage(projectId, shown, query),
        fetchAffaireRegisterScopeOptions({ projectId, versionId: shown }),
      ]);
      return { page, scopeOptions } as AffaireHubPanelData[Panel];
    }
    case "journal": {
      const shown = await requireShownCurrentVersion(projectId, versionId);
      return (shown ? readAffaireHubJournal(shown, query) : null) as Promise<AffaireHubPanelData[Panel]>;
    }
    case "finish-line": {
      // As the page: the current version read again, never from a memo (409 when it changed), then its finish line.
      const current = await fetchAffaireHubCurrentVersionAfterApproval(projectId, versionId);
      return (current ? fetchAffaireHubFinishLineSummary(current.id) : null) as Promise<AffaireHubPanelData[Panel]>;
    }
  }
  throw new Error(`Unknown affaire panel ${String(panel)}`);
}
