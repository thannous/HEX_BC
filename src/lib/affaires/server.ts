import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { loadedEstimateItemsReceipt, readLoadedEstimateOutline, type EstimateOutlineCheck } from "@/lib/estimates/read-all-items-server";
import { readTender, type ProjectType } from "@/lib/affaires/tender-details";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { formatCurrency, normalizeEstimateCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { readAllRows } from "@/lib/supabase/read-all";
import { requestMemo } from "@/lib/supabase/request-memo";
import { requestCache } from "@/lib/http/route-request-scope";

import { readAffaireSiteContacts, type AffaireSiteContact } from "@/lib/affaires/site-contacts";
import { toAffaireCustomerContact, type AffaireCustomerContactRow } from "@/lib/customers/repository";
import type { AffaireCustomerContact } from "@/lib/customers/contracts";
import { affaireOwnerFilter, canAccessAffaire, getAffaireContext as getAuthenticatedContext, readAffaireRow } from "@/lib/affaires/access-server";
import { inScope, policyOf } from "@/lib/auth/role-policy";
import { normalizeAffaireCounters } from "@/lib/affaires/status-counts";
import type { DashboardQuery } from "@/lib/affaires/dashboard";
import {
  computeEstimateBreakdown,
  computeStoredDiscountCents,
  type DiscountMode,
  type MarginMode,
} from "@/lib/estimate-calculations";
import { allocateProRata } from "@/lib/estimate-allocation";
import { isFeatureEnabled } from "@/lib/feature-flags";
import { badRequest, conflict, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { loadMarginTiersForTotals } from "@/lib/estimates/margin-tiers-loader";
import { computeV3MarginAnalysis, groupMarginAmountsBySection } from "@/lib/affaires/margin-analysis-v3";
import {
  buildMarginVersionEvolution,
  MARGIN_ANALYSIS_ITEM_COLUMNS,
  marginEvolutionV3Notice,
  readMarginEvolutionV3Totals,
  readMarginLaborRates,
  type MarginAnalysisItem,
  type MarginAnalysisVersionRow,
} from "@/lib/affaires/hub-margin-evolution";
import { resolveEstimateEngineVersionForDisplay } from "@/lib/estimates/calc-engine-version";
import { resolveV3NetMarginBp } from "@/lib/estimates/effective-margin";
import { isRetiredEstimateEngine, requireEstimateEngineVersion, usesSaleCoefficients, type EstimateEngineVersion } from "@/lib/estimates/engine/capabilities";
import { loadV3MarginEvidence, type V3MarginEvidence } from "@/lib/estimates/v3-margin-evidence-server";
import type { MarginTier } from "@/lib/estimates/margin-tiers";
import { listEstimateProjectVersions, type ListEstimateProjectVersionsResult } from "@/lib/estimates/version-list-server";
import {
  resolveEstimateStructureModeSummary,
  type EstimateStructureModeSummary,
} from "@/lib/estimates/structure-mode";
export {
  buildAffaireSubmissionReadinessSnapshot,
  fetchAffaireHubFinishLineSummary,
  type AffaireHubFinishLineSummaryResult,
  type AffaireSubmissionReadinessGroup,
  type AffaireSubmissionReadinessResult,
  type AffaireSubmissionReadinessStatus,
} from "@/lib/affaires/finish-line-server";
import {
  classifyTakeoffPlanSetSource,
  type TakeoffDocumentRecommendation,
} from "@/lib/takeoff/document-classifier";
import { fetchAffaireIntakeManagerSignals, fetchAffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import {
  resolveAffairePreliminaryStructureCapability,
  type AffairePreliminaryStructureCapability,
} from "@/lib/affaires/intake";
import { fetchTakeoffDpgfSummaryForHub } from "@/lib/takeoff/dpgf-comparison-server";
import {
  getTakeoffFailureReasonLabel,
  resolveTakeoffVisibleJobStatus,
  TAKEOFF_IN_FLIGHT_VISIBLE_JOB_STATUSES,
  type TakeoffVisibleJobStatus,
} from "@/lib/takeoff/visible-status";
import type { Database } from "@/types/database";

import {
  affaireCursorPayloadSchema,
  normalizeAffaireListQuery,
  type AffaireManagerQueueFilter,
  type AffaireCursorPayload,
  type AffaireListQuery,
  type AffairePageSize,
  type AffaireSort,
  type AffaireStatus,
  type NormalizedAffaireListQuery,
} from "./schemas";
import { hasDefaultImportPlanSetMarker } from "@/lib/takeoff/default-import-plan-set";
import { toSafeInteger } from "@/lib/value-guards";
import { fetchAffaireRegisterGateSummaries, fetchAffaireRegisterGateSummary } from "./register-gate-server";

type AffaireContext = Awaited<ReturnType<typeof getAuthenticatedContext>>;

type ListAffairesPageRow =
  Database["public"]["Functions"]["list_affaires_page"]["Returns"][number];
type AffaireCountersRow =
  Database["public"]["Functions"]["get_affaires_counters"]["Returns"][number];
type EstimateProjectRow = Database["public"]["Tables"]["estimate_projects"]["Row"];
type EstimateVersionRow = Database["public"]["Tables"]["estimate_versions"]["Row"];
type DpgfImportRow = Database["public"]["Tables"]["dpgf_imports"]["Row"];
type DpgfMappingRow = Database["public"]["Tables"]["dpgf_mappings"]["Row"];

export type AffaireListItem = {
  projectId: string;
  projectName: string;
  projectReference: string | null;
  projectClient: string | null;
  isFavorite: boolean;
  versionCount: number;
  hasCurrentVersion: boolean;
  currentVersionId: string | null;
  currentVersionNumber: number | null;
  currentStatus: AffaireStatus | null;
  currentTotalHtCents: number | null;
  currentCurrency: SupportedEstimateCurrency | null;
  currentUpdatedAt: string;
  acceptedVersionId: string | null;
  acceptedVersionNumber: number | null;
  hasDpgf: boolean;
  currentApprovalStatus: string | null;
};

export type AffaireListPageResult<
  TPageSize extends number = AffairePageSize,
> = {
  items: AffaireListItem[];
  pageSize: TPageSize;
  nextCursor: string | null;
  hasNextPage: boolean;
};

export type AffaireCountersResult = {
  totalCount: number;
  filteredCount: number;
  statusCounts: Record<AffaireStatus, number>;
};

export type AffaireManagerQueueCounts = {
  followUp: number;
  reservations: number;
  revalidation: number;
};

export type AffaireManagerQueueSummary = {
  counts: AffaireManagerQueueCounts;
  incompleteCount: number;
};

export type AffairePageDataResult = {
  list: AffaireListPageResult;
  counters: AffaireCountersResult;
  managerQueue?: AffaireManagerQueueSummary | null;
};

export type AffaireDashboardOverviewResult = {
  recentAffaires: Pick<AffaireListItem,
    | "projectId"
    | "projectName"
    | "projectReference"
    | "projectClient"
    | "currentStatus"
    | "currentUpdatedAt"
  >[];
  counters: AffaireCountersResult;
};

type AffaireHubProjectRow = Pick<
  EstimateProjectRow,
  "id" | "tenant_id" | "user_id" | "name" | "reference" | "estimate_reference" | "client_name" | "site_address" | "site_contacts" | "project_type" | "lot_name" | "submission_deadline_at" | "is_archived"
> & {
  /** TI-768: the fiche and interlocutor, read with the row (readAffaireRow). */
  customer_id?: string | null;
  customer_contact_id?: string | null;
  customer_contact?: AffaireCustomerContactRow | AffaireCustomerContactRow[] | null;
};

type AffaireHubVersionRow = Pick<
  EstimateVersionRow,
  | "id"
  | "tenant_id"
  | "project_id"
  | "version_number"
  | "exclusions"
  | "status"
  | "total_ht_cents"
  | "margin_multiplier"
  | "updated_at"
  | "calc_engine_version"
  | "content_revision"
  | "calc_snapshot_content_revision"
  | "calc_snapshot_context"
>;

/** Colonnes lues par le hub pour une version (marge v1, marque nette d'un gel v3 frais ou de sa preuve vivante). */
const AFFAIRE_HUB_VERSION_COLUMNS =
  "id, tenant_id, project_id, version_number, exclusions, status, total_ht_cents, margin_multiplier, updated_at, calc_engine_version, content_revision, calc_snapshot_content_revision, calc_snapshot_context";

type AffaireHubDpgfImportRow = Pick<
  DpgfImportRow,
  | "id"
  | "filename"
  | "source_format"
  | "status"
  | "created_at"
  | "parse_mode"
  | "row_count"
  | "tenant_id"
  | "project_id"
>;

type AffaireHubDpgfMappingRow = Pick<
  DpgfMappingRow,
  "id" | "status" | "created_at" | "updated_at" | "tenant_id" | "import_id"
>;

export type AffaireHubProject = {
  isOwner?: boolean;
  canEditFiche?: boolean;
  canManageDeposits?: boolean;
  id: string;
  name: string;
  reference: string | null;
  estimateReference?: string | null;
  clientName: string | null;
  projectType?: ProjectType | null;
  lotName?: string | null;
  submissionDeadlineAt?: string | null;
  siteAddress?: string | null;
  /** TI-691: the people to call on site, printed on the purchase orders made from its material requests. */
  siteContacts?: AffaireSiteContact[];
  /** TI-768: the fiche client the affaire is linked to (client_name is then its name), or null for a free name. */
  customerId?: string | null;
  /** TI-768: the interlocutor of its offers, one of the fiche's contacts, or null. */
  customerContactId?: string | null;
  customerContact?: AffaireCustomerContact | null;
};

export type AffaireHubVersionSummary = {
  preliminary?: boolean;
  id: string;
  projectId: string;
  versionNumber: number;
  status: AffaireStatus;
  totalHtCents: number;
  /** Multiplicateur de marge v1 ; `null` pour une v3 (marge fixe à 1, coefficients de vente). */
  marginMultiplier: number | null;
  /** Marge v1, marque nette v3 (gel frais ou brouillon en direct) ; `null` = indisponible, jamais 0 par défaut. */
  marginPercent: number | null;
  updatedAt: string;
  /** Sous-lot 2.10a (N3) : moteur de la version, `null` s'il est illisible (le métré et la structure IA l'ignorent depuis M2 et le lot 3.2). */
  calcEngineVersion?: EstimateEngineVersion | null;
};

export type AffaireHubReadinessStatus =
  | "not_ready"
  | "ready_with_reservations"
  | "ready";

export type AffaireHubReadinessDriverCode =
  | "review_pending"
  | "brief_missing"
  | "brief_to_confirm"
  | "critical_missing_piece"
  | "warning_missing_piece"
  | "client_clarification"
  | "continued_with_hypothesis"
  | "revalidation_required";

export type AffaireHubReadinessDriver = {
  code: AffaireHubReadinessDriverCode;
  source: "intake" | "brief" | "register";
  severity: "critical" | "warning" | "info";
  count: number;
};

export type AffaireHubReadinessResult = {
  status: AffaireHubReadinessStatus;
  workingBasis: "insufficient" | "established";
  allowsContinuation: boolean;
  briefStatus: "missing" | "a_confirmer" | "confirme";
  drivers: AffaireHubReadinessDriver[];
  intake: {
    reviewDocumentsCount: number;
    confirmedMissingPiecesCount: number;
    confirmedCriticalMissingPiecesCount: number;
  };
  register: {
    criticalOpenCount: number;
    clarifyWithClientCount: number;
    continuedWithHypothesisCount: number;
    revalidationRequiredCount: number;
    criticalRevalidationRequiredCount: number;
  };
};

export type AffaireHubSummaryResult = {
  project: AffaireHubProject;
  currentVersion: AffaireHubVersionSummary | null;
  acceptedVersion: AffaireHubVersionSummary | null;
  versionsCount: number;
  lineCount: number;
  /**
   * Une version de l'affaire, quelle qu'elle soit, a au moins une ligne. Le hub n'affiche son démarrage qu'à défaut
   * (décision du 18/10/2026, docs/testing/affaire-hub-fresh-start-decision.md) ; `lineCount` reste celui de la
   * version courante.
   */
  affaireHasLines: boolean;
  hubReadiness?: AffaireHubReadinessResult | null;
  structureContinuation?: AffairePreliminaryStructureCapability | null;
  structureMode?: EstimateStructureModeSummary | null;
};

export type AffaireHubDpgfSourceResult = {
  importId: string;
  filename: string;
  sourceFormat: string;
  importStatus: string;
  mappingStatus: string | null;
  importedAt: string;
  mappingUpdatedAt: string | null;
  parseMode: string;
  rowCount: number;
  mappedRowCount: number;
} | null;

export type AffaireHubPlansSummaryResult = {
  planSetCount: number;
  planFileCount: number;
  totalSizeBytes: number;
  defaultPlanSetId: string | null;
  defaultPlanSetName: string | null;
  defaultPlanSetSource: string | null;
  defaultPlanSetFileCount: number;
  defaultPlanSetUpdatedAt: string | null;
  launchRecommendation?: TakeoffDocumentRecommendation | null;
  defaultPlanSetLatestJob?: {
    status: string;
    planSetId: string | null;
    estimateVersionId: string | null;
    createdAt: string;
  } | null;
  latestJob: {
    jobId: string;
    status: TakeoffVisibleJobStatus;
    label: string;
    reviewVersionId: string | null;
    planSetId: string | null;
    estimateVersionId: string | null;
    createdAt: string;
  } | null;
  coveragePercent: number | null;
  exceptionCount: number | null;
  openQuestionsCount: number;
  failureReasonLabel: string | null;
  /**
   * The affaire's list of items by decision, read once a reading finished, by the overview's reads only
   * (fetchAffaireHubPlansSummaryWithItemDecisions): absent from the others and when the count failed; null without a list.
   */
  itemDecisions?: AffaireHubItemDecisions | null;
};

export type AffaireHubItemDecisions = { listed: number; pending: number; retained: number };

/**
 * How many items of the affaire's list wait for a decision, and how many a decision retained (accepted from the reading
 * or entered), as the takeoff page's table counts them: the table's own count (public.count_takeoff_item_table, its read
 * rule), read with the member's session. Null when the affaire has no list; undefined when the count cannot be read, so
 * that the page keeps the count it knows.
 */
async function readAffaireHubItemDecisions(context: AffaireContext, projectId: string): Promise<AffaireHubItemDecisions | null | undefined> {
  try {
    const { data, error } = await context.supabase
      .rpc("count_takeoff_item_table", { p_tenant_id: context.tenantId, p_project_id: projectId })
      .eq("facet", "decision");
    if (error || !Array.isArray(data)) return undefined;
    const counts = new Map(data.map((row) => [row.value, Number(row.items) || 0]));
    const listed = [...counts.values()].reduce((total, count) => total + count, 0);
    if (listed === 0) return null;
    return { listed, pending: counts.get("pending") ?? 0, retained: (counts.get("accepted") ?? 0) + (counts.get("entered") ?? 0) };
  } catch {
    return undefined;
  }
}

export type AffaireHubTimelineResult = ListEstimateProjectVersionsResult;

export type AffaireHubCoreDataResult = {
  summary: AffaireHubSummaryResult;
  dpgfSourceResult: PromiseSettledResult<AffaireHubDpgfSourceResult>;
};

export type MarginSectionBreakdown = {
  sectionId: string;
  sectionTitle: string;
  sectionPosition: number;
  costCents: number;
  saleCents: number;
  marginPercent: number;
  marginEurCents: number;
};

export type MarginVersionPoint = {
  versionNumber: number;
  versionId: string;
  status: string;
  marginMultiplier: number;
  marginPercent: number;
  totalHtCents: number;
};

export type AffaireHubMarginAnalysisResult = {
  global: {
    costCents: number;
    /** Vente HT nette : coefficient global ET remise inclus (= total du devis). */
    saleCents: number;
    marginPercent: number;
    marginEurCents: number;
    marginMultiplier: number;
    /**
     * EST-E26 (T6, étape 11) : coefficient global et remise exposés à part, pour
     * qu'ils cessent d'être lus comme de la marge (ils étaient jusqu'ici pliés
     * dans `marginMultiplier`).
     */
    globalCoefficient: number;
    discountCents: number;
  };
  sections: MarginSectionBreakdown[];
  versionEvolution: MarginVersionPoint[];
  /**
   * Sous-lot 2.10a (A16, D-d) : numéros des versions en moteur 3, absentes de l'évolution (leur marque nette ne
   * se compare pas à une marge v2) et nommées par un avis plutôt que retirées sans le dire.
   */
  versionEvolutionUnavailableV3?: number[];
  currentVersionId: string;
} | null;

/**
 * Sous-lot 2.10a (A16, revue Codex de la PR #57) : l'avis seul, quand aucune analyse ne se calcule (version courante
 * sans ligne ni section racine, comme une v3 vierge) alors qu'une v3 est dans l'affaire. Sans v3, toujours `null`.
 */
export type AffaireHubMarginV3Notice = { versionEvolutionUnavailableV3: number[] };

/** Ce que reçoit la carte « Analyse de marge » du hub : l'analyse, l'avis v3 seul, ou rien. */
export type AffaireHubMarginCardData = AffaireHubMarginAnalysisResult | AffaireHubMarginV3Notice;

function toNullableSafeInteger(
  value: number | string | null | undefined
): number | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  return null;
}

function toBase64Url(input: string): string {
  return Buffer.from(input, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(input: string): string {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = `${normalized}${"=".repeat((4 - (normalized.length % 4)) % 4)}`;
  return Buffer.from(padded, "base64").toString("utf8");
}

function encodeAffaireCursor(payload: AffaireCursorPayload): string {
  return toBase64Url(JSON.stringify(payload));
}

function decodeAffaireCursor(cursor: string): AffaireCursorPayload {
  let decoded: unknown;

  try {
    decoded = JSON.parse(fromBase64Url(cursor));
  } catch {
    throw badRequest("Curseur de pagination invalide.", undefined, "BAD_REQUEST");
  }

  const parsed = affaireCursorPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    throw badRequest("Curseur de pagination invalide.", parsed.error, "BAD_REQUEST");
  }

  return parsed.data;
}

function toAffaireListItem(row: ListAffairesPageRow): AffaireListItem {
  const hasCurrentVersion = row.has_current_version ?? false;

  return {
    projectId: row.project_id,
    projectName: row.project_name,
    projectReference: row.project_reference,
    projectClient: row.project_client,
    isFavorite: (row as Record<string, unknown>).is_favorite === true,
    versionCount: toSafeInteger(row.version_count),
    hasCurrentVersion,
    currentVersionId: row.current_version_id ?? null,
    currentVersionNumber: toNullableSafeInteger(row.current_version_number),
    currentStatus: row.current_status ?? null,
    currentTotalHtCents: toNullableSafeInteger(row.current_total_ht_cents),
    currentCurrency: null,
    currentUpdatedAt: row.current_updated_at,
    acceptedVersionId: row.accepted_version_id,
    acceptedVersionNumber:
      row.accepted_version_number === null
        ? null
        : toSafeInteger(row.accepted_version_number),
    hasDpgf: row.has_dpgf ?? false,
    currentApprovalStatus: (row as Record<string, unknown>).current_approval_status as string | null ?? null,
  };
}

function hasManagerFollowUpSignal(readiness: AffaireHubReadinessResult | null): boolean {
  if (!readiness) {
    return false;
  }

  return (
    readiness.status === "not_ready" ||
    readiness.drivers.some((driver) => driver.code === "critical_missing_piece")
  );
}

function hasManagerReservationSignal(readiness: AffaireHubReadinessResult | null): boolean {
  return readiness?.status === "ready_with_reservations" && !hasManagerRevalidationSignal(readiness);
}

function hasManagerRevalidationSignal(readiness: AffaireHubReadinessResult | null): boolean {
  if (!readiness) {
    return false;
  }

  return (
    readiness.register.revalidationRequiredCount > 0 ||
    readiness.drivers.some((driver) => driver.code === "revalidation_required")
  );
}

function matchesManagerQueueFilter(
  readiness: AffaireHubReadinessResult | null,
  filter: AffaireManagerQueueFilter
): boolean {
  switch (filter) {
    case "follow_up":
      return hasManagerFollowUpSignal(readiness);
    case "reservations":
      return hasManagerReservationSignal(readiness);
    case "revalidation":
      return hasManagerRevalidationSignal(readiness);
    default:
      return true;
  }
}

function buildManagerQueueCounts(
  readinessByProjectId: Map<string, AffaireHubReadinessResult | null>
): AffaireManagerQueueCounts {
  let followUp = 0;
  let reservations = 0;
  let revalidation = 0;

  readinessByProjectId.forEach((readiness) => {
    if (hasManagerFollowUpSignal(readiness)) {
      followUp += 1;
    }
    if (hasManagerReservationSignal(readiness)) {
      reservations += 1;
    }
    if (hasManagerRevalidationSignal(readiness)) {
      revalidation += 1;
    }
  });

  return {
    followUp,
    reservations,
    revalidation,
  };
}

function buildStatusCounts(items: AffaireListItem[]): Record<AffaireStatus, number> {
  const counts: Record<AffaireStatus, number> = {
    draft: 0,
    sending: 0,
    sent: 0,
    accepted: 0,
    archived: 0,
  };

  items.forEach((item) => {
    if (item.hasCurrentVersion && item.currentStatus) {
      counts[item.currentStatus] += 1;
      return;
    }

    counts.draft += 1;
  });

  return counts;
}

function assertAffaireCursorMatchesSort(
  cursor: AffaireCursorPayload | null,
  sort: AffaireSort
): void {
  if (cursor && cursor.sort !== sort) {
    throw badRequest(
      "Le curseur de pagination ne correspond pas au tri demandé.",
      undefined,
      "BAD_REQUEST"
    );
  }
}

function getAffaireCursorValue(
  item: AffaireListItem,
  sort: AffaireSort
): string | number {
  switch (sort) {
    case "name":
      return item.projectName;
    case "totalHtCents":
      return item.currentTotalHtCents ?? 0;
    default:
      return item.currentUpdatedAt;
  }
}

function createAffaireCursorPayload(
  item: AffaireListItem,
  sort: AffaireSort
): AffaireCursorPayload {
  const value = getAffaireCursorValue(item, sort);

  switch (sort) {
    case "name":
      return { sort, value: String(value), projectId: item.projectId };
    case "totalHtCents":
      return { sort, value: Number(value), projectId: item.projectId };
    default:
      return { sort, value: String(value), projectId: item.projectId };
  }
}

function paginateAffaireItems(
  items: AffaireListItem[],
  query: NormalizedAffaireListQuery
): AffaireListPageResult {
  const decodedCursor = query.cursor ? decodeAffaireCursor(query.cursor) : null;
  assertAffaireCursorMatchesSort(decodedCursor, query.sort);

  const cursorIndex = decodedCursor
    ? items.findIndex((item) => item.projectId === decodedCursor.projectId)
    : -1;
  if (decodedCursor && cursorIndex < 0) {
    throw badRequest("Curseur de pagination invalide.", undefined, "BAD_REQUEST");
  }

  const remainingItems = items.slice(cursorIndex + 1);
  const pageItems = remainingItems.slice(0, query.size);
  const lastItem = pageItems[pageItems.length - 1] ?? null;
  const hasNextPage = remainingItems.length > query.size;
  const nextCursor =
    hasNextPage && lastItem
      ? encodeAffaireCursor(createAffaireCursorPayload(lastItem, query.sort))
      : null;

  return {
    items: pageItems,
    pageSize: query.size,
    nextCursor,
    hasNextPage,
  };
}

function normalizeHubTimelinePage(page: number | undefined): number {
  if (page === undefined) return 1;
  if (!Number.isFinite(page) || page < 1) {
    throw badRequest("Le paramètre page est invalide.", undefined, "BAD_REQUEST");
  }

  return Math.trunc(page);
}

function toAffaireHubVersionSummary(row: AffaireHubVersionRow, v3Evidence?: V3MarginEvidence | null): AffaireHubVersionSummary {
  const engine = resolveEstimateEngineVersionForDisplay(row);
  const base = {
    id: row.id,
    projectId: row.project_id,
    versionNumber: toSafeInteger(row.version_number),
    ...(preliminaryOffer(row.exclusions).preliminary ? { preliminary: true } : {}),
    status: row.status,
    totalHtCents: toSafeInteger(row.total_ht_cents),
    updatedAt: row.updated_at,
    calcEngineVersion: engine,
  };
  // Lot 2, sous-lot 2.5 (revue, V3P-14) : une v3 a une marge fixe à 1 ; sa marge est la marque nette d'un gel
  // frais (comme la file d'approbation) ou, depuis le lot 3.2, de la preuve vivante d'un brouillon ; sinon
  // indisponible, jamais « 0.0 % ». Moteur illisible : indisponible.
  if (engine === null || usesSaleCoefficients(engine)) {
    const netMarginBp = engine === null ? null : resolveV3NetMarginBp(row, v3Evidence);
    return { ...base, marginMultiplier: null, marginPercent: netMarginBp === null ? null : netMarginBp / 100 };
  }
  const marginMultiplier = Number.isFinite(row.margin_multiplier)
    ? row.margin_multiplier
    : 1;

  return {
    ...base,
    marginMultiplier,
    marginPercent: (marginMultiplier - 1) * 100,
  };
}

/**
 * Lot 3.2 (entrée 4, D-d) : preuve vivante de la marque nette d'un brouillon v3 sans gel frais, comme la Direction
 * (`resolveDirectionMarginBp`) ; `null` (indisponible) si le calcul course. Une seule fois par rendu pour une même
 * révision : le résumé et sa relecture après les contrôles d'approbation la partagent.
 */
const loadAffaireHubV3MarginEvidence = requestCache(async (
  context: AffaireContext,
  projectUserId: string,
  versionId: string,
  projectId: string,
  updatedAt: string,
  contentRevision: number,
  totalHtCents: number,
  calcEngineVersion: number,
): Promise<V3MarginEvidence | null> => {
  try {
    return await loadV3MarginEvidence({
      supabase: context.supabase,
      tenantId: context.tenantId,
      projectUserId,
      authorizedVersion: {
        id: versionId, project_id: projectId, status: "draft", updated_at: updatedAt,
        content_revision: contentRevision, total_ht_cents: totalHtCents, calc_engine_version: calcEngineVersion,
      },
    });
  } catch {
    return null;
  }
});

async function toAffaireHubVersionSummaryWithLiveMargin(
  context: AffaireContext,
  project: AffaireHubProjectRow,
  row: AffaireHubVersionRow
): Promise<AffaireHubVersionSummary> {
  const engine = resolveEstimateEngineVersionForDisplay(row);
  // Un brouillon v3 à 0 € HT n'a pas de marque nette (`computeEstimateV3NetMarginBp`) : aucun recalcul pour rien.
  if (engine === null || !usesSaleCoefficients(engine) || row.status !== "draft" || row.total_ht_cents === 0
    || resolveV3NetMarginBp(row) !== null) {
    return toAffaireHubVersionSummary(row);
  }
  const evidence = await loadAffaireHubV3MarginEvidence(context, project.user_id, row.id, row.project_id,
    row.updated_at, row.content_revision, row.total_ht_cents, engine);
  return toAffaireHubVersionSummary(row, evidence);
}

export function buildAffaireHubReadinessSnapshot(input: {
  lineCount: number;
  briefStatus?: "a_confirmer" | "confirme" | null;
  preliminaryStructureCanOpen?: boolean;
  intakeReadiness?: {
    reviewDocumentsCount: number;
    confirmedMissingPiecesCount: number;
    confirmedCriticalMissingPiecesCount: number;
  } | null;
  registerGateSummary?: {
    criticalOpenEntries: unknown[];
    clarifyWithClientEntries?: unknown[] | null;
    continuedWithHypothesisEntries?: unknown[] | null;
    revalidationRequiredEntries?: unknown[] | null;
    criticalRevalidationRequiredEntries?: unknown[] | null;
  } | null;
}): AffaireHubReadinessResult {
  const briefStatus = input.briefStatus ?? "missing";
  const reviewDocumentsCount = input.intakeReadiness?.reviewDocumentsCount ?? 0;
  const confirmedMissingPiecesCount =
    input.intakeReadiness?.confirmedMissingPiecesCount ?? 0;
  const confirmedCriticalMissingPiecesCount =
    input.intakeReadiness?.confirmedCriticalMissingPiecesCount ?? 0;
  const criticalOpenCount = input.registerGateSummary?.criticalOpenEntries.length ?? 0;
  const clarifyWithClientCount =
    input.registerGateSummary?.clarifyWithClientEntries?.length ?? 0;
  const continuedWithHypothesisCount =
    input.registerGateSummary?.continuedWithHypothesisEntries?.length ?? 0;
  const revalidationRequiredCount =
    input.registerGateSummary?.revalidationRequiredEntries?.length ?? 0;
  const criticalRevalidationRequiredCount =
    input.registerGateSummary?.criticalRevalidationRequiredEntries?.length ?? 0;
  const drivers: AffaireHubReadinessDriver[] = [];

  if (reviewDocumentsCount > 0) {
    drivers.push({
      code: "review_pending",
      source: "intake",
      severity: "critical",
      count: reviewDocumentsCount,
    });
  }

  if (briefStatus === "missing") {
    drivers.push({
      code: "brief_missing",
      source: "brief",
      severity: input.lineCount > 0 ? "warning" : "critical",
      count: 1,
    });
  } else if (briefStatus === "a_confirmer") {
    drivers.push({
      code: "brief_to_confirm",
      source: "brief",
      severity: input.lineCount > 0 ? "warning" : "critical",
      count: 1,
    });
  }

  if (confirmedCriticalMissingPiecesCount > 0) {
    drivers.push({
      code: "critical_missing_piece",
      source: "intake",
      severity: "critical",
      count: confirmedCriticalMissingPiecesCount,
    });
  }

  const warningMissingPiecesCount = Math.max(
    confirmedMissingPiecesCount - confirmedCriticalMissingPiecesCount,
    0
  );
  if (warningMissingPiecesCount > 0) {
    drivers.push({
      code: "warning_missing_piece",
      source: "intake",
      severity: "warning",
      count: warningMissingPiecesCount,
    });
  }

  if (clarifyWithClientCount > 0) {
    drivers.push({
      code: "client_clarification",
      source: "register",
      severity: criticalOpenCount > 0 ? "critical" : "warning",
      count: clarifyWithClientCount,
    });
  }

  if (continuedWithHypothesisCount > 0) {
    drivers.push({
      code: "continued_with_hypothesis",
      source: "register",
      severity: "warning",
      count: continuedWithHypothesisCount,
    });
  }

  if (revalidationRequiredCount > 0) {
    drivers.push({
      code: "revalidation_required",
      source: "register",
      severity:
        criticalRevalidationRequiredCount > 0 ? "critical" : "warning",
      count: revalidationRequiredCount,
    });
  }

  const workingBasisEstablished =
    briefStatus === "confirme" ||
    input.preliminaryStructureCanOpen === true ||
    input.lineCount > 0 ||
    continuedWithHypothesisCount > 0;
  const lacksWorkingBasis =
    briefStatus !== "confirme" &&
    input.preliminaryStructureCanOpen !== true &&
    input.lineCount === 0 &&
    continuedWithHypothesisCount === 0;
  const hasCriticalRegisterReservations =
    criticalOpenCount > 0 || criticalRevalidationRequiredCount > 0;

  let status: AffaireHubReadinessStatus = "ready";
  if (reviewDocumentsCount > 0) {
    status = "not_ready";
  } else if (lacksWorkingBasis) {
    status = "not_ready";
  } else if (
    confirmedCriticalMissingPiecesCount > 0 ||
    hasCriticalRegisterReservations
  ) {
    status = workingBasisEstablished ? "ready_with_reservations" : "not_ready";
  } else if (
    warningMissingPiecesCount > 0 ||
    clarifyWithClientCount > 0 ||
    continuedWithHypothesisCount > 0 ||
    revalidationRequiredCount > 0 ||
    briefStatus !== "confirme"
  ) {
    status = "ready_with_reservations";
  }

  return {
    status,
    workingBasis: workingBasisEstablished ? "established" : "insufficient",
    allowsContinuation: status !== "not_ready",
    briefStatus,
    drivers,
    intake: {
      reviewDocumentsCount,
      confirmedMissingPiecesCount,
      confirmedCriticalMissingPiecesCount,
    },
    register: {
      criticalOpenCount,
      clarifyWithClientCount,
      continuedWithHypothesisCount,
      revalidationRequiredCount,
      criticalRevalidationRequiredCount,
    },
  };
}

const PLAN_FILE_SUM_BATCH_SIZE = 500;
const AFFAIRE_PROJECT_VERSIONS_BATCH_SIZE = 1000;

export const findReadableAffaireProject = requestCache(async (
  context: AffaireContext,
  projectId: string
): Promise<AffaireHubProjectRow | null> => {
  // The affaire rule in read mode over the row the request's other checks share: not archived, and the member's own
  // unless their role reads every affaire of the tenant.
  const { data, error } = await readAffaireRow(context.supabase, context.tenantId, projectId);
  if (error) {
    throw mapSupabaseError(error, "Impossible de charger le projet affaire.");
  }

  if (!data || data.is_archived || !canAccessAffaire(context, data.user_id, "read")) return null;
  return data as AffaireHubProjectRow;
});

const fetchAffaireHubProjectOrThrow = requestCache(async (context: AffaireContext, projectId: string) => {
  const project = await findReadableAffaireProject(context, projectId);
  if (!project) {
    throw notFound("Affaire introuvable.");
  }

  return project;
});

/**
 * Une ligne dans l'une des versions de l'affaire : ses versions d'abord, puis une ligne au plus par lot de versions.
 * La lecture reste bornée par l'affaire, jamais par toutes les lignes de l'entreprise.
 */
async function readAffaireHasLineInAnyVersion(context: AffaireContext, versions: readonly { id: string }[]): Promise<boolean> {
  const { data, error } = await selectInChunks(versions.map((version) => version.id), (versionIds) =>
    context.supabase
      .from("estimate_items")
      .select("id")
      .eq("tenant_id", context.tenantId)
      .eq("item_type", "line")
      .in("version_id", versionIds)
      .limit(1));

  if (error) {
    throw mapSupabaseError(error, "Impossible de vérifier les lignes des versions de l'affaire.");
  }

  return data.length > 0;
}

function queryAffaireHubCurrentVersion(context: AffaireContext, projectId: string) {
  return context.supabase
    .from("estimate_versions")
    .select(AFFAIRE_HUB_VERSION_COLUMNS)
    .eq("tenant_id", context.tenantId)
    .eq("project_id", projectId)
    .order("version_number", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(1);
}

// Per request. A failed read (an error value) is never held: its waiting readers share one further attempt.
const readAffaireHubCurrentVersion = requestMemo(
  async (context: AffaireContext, projectId: string) => queryAffaireHubCurrentVersion(context, projectId).maybeSingle(),
  { failed: (answer) => answer.error !== null }
);

type AffaireVersionListRow = AffaireProjectVersionListItem & { status: string; updated_at: string };

/**
 * Every version of the affaire, a few columns each, page by page (the exact count ends the loop). Per request: the hub's
 * count and accepted version and the takeoff's version list share it. Its readers start before the approval projection,
 * which writes a draft's approval columns only (and its updated_at, used here to order accepted versions).
 */
const readAffaireProjectVersions = requestMemo(async (context: AffaireContext, projectId: string) => {
  const versions: AffaireVersionListRow[] = [];
  for (let offset = 0; ;) {
    // The exact count ends the loop on the last page, without asking for one more empty page; it does not depend on the
    // server's row cap, which may cut a page below the batch size.
    const { data, error, count } = await context.supabase
      .from("estimate_versions")
      .select("id, version_number, calc_engine_version, status, updated_at", { count: "exact" })
      .eq("project_id", projectId)
      .eq("tenant_id", context.tenantId)
      .order("version_number", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + AFFAIRE_PROJECT_VERSIONS_BATCH_SIZE - 1);
    if (error) throw mapSupabaseError(error, "Impossible de charger la liste des versions.");
    const rows = (data ?? []) as AffaireVersionListRow[];
    versions.push(...rows);
    offset += rows.length;
    if (rows.length === 0 || (typeof count === "number" && offset >= count)) return versions;
  }
});

// Share the hub's access checks and request-scoped version list across navigation and supplier pages.
export const affaireConsultations = requestCache(async (projectId: string) => {
  const context = await getAuthenticatedContext();
  const project = await findReadableAffaireProject(context, projectId);
  if (!project || !(context.tenantRole === "admin" ||
    (context.tenantRole === "engineer" && project.user_id === context.userId))) return null;
  const rows = await readAffaireProjectVersions(context, projectId);
  const versions = rows.filter(v => (v.status === "draft" || v.status === "accepted") && v.calc_engine_version != null &&
    !isRetiredEstimateEngine(v.calc_engine_version) && usesSaleCoefficients(requireEstimateEngineVersion(v)))
    .map(v => ({ id: v.id, number: v.version_number, accepted: v.status === "accepted" })).reverse();
  const current = rows.at(-1);
  return { versions, userId: context.userId, tenantId: context.tenantId,
    estimating: !latestAcceptedVersion(rows) && current?.status === "draft" && current.id === versions[0]?.id };
});

/** The latest accepted version, as its own read ordered them: the highest number, then the latest change. */
function latestAcceptedVersion(versions: readonly AffaireVersionListRow[]) {
  return versions.filter((version) => version.status === "accepted")
    .sort((left, right) => right.version_number - left.version_number || right.updated_at.localeCompare(left.updated_at))[0] ?? null;
}

async function readHubLines(context: AffaireContext, projectId: string, versionId: string, check?: EstimateOutlineCheck) {
  const { supabase, tenantId } = context;
  const outline = check ? await readLoadedEstimateOutline({ supabase, tenantId, projectId, versionId }, check) : null;
  if (outline) return { data: outline.filter(item => item.item_type === "line"), error: null };

  // The exact count and unique ids checked by readAllRows also give the line count.
  return readAllRows(() => supabase
    .rpc("read_estimate_version_items", { p_tenant_id: tenantId, p_version_id: versionId },
      { count: "exact", get: true })
    .select("id, item_type, source_provider")
    .eq("item_type", "line"), { concurrency: 4 });
}

async function fetchAffaireHubSummaryWithContext(
  context: AffaireContext,
  project: AffaireHubProjectRow,
  options: { liveV3Margin?: boolean; afterApproval?: EstimateOutlineCheck["after"] } = {}
): Promise<AffaireHubSummaryResult> {
  const [versions, currentVersionResult] = await Promise.all([
    readAffaireProjectVersions(context, project.id),
    readAffaireHubCurrentVersion(context, project.id),
  ]);

  if (currentVersionResult.error) {
    throw mapSupabaseError(
      currentVersionResult.error,
      "Impossible de charger la version courante."
    );
  }

  const currentVersion = (currentVersionResult.data ?? null) as AffaireHubVersionRow | null;
  // The accepted version's own columns: none to read when no version is accepted or when it is the current one.
  const accepted = latestAcceptedVersion(versions);
  const acceptedVersionPromise: Promise<AffaireHubVersionRow | null> = !accepted ? Promise.resolve(null)
    : accepted.id === currentVersion?.id && currentVersion.status === "accepted" ? Promise.resolve(currentVersion)
      : Promise.resolve(context.supabase
        .from("estimate_versions")
        .select(AFFAIRE_HUB_VERSION_COLUMNS)
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("id", accepted.id)
        .eq("status", "accepted")
        .maybeSingle()).then(({ data, error }) => {
        if (error) throw mapSupabaseError(error, "Impossible de charger la dernière version acceptée.");
        return (data ?? null) as AffaireHubVersionRow | null;
      });
  // Its failure is observed now and thrown once the reads below are done.
  void acceptedVersionPromise.catch(() => undefined);
  // Lot 3.2 (entrée 4) : la marque nette en direct d'un brouillon v3 se calcule pendant les lectures suivantes ;
  // sa preuve absorbe ses erreurs, la promesse ne rejette pas.
  const currentVersionSummaryPromise = !currentVersion
    ? Promise.resolve(null)
    : options.liveV3Margin === false
      ? Promise.resolve(toAffaireHubVersionSummary(currentVersion))
      : toAffaireHubVersionSummaryWithLiveMargin(context, project, currentVersion);

  let lineCount = 0;
  let hubReadiness: AffaireHubReadinessResult | null = null;
  let structureContinuation: AffairePreliminaryStructureCapability | null = null;
  let structureMode: EstimateStructureModeSummary | null = null;
  if (currentVersion) {
    const [
      lineItemsResult,
      intakeResult,
      registerGateSummaryResult,
      dpgfSource,
    ] = await Promise.all([
      readHubLines(context, project.id, currentVersion.id, options.afterApproval
        ? { before: currentVersion, after: options.afterApproval } : undefined),
      Promise.resolve(fetchAffaireIntakeWorkspace(project.id)).catch(() => null),
      Promise.resolve(
        fetchAffaireRegisterGateSummary({
          supabase: context.supabase as never,
          projectId: project.id,
          versionId: currentVersion.id,
        })
      ).catch(() => null),
      Promise.resolve(fetchAffaireHubDpgfSourceWithContext(context, project)).catch(
        () => null
      ),
    ]);

    if (lineItemsResult.error) {
      // The count of the same read used to fail first, with this message.
      throw mapSupabaseError(
        lineItemsResult.error,
        "Impossible de compter les lignes de la version."
      );
    }

    lineCount = lineItemsResult.data?.length ?? 0;
    structureMode = Array.isArray(lineItemsResult.data)
      ? resolveEstimateStructureModeSummary({
          items: lineItemsResult.data as Array<{
            item_type?: "section" | "line" | null;
            source_provider?: string | null;
          }>,
          linkedDpgfSource: dpgfSource
            ? {
                importStatus: dpgfSource.importStatus,
                mappedRowCount: dpgfSource.mappedRowCount,
              }
            : null,
        })
      : null;

    if (intakeResult) {
      structureContinuation = resolveAffairePreliminaryStructureCapability({
        briefDraft: intakeResult.briefOutdated ? null : intakeResult.briefDraft,
        documents: intakeResult.documents,
      });
    }

    if (intakeResult && registerGateSummaryResult) {
      hubReadiness = buildAffaireHubReadinessSnapshot({
        lineCount,
        briefStatus: intakeResult.briefOutdated ? null : intakeResult.briefDraft?.status ?? null,
        preliminaryStructureCanOpen: structureContinuation?.canOpen ?? false,
        intakeReadiness: intakeResult.readiness
          ? {
              reviewDocumentsCount: intakeResult.readiness.reviewDocumentsCount,
              confirmedMissingPiecesCount:
                intakeResult.readiness.confirmedMissingPiecesCount,
              confirmedCriticalMissingPiecesCount:
                intakeResult.readiness.confirmedCriticalMissingPiecesCount,
            }
          : null,
        registerGateSummary: registerGateSummaryResult,
      });
    }
  } else {
    const [intakeResult, registerGateSummaryResult] = await Promise.all([
      Promise.resolve(fetchAffaireIntakeWorkspace(project.id)).catch(() => null),
      Promise.resolve(
        fetchAffaireRegisterGateSummary({
          supabase: context.supabase as never,
          projectId: project.id,
          versionId: null,
        })
      ).catch(() => null),
    ]);

    if (intakeResult) {
      structureContinuation = resolveAffairePreliminaryStructureCapability({
        briefDraft: intakeResult.briefOutdated ? null : intakeResult.briefDraft,
        documents: intakeResult.documents,
      });
    }

    if (intakeResult && registerGateSummaryResult) {
      hubReadiness = buildAffaireHubReadinessSnapshot({
        lineCount: 0,
        briefStatus: intakeResult.briefOutdated ? null : intakeResult.briefDraft?.status ?? null,
        preliminaryStructureCanOpen: structureContinuation?.canOpen ?? false,
        intakeReadiness: intakeResult.readiness
          ? {
              reviewDocumentsCount: intakeResult.readiness.reviewDocumentsCount,
              confirmedMissingPiecesCount:
                intakeResult.readiness.confirmedMissingPiecesCount,
              confirmedCriticalMissingPiecesCount:
                intakeResult.readiness.confirmedCriticalMissingPiecesCount,
            }
          : null,
        registerGateSummary: registerGateSummaryResult,
      });
    }
  }

  const versionsCount = versions.length;
  // Une version courante vide ne suffit pas au démarrage quand une autre version de l'affaire a des lignes.
  const affaireHasLines =
    lineCount > 0 ||
    (currentVersion !== null && versionsCount > 1 && (await readAffaireHasLineInAnyVersion(context, versions)));
  const acceptedVersion = await acceptedVersionPromise;

  return {
    project: {
      id: project.id,
      isOwner: project.user_id === context.userId,
      canEditFiche: inScope(policyOf(context)[context.tenantRole].edit, project.user_id === context.userId),
      canManageDeposits: policyOf(context)[context.tenantRole].dossier,
      name: project.name,
      reference: project.reference,
      estimateReference: project.estimate_reference,
      clientName: project.client_name,
      ...readTender(project),
      siteAddress: project.site_address ?? null,
      siteContacts: readAffaireSiteContacts(project.site_contacts),
      customerId: project.customer_id ?? null,
      customerContactId: project.customer_contact_id ?? null,
      customerContact: toAffaireCustomerContact(project.customer_contact),
    },
    currentVersion: await currentVersionSummaryPromise,
    acceptedVersion: acceptedVersion ? toAffaireHubVersionSummary(acceptedVersion) : null,
    versionsCount,
    lineCount,
    affaireHasLines,
    hubReadiness,
    structureContinuation,
    structureMode,
  };
}

const fetchAffaireHubDpgfSourceWithContext = requestCache(async (
  context: AffaireContext,
  project: AffaireHubProjectRow
): Promise<AffaireHubDpgfSourceResult> => {
  const { data: importData, error: importError } = await context.supabase
    .from("dpgf_imports")
    .select(
      "id, filename, source_format, status, created_at, parse_mode, row_count, tenant_id, project_id"
    )
    .eq("tenant_id", context.tenantId)
    .eq("project_id", project.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (importError) {
    throw mapSupabaseError(importError, "Impossible de charger la source DPGF.");
  }

  const latestImport = (importData ?? null) as AffaireHubDpgfImportRow | null;
  if (!latestImport) {
    return null;
  }

  const [mappingResult, mappedRowsCountResult] = await Promise.all([
    context.supabase
      .from("dpgf_mappings")
      .select("id, status, created_at, updated_at, tenant_id, import_id")
      .eq("tenant_id", context.tenantId)
      .eq("import_id", latestImport.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    context.supabase
      .from("dpgf_rows_mapped")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", context.tenantId)
      .eq("import_id", latestImport.id),
  ]);

  const { data: mappingData, error: mappingError } = mappingResult;

  if (mappingError) {
    throw mapSupabaseError(mappingError, "Impossible de charger le statut de mapping DPGF.");
  }

  if (mappedRowsCountResult.error) {
    throw mapSupabaseError(
      mappedRowsCountResult.error,
      "Impossible de compter les lignes DPGF mappées."
    );
  }

  const latestMapping = (mappingData ?? null) as AffaireHubDpgfMappingRow | null;

  return {
    importId: latestImport.id,
    filename: latestImport.filename,
    sourceFormat: latestImport.source_format,
    importStatus: latestImport.status,
    mappingStatus: latestMapping?.status ?? null,
    importedAt: latestImport.created_at,
    mappingUpdatedAt: latestMapping?.updated_at ?? null,
    parseMode: latestImport.parse_mode,
    rowCount: toSafeInteger(latestImport.row_count),
    mappedRowCount: mappedRowsCountResult.count ?? 0,
  };
});

async function resolveTakeoffReviewVersionId(input: {
  context: AffaireContext;
  projectId: string;
  sourceVersionId: string | null;
  jobId: string;
  currentVersionId?: string | null;
}) {
  const currentVersionId =
    input.currentVersionId !== undefined
      ? input.currentVersionId
      : await (async () => {
          const { data: currentVersionData, error: currentVersionError } =
            await input.context.supabase
              .from("estimate_versions")
              .select("id" as never)
              .eq("tenant_id" as never, input.context.tenantId as never)
              .eq("project_id" as never, input.projectId as never)
              .order("version_number" as never, { ascending: false })
              .order("updated_at" as never, { ascending: false })
              .limit(1)
              .maybeSingle();

          if (currentVersionError) {
            throw mapSupabaseError(
              currentVersionError,
              "Impossible de résoudre la version courante pour la revue du métré."
            );
          }

          const currentVersionRow = (currentVersionData ?? null) as { id: string } | null;
          return currentVersionRow && typeof currentVersionRow.id === "string"
            ? currentVersionRow.id
            : null;
        })();

  if (!currentVersionId || currentVersionId === input.sourceVersionId) {
    return input.sourceVersionId;
  }

  const { data: linkData, error: linkError } = await input.context.supabase
    .from("takeoff_version_links")
    .select("target_version_id" as never)
    .eq("tenant_id" as never, input.context.tenantId as never)
    .eq("takeoff_job_id" as never, input.jobId as never)
    .eq("target_version_id" as never, currentVersionId as never)
    .limit(1)
    .maybeSingle();

  if (linkError) {
    throw mapSupabaseError(
      linkError,
      "Impossible de résoudre la version de revue du métré."
    );
  }

  return linkData ? currentVersionId : input.sourceVersionId;
}

async function fetchAffaireHubPlansSummaryWithContext(
  context: AffaireContext,
  project: AffaireHubProjectRow
): Promise<AffaireHubPlansSummaryResult> {
  const [planSetsResult, latestJobResult, currentVersionResult] = await Promise.all([
    context.supabase
      .from("plan_sets" as never)
      .select("id, name, metadata, estimate_version_id, created_at" as never, { count: "exact" })
      .eq("tenant_id" as never, context.tenantId as never)
      .eq("project_id" as never, project.id as never),
    context.supabase
      .from("takeoff_jobs")
      .select(
        "id, status, level, processing_strategy, provider_batch_state, source_file_name, created_at, error_code, error_message, estimate_version_id, plan_set_id" as never
      )
      .eq("tenant_id" as never, context.tenantId as never)
      // The affaire's own column: an analysis read outside any estimate version (the brief's automatic takeoff) is the
      // affaire's latest as much as one bound to a version.
      .eq("project_id" as never, project.id as never)
      // A plan opened by hand (« Mesurer ce plan à la main ») read nothing: it is never the affaire's latest analysis.
      .neq("execution_provider" as never, "hand" as never)
      .order("created_at" as never, { ascending: false })
      .limit(1)
      .maybeSingle(),
    // The same current version as the hub's, read once per request. Its id cannot change during a render: the approval
    // projection only touches the approval columns and updated_at of this very version, which keeps it first.
    readAffaireHubCurrentVersion(context, project.id),
  ]);

  if (planSetsResult.error) {
    throw mapSupabaseError(
      planSetsResult.error,
      "Impossible de compter les jeux de plans."
    );
  }

  if (latestJobResult.error) {
    throw mapSupabaseError(latestJobResult.error, "Impossible de charger le dernier job takeoff.");
  }
  if (currentVersionResult.error) {
    throw mapSupabaseError(
      currentVersionResult.error,
      "Impossible de charger la version courante du registre affaire."
    );
  }

  const currentVersionId =
    currentVersionResult.data &&
    typeof (currentVersionResult.data as { id?: unknown }).id === "string"
      ? ((currentVersionResult.data as { id: string }).id)
      : null;

  const planSetRows = (planSetsResult.data ?? []) as Array<{
    id: string;
    name: string | null;
    metadata: unknown;
    estimate_version_id: string | null;
    created_at: string | null;
  }>;
  const planSetCount = planSetsResult.count ?? planSetRows.length;
  const sortedPlanSetRows = [...planSetRows].sort((a, b) => {
    const aCreatedAt = a.created_at ?? "";
    const bCreatedAt = b.created_at ?? "";

    if (aCreatedAt !== bCreatedAt) {
      return bCreatedAt.localeCompare(aCreatedAt);
    }

    return a.id.localeCompare(b.id);
  });

  const currentDraftPlanSetRows =
    currentVersionId !== null
      ? sortedPlanSetRows.filter((ps) => ps.estimate_version_id === currentVersionId)
      : [];

  const autoProposePlanSetRows =
    currentDraftPlanSetRows.length > 0 ? currentDraftPlanSetRows : sortedPlanSetRows;

  // Find best plan set for auto-propose (import marker or latest draft row)
  let defaultPlanSetId: string | null = null;
  let defaultPlanSetName: string | null = null;
  let defaultPlanSetSource: string | null = null;
  if (autoProposePlanSetRows.length > 0) {
    const markedSet = autoProposePlanSetRows.find((ps) =>
      hasDefaultImportPlanSetMarker(ps.metadata),
    );
    const defaultPlanSet = markedSet ?? autoProposePlanSetRows[0];
    defaultPlanSetId = defaultPlanSet.id;
    defaultPlanSetName = defaultPlanSet.name?.trim() || null;
    const metadata =
      defaultPlanSet.metadata && typeof defaultPlanSet.metadata === "object"
        ? (defaultPlanSet.metadata as Record<string, unknown>)
        : null;
    defaultPlanSetSource =
      metadata && typeof metadata.source === "string" ? metadata.source : null;
  }

  let planFileCount = 0;
  let totalSizeBytes = 0;

  if (planSetCount > 0) {
    const { count: planFilesCount, error: planFilesCountError } = await context.supabase
      .from("plan_files")
      .select("id, plan_sets!inner(project_id)" as never, { count: "exact", head: true })
      .eq("tenant_id" as never, context.tenantId as never)
      .eq("plan_sets.project_id" as never, project.id as never)
      .limit(1);

    if (planFilesCountError) {
      throw mapSupabaseError(
        planFilesCountError,
        "Impossible de compter les fichiers de plans."
      );
    }

    planFileCount = planFilesCount ?? 0;

    let offset = 0;
    while (offset < planFileCount) {
      const end = offset + PLAN_FILE_SUM_BATCH_SIZE - 1;
      const { data: planFilesData, error: planFilesError } = await context.supabase
        .from("plan_files" as never)
        .select("file_size_bytes, plan_sets!inner(project_id)" as never)
        .eq("tenant_id" as never, context.tenantId as never)
        .eq("plan_sets.project_id" as never, project.id as never)
        .order("id" as never, { ascending: true })
        .range(offset, end);

      if (planFilesError) {
        throw mapSupabaseError(planFilesError, "Impossible de charger les fichiers de plans.");
      }

      const rows = (planFilesData ?? []) as Array<{
        file_size_bytes: number | string | null;
      }>;

      if (rows.length === 0) {
        break;
      }

      totalSizeBytes += rows.reduce(
        (total, row) => total + toSafeInteger(row.file_size_bytes),
        0
      );
      offset += rows.length;
    }
  }

  const latestJobRow = (latestJobResult.data ?? null) as {
    id: string;
    status: string;
    level: string;
    processing_strategy: string | null;
    provider_batch_state: string | null;
    source_file_name: string | null;
    created_at: string;
    error_code: string | null;
    error_message: string | null;
    estimate_version_id: string | null;
    plan_set_id: string | null;
  } | null;

  let latestJob: AffaireHubPlansSummaryResult["latestJob"] = null;
  let coveragePercent: number | null = null;
  let exceptionCount: number | null = null;
  let failureReasonLabel: string | null = null;
  let launchRecommendation: TakeoffDocumentRecommendation | null = null;
  let defaultPlanSetFileCount = 0;
  let defaultPlanSetUpdatedAt: string | null = null;
  let defaultPlanSetLatestJob: AffaireHubPlansSummaryResult["defaultPlanSetLatestJob"] =
    null;

  if (defaultPlanSetId) {
    const [defaultPlanFilesResult, defaultPlanSetLatestJobResult] =
      await Promise.all([
        context.supabase
          .from("plan_files")
          .select("file_name, file_type, page_count, created_at" as never)
          .eq("tenant_id" as never, context.tenantId as never)
          .eq("plan_set_id" as never, defaultPlanSetId as never)
          .order("created_at" as never, { ascending: true }),
        context.supabase
          .from("takeoff_jobs")
          .select(
            "status, created_at, estimate_version_id, plan_set_id" as never,
          )
          .eq("tenant_id" as never, context.tenantId as never)
          .eq("plan_set_id" as never, defaultPlanSetId as never)
          .order("created_at" as never, { ascending: false })
          .limit(1)
          .maybeSingle(),
      ]);

    const { data: defaultPlanFilesData, error: defaultPlanFilesError } =
      defaultPlanFilesResult;

    if (defaultPlanFilesError) {
      throw mapSupabaseError(
        defaultPlanFilesError,
        "Impossible de charger les fichiers du jeu de plans recommande."
      );
    }

    if (defaultPlanSetLatestJobResult.error) {
      throw mapSupabaseError(
        defaultPlanSetLatestJobResult.error,
        "Impossible de charger le dernier job du jeu de plans recommande.",
      );
    }

    const defaultPlanFiles = (defaultPlanFilesData ?? []) as Array<{
      file_name?: string | null;
      file_type?: string | null;
      page_count?: number | null;
      created_at?: string | null;
    }>;
    defaultPlanSetFileCount = defaultPlanFiles.length;
    defaultPlanSetUpdatedAt = defaultPlanFiles.reduce<string | null>(
      (latest, file) => {
        const createdAt = file.created_at ?? null;
        if (!createdAt) {
          return latest;
        }
        if (!latest || createdAt.localeCompare(latest) > 0) {
          return createdAt;
        }
        return latest;
      },
      null,
    );
    const defaultPlanSetLatestJobRow =
      (defaultPlanSetLatestJobResult.data ?? null) as {
        status: string;
        created_at: string;
        estimate_version_id: string | null;
        plan_set_id: string | null;
      } | null;
    if (defaultPlanSetLatestJobRow) {
      defaultPlanSetLatestJob = {
        status: defaultPlanSetLatestJobRow.status,
        planSetId: defaultPlanSetLatestJobRow.plan_set_id,
        estimateVersionId: defaultPlanSetLatestJobRow.estimate_version_id,
        createdAt: defaultPlanSetLatestJobRow.created_at,
      };
    }

    launchRecommendation = classifyTakeoffPlanSetSource({
      files: defaultPlanFiles.map((file) => ({
        file_name: file.file_name ?? "plan.pdf",
        file_type: file.file_type ?? "application/pdf",
        page_count:
          typeof file.page_count === "number" ? file.page_count : null,
      })),
    });
  }

  if (latestJobRow) {
    const isCompletedOrApplied =
      latestJobRow.status === "completed" || latestJobRow.status === "applied";
    const reviewVersionId = await resolveTakeoffReviewVersionId({
      context,
      projectId: project.id,
      sourceVersionId: latestJobRow.estimate_version_id,
      jobId: latestJobRow.id,
      currentVersionId,
    });

    // The DPGF comparison is a version's: an analysis read outside any version (and not carried over to the current one)
    // has none to read, nor to miss.
    if (isCompletedOrApplied && reviewVersionId) {
      try {
        const summary = await fetchTakeoffDpgfSummaryForHub({
          supabase: context.supabase,
          tenantId: context.tenantId,
          jobId: latestJobRow.id,
          versionId: reviewVersionId,
          projectId: project.id,
        });

        coveragePercent =
          summary.total_lines > 0
            ? Math.round(
                ((summary.total_lines - summary.lines_without_proof) /
                  summary.total_lines) *
                  100
              )
            : 0;
        exceptionCount =
          summary.to_confirm +
          summary.significant_gaps +
          summary.forced_manual +
          summary.unused_takeoff_items;
      } catch {
        // Leave coveragePercent/exceptionCount as null — UI will show degraded state
      }
    }

    if (latestJobRow.status === "failed" || latestJobRow.status === "canceled") {
      failureReasonLabel = getTakeoffFailureReasonLabel({
        errorCode: latestJobRow.error_code,
        fallbackMessage: latestJobRow.error_message,
      });
    }

    const mapped = resolveTakeoffVisibleJobStatus({
      status: latestJobRow.status,
      processingStrategy:
        latestJobRow.processing_strategy === "sync" ||
        latestJobRow.processing_strategy === "batch"
          ? latestJobRow.processing_strategy
          : null,
      providerBatchState:
        latestJobRow.provider_batch_state === "submitted" ||
        latestJobRow.provider_batch_state === "pending" ||
        latestJobRow.provider_batch_state === "running" ||
        latestJobRow.provider_batch_state === "succeeded" ||
        latestJobRow.provider_batch_state === "failed" ||
        latestJobRow.provider_batch_state === "cancelled" ||
        latestJobRow.provider_batch_state === "expired" ||
        latestJobRow.provider_batch_state === "unknown"
          ? latestJobRow.provider_batch_state
          : null,
      exceptionCount,
      compareSummaryUnavailable:
        isCompletedOrApplied && reviewVersionId !== null &&
        (coveragePercent === null || exceptionCount === null),
    });
    latestJob = {
      jobId: latestJobRow.id,
      status: mapped.status,
      label: mapped.label,
      reviewVersionId,
      planSetId: latestJobRow.plan_set_id ?? null,
      estimateVersionId: latestJobRow.estimate_version_id,
      createdAt: latestJobRow.created_at,
    };
  }

  const registerSummary = await fetchAffaireRegisterGateSummary({
    supabase: context.supabase as never,
    projectId: project.id,
    versionId: currentVersionId,
  });

  return {
    planSetCount,
    planFileCount,
    totalSizeBytes,
    defaultPlanSetId,
    defaultPlanSetName,
    defaultPlanSetSource,
    defaultPlanSetFileCount,
    defaultPlanSetUpdatedAt,
    ...(launchRecommendation ? { launchRecommendation } : {}),
    ...(defaultPlanSetLatestJob ? { defaultPlanSetLatestJob } : {}),
    latestJob,
    coveragePercent,
    exceptionCount,
    openQuestionsCount: registerSummary.openQuestionsCount,
    failureReasonLabel,
  };
}

type AffaireListFetchQuery<TPageSize extends number> = Omit<
  NormalizedAffaireListQuery,
  "size"
> & {
  size: TPageSize;
};

async function fetchAffaireListRowsWithContext<TPageSize extends number>(
  context: AffaireContext,
  query: AffaireListFetchQuery<TPageSize>
): Promise<AffaireListPageResult<TPageSize>> {
  const decodedCursor = query.cursor ? decodeAffaireCursor(query.cursor) : null;
  assertAffaireCursorMatchesSort(decodedCursor, query.sort);
  if (context.rolePolicy?.[context.tenantRole].open === "none") {
    return { items: [], pageSize: query.size, nextCursor: null, hasNextPage: false };
  }
  const targetRowCount = query.size + 1;
  const rows: ListAffairesPageRow[] = [];
  let pageCursor = decodedCursor;

  for (let batchIndex = 0; rows.length < targetRowCount; batchIndex += 1) {
    if (batchIndex >= 20) {
      throw new Error("AFFAIRES_PAGE_BATCH_LIMIT_EXCEEDED");
    }

    const fetchLimit = targetRowCount - rows.length;
    const { data, error } = await context.supabase.rpc("list_affaires_page", {
      p_tenant_id: context.tenantId,
      p_owner_user_id: affaireOwnerFilter(context, "read"),
      p_limit: fetchLimit,
      p_search: query.q,
      p_statuses: query.status,
      p_favorites_only: query.favoritesOnly,
      p_cursor_updated_at:
        pageCursor?.sort === "updatedAt" ? pageCursor.value : null,
      p_cursor_name: pageCursor?.sort === "name" ? pageCursor.value : null,
      p_cursor_total_ht_cents:
        pageCursor?.sort === "totalHtCents" ? pageCursor.value : null,
      p_cursor_project_id: pageCursor?.projectId ?? null,
      p_sort_by: query.sort,
      p_sort_dir: query.dir,
    } as never);

    if (error) {
      throw mapSupabaseError(error, "Impossible de charger la liste des affaires.");
    }

    const batchRows = (data ?? []) as ListAffairesPageRow[];
    rows.push(...batchRows);

    if (
      batchRows.length === 0 ||
      batchRows.length >= fetchLimit ||
      targetRowCount <= 101
    ) {
      break;
    }

    const lastBatchRow = batchRows.at(-1);
    if (!lastBatchRow) {
      break;
    }
    pageCursor = createAffaireCursorPayload(
      toAffaireListItem(lastBatchRow),
      query.sort
    );
  }
  const hasNextPage = rows.length > query.size;
  const pageRows = hasNextPage ? rows.slice(0, query.size) : rows;
  const items = pageRows.map(toAffaireListItem);
  const lastItem = items[items.length - 1] ?? null;
  const nextCursor =
    hasNextPage && lastItem
      ? encodeAffaireCursor(createAffaireCursorPayload(lastItem, query.sort))
      : null;

  return {
    items,
    pageSize: query.size,
    nextCursor,
    hasNextPage,
  };
}

// Only consumers that display monetary amounts need the second, guarded
// currency read. Metadata-only readers keep the RPC snapshot and its ordering.
export async function fetchAffaireListWithContext<TPageSize extends number>(
  context: AffaireContext,
  query: AffaireListFetchQuery<TPageSize>
): Promise<AffaireListPageResult<TPageSize>> {
  const page = await fetchAffaireListRowsWithContext(context, query);
  const { items } = page;
  // The list RPC projects amounts but no currency. Read only the versions it
  // selected, under the same tenant/RLS context, in bounded batches. Resolving
  // a project's newest version separately could label another version's amount.
  const versionIds = [...new Set(items.flatMap((item) => item.currentVersionId ? [item.currentVersionId] : []))];
  const { data: versions, error: currenciesError } = await selectInChunks(versionIds, (ids) => context.supabase
    .from("estimate_versions")
    .select("id, currency, total_ht_cents")
    .eq("tenant_id", context.tenantId)
    .in("id", ids));
  if (currenciesError) {
    throw mapSupabaseError(currenciesError, "Impossible de charger les devises des affaires.");
  }
  const versionsById = new Map(versions.map((version) => [version.id, {
    currency: normalizeEstimateCurrency(version.currency), totalHtCents: version.total_ht_cents,
  }]));
  for (const item of items) {
    if (!item.currentVersionId) continue;
    const version = versionsById.get(item.currentVersionId);
    // A save can change this same version between the RPC and this read, and
    // a version can vanish or carry an unsupported currency. Never combine the
    // RPC's earlier total with another read's currency, and never fail the
    // whole page for one row: withhold only that amount (rendered as « — »).
    // Its cursor was already derived from the RPC row and stays unchanged.
    if (!version?.currency || version.totalHtCents !== item.currentTotalHtCents) {
      item.currentTotalHtCents = null;
      item.currentCurrency = null;
      continue;
    }
    item.currentCurrency = version.currency;
  }

  return page;
}

const MANAGER_QUEUE_LIST_PAGE_SIZE: AffairePageSize = 100;
const MANAGER_QUEUE_MAX_PROJECTS = 200;
const MANAGER_QUEUE_TIME_BUDGET_MS = 6_500;

function assertManagerQueueWithinLimits(input: {
  deadlineAt: number;
  projectCount?: number;
}) {
  if (
    input.projectCount !== undefined &&
    input.projectCount > MANAGER_QUEUE_MAX_PROJECTS
  ) {
    throw new Error("MANAGER_QUEUE_PORTFOLIO_LIMIT_EXCEEDED");
  }

  if (Date.now() > input.deadlineAt) {
    throw new Error("MANAGER_QUEUE_TIME_BUDGET_EXCEEDED");
  }
}

async function fetchAllAffaireListItemsWithContext(
  context: AffaireContext,
  query: NormalizedAffaireListQuery,
  deadlineAt: number
): Promise<AffaireListItem[]> {
  const items: AffaireListItem[] = [];
  let cursor: string | null = null;

  while (true) {
    assertManagerQueueWithinLimits({ deadlineAt });
    const page: AffaireListPageResult = await fetchAffaireListWithContext(context, {
      ...query,
      manager: "all",
      size: MANAGER_QUEUE_LIST_PAGE_SIZE,
      cursor,
    });
    items.push(...page.items);

    if (!page.hasNextPage || !page.nextCursor) {
      return items;
    }

    cursor = page.nextCursor;
  }
}

/** The current versions, among `versionIds`, that hold at least one line: one read per chunk, one line per version. */
async function fetchVersionIdsWithLines(
  context: AffaireContext,
  versionIds: string[]
): Promise<Set<string>> {
  const { data, error } = await selectInChunks(versionIds, (ids) => context.supabase
    .from("estimate_versions")
    .select("id, estimate_items!estimate_items_version_id_fkey(id)")
    .eq("tenant_id", context.tenantId)
    .in("id", ids)
    .eq("estimate_items.tenant_id", context.tenantId)
    .eq("estimate_items.item_type", "line")
    .limit(1, { referencedTable: "estimate_items" }));

  if (error) {
    throw mapSupabaseError(
      error,
      "Impossible de qualifier la readiness manager des affaires."
    );
  }

  return new Set(data.flatMap((version) => version.estimate_items.length > 0 ? [version.id] : []));
}

/**
 * Qualifies the whole portfolio at once: the dossier signals, the register gates and the presence of lines are each
 * read for every affaire together, one request per table and per chunk of affaires. Only the stored bytes of a
 * dossier's plans are still checked affaire by affaire, within the time budget. The previous fan-out cost about
 * eight requests per affaire, ten affaires at a time, and exhausted the budget of a fifteen-affaire portfolio.
 */
async function classifyAffaireManagerQueueWithContext(
  context: AffaireContext,
  items: AffaireListItem[],
  deadlineAt: number
): Promise<{
  readinessByProjectId: Map<string, AffaireHubReadinessResult | null>;
  incompleteCount: number;
}> {
  const readinessByProjectId = new Map<string, AffaireHubReadinessResult | null>();
  assertManagerQueueWithinLimits({ deadlineAt });
  if (items.length === 0) {
    return { readinessByProjectId, incompleteCount: 0 };
  }

  const signals = await Promise.all([
    fetchAffaireIntakeManagerSignals({
      context: context as never,
      projectIds: items.map((item) => item.projectId),
      deadlineAt,
    }),
    fetchAffaireRegisterGateSummaries({
      supabase: context.supabase as never,
      scopes: items.map((item) => ({ projectId: item.projectId, versionId: item.currentVersionId })),
    }),
    fetchVersionIdsWithLines(
      context,
      items.flatMap((item) => item.currentVersionId ? [item.currentVersionId] : [])
    ),
  ]).catch((error: unknown) => {
    console.error("Affaire manager queue signals unavailable", {
      code: error && typeof error === "object" && "code" in error ? error.code : undefined,
      message: error instanceof Error ? error.message : undefined,
    });
    return null;
  });
  // The budget still bounds the qualification: past it, the caller gets the budget error, not a partial portfolio.
  assertManagerQueueWithinLimits({ deadlineAt });
  // A portfolio whose signals cannot be read is unqualified as a whole, never reported as ready.
  if (!signals) {
    return { readinessByProjectId, incompleteCount: items.length };
  }

  const [intakeSignals, registerGateSummaries, versionIdsWithLines] = signals;
  let incompleteCount = 0;
  for (const item of items) {
    const intakeSignal = intakeSignals.get(item.projectId);
    const registerGateSummary = registerGateSummaries.get(item.projectId);
    if (!intakeSignal || !registerGateSummary) {
      incompleteCount += 1;
      continue;
    }

    readinessByProjectId.set(item.projectId, buildAffaireHubReadinessSnapshot({
      // The readiness rules only ask whether the version has lines.
      lineCount: item.currentVersionId && versionIdsWithLines.has(item.currentVersionId) ? 1 : 0,
      briefStatus: intakeSignal.briefStatus,
      intakeReadiness: intakeSignal.readiness,
      registerGateSummary,
    }));
  }

  return {
    readinessByProjectId,
    incompleteCount,
  };
}

async function buildAffaireManagerQueueSummaryWithContext(
  context: AffaireContext,
  query: NormalizedAffaireListQuery
): Promise<{
  items: AffaireListItem[];
  summary: AffaireManagerQueueSummary;
  readinessByProjectId: Map<string, AffaireHubReadinessResult | null>;
}> {
  const deadlineAt = Date.now() + MANAGER_QUEUE_TIME_BUDGET_MS;
  const items = await fetchAllAffaireListItemsWithContext(
    context,
    query,
    deadlineAt
  );
  assertManagerQueueWithinLimits({
    deadlineAt,
    projectCount: items.length,
  });
  const { readinessByProjectId, incompleteCount } =
    await classifyAffaireManagerQueueWithContext(context, items, deadlineAt);

  return {
    items,
    summary: {
      counts: buildManagerQueueCounts(readinessByProjectId),
      incompleteCount,
    },
    readinessByProjectId,
  };
}

async function fetchAffaireCountersWithContext(
  context: AffaireContext,
  query: Pick<NormalizedAffaireListQuery, "q" | "status" | "favoritesOnly">
): Promise<AffaireCountersResult> {
  if (context.rolePolicy?.[context.tenantRole].open === "none") {
    return { totalCount: 0, filteredCount: 0, statusCounts: { draft: 0, sending: 0, sent: 0, accepted: 0, archived: 0 } };
  }
  const { data, error } = await context.supabase.rpc("get_affaires_counters", {
    p_tenant_id: context.tenantId,
    p_owner_user_id: affaireOwnerFilter(context, "read"),
    p_search: query.q,
    p_statuses: query.status,
    p_favorites_only: query.favoritesOnly,
  } as never);

  if (error) {
    throw mapSupabaseError(error, "Impossible de charger les compteurs affaires.");
  }

  const row = ((data ?? [])[0] as AffaireCountersRow | undefined) ?? {
    total_count: 0,
    filtered_count: 0,
    draft_count: 0,
    sending_count: 0,
    sent_count: 0,
    accepted_count: 0,
    archived_count: 0,
  };

  return normalizeAffaireCounters(row);
}

async function fetchAffaireManagerFilteredPageDataWithContext(
  context: AffaireContext,
  query: NormalizedAffaireListQuery
): Promise<AffairePageDataResult> {
  const baseQuery = {
    ...query,
    manager: "all" as const,
    cursor: null,
  };

  const baseCounters = await fetchAffaireCountersWithContext(context, baseQuery);
  assertManagerQueueWithinLimits({
    deadlineAt: Number.POSITIVE_INFINITY,
    projectCount: baseCounters.filteredCount,
  });
  const managerQueueData = await buildAffaireManagerQueueSummaryWithContext(
    context,
    baseQuery
  );

  if (managerQueueData.summary.incompleteCount > 0) {
    throw new Error("MANAGER_QUEUE_CLASSIFICATION_INCOMPLETE");
  }

  const filteredItems = managerQueueData.items.filter((item) =>
    matchesManagerQueueFilter(
      managerQueueData.readinessByProjectId.get(item.projectId) ?? null,
      query.manager
    )
  );

  return {
    list: paginateAffaireItems(filteredItems, query),
    counters: {
      totalCount: baseCounters.totalCount,
      filteredCount: filteredItems.length,
      statusCounts: buildStatusCounts(filteredItems),
    },
    managerQueue: managerQueueData.summary,
  };
}

export async function fetchAffaireManagerQueueSummary(
  input: Pick<AffaireListQuery, "q" | "status" | "favorites"> = {}
): Promise<AffaireManagerQueueSummary> {
  const context = await getAuthenticatedContext();
  const query = normalizeAffaireListQuery(input);
  const counters = await fetchAffaireCountersWithContext(context, query);
  assertManagerQueueWithinLimits({
    deadlineAt: Number.POSITIVE_INFINITY,
    projectCount: counters.filteredCount,
  });
  const result = await buildAffaireManagerQueueSummaryWithContext(context, {
    ...query,
    manager: "all",
    cursor: null,
  });
  return result.summary;
}

export type AffaireDashboardWorkspaceResult = {
  affaires: AffaireDashboardOverviewResult["recentAffaires"];
  counters: AffaireCountersResult;
  nextCursor: string | null;
  previousCursor: string | null;
};

/** Metadata only: one bounded list RPC and global counters; no per-affaire reads. */
export async function fetchAffaireDashboardWorkspace(input: DashboardQuery): Promise<AffaireDashboardWorkspaceResult> {
  const context = await getAuthenticatedContext();
  const recent = input.view === "recent";
  const backwards = !recent && input.direction === "previous" && Boolean(input.cursor);
  const query = normalizeAffaireListQuery({
    status: input.view === "draft" || input.view === "sent" || input.view === "accepted" ? [input.view] : null,
    cursor: recent ? null : input.cursor,
    dir: backwards ? "asc" : "desc",
  });
  const [page, counters] = await Promise.all([
    fetchAffaireListRowsWithContext(context, { ...query, size: recent ? 5 : 20 }),
    fetchAffaireCountersWithContext(context, normalizeAffaireListQuery({})),
  ]);
  const items = backwards ? [...page.items].reverse() : page.items;
  const first = items[0];
  const last = items.at(-1);
  const cursorFor = (item: AffaireListItem) => encodeAffaireCursor(createAffaireCursorPayload(item, "updatedAt"));
  const hasPreviousPage = !recent && (backwards ? page.hasNextPage : Boolean(input.cursor));
  const hasNextPage = !recent && (backwards ? Boolean(input.cursor) : page.hasNextPage);
  return {
    affaires: items.map(item => ({
      projectId: item.projectId, projectName: item.projectName, projectReference: item.projectReference,
      projectClient: item.projectClient, currentStatus: item.currentStatus, currentUpdatedAt: item.currentUpdatedAt,
    })),
    counters,
    previousCursor: hasPreviousPage ? first ? cursorFor(first) : input.cursor : null,
    nextCursor: hasNextPage ? last ? cursorFor(last) : input.cursor : null,
  };
}

export async function fetchAffairePageData(
  input: AffaireListQuery = {}
): Promise<AffairePageDataResult> {
  const context = await getAuthenticatedContext();
  const query = normalizeAffaireListQuery(input);

  if (query.manager !== "all") {
    return fetchAffaireManagerFilteredPageDataWithContext(context, query);
  }

  const [list, counters] = await Promise.all([
    fetchAffaireListWithContext(context, query),
    fetchAffaireCountersWithContext(context, query),
  ]);

  return {
    list,
    counters,
    managerQueue: null,
  };
}

/** Only the visible project and the accepted version's own amount are needed by the takeoff review. */
export async function fetchAffaireQuantityReviewHeader(projectId: string) {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  const { data, error } = await context.supabase.from("estimate_versions")
    .select("total_ht_cents, currency")
    .eq("tenant_id", context.tenantId)
    .eq("project_id", project.id)
    .eq("status", "accepted")
    .order("version_number", { ascending: false })
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de charger le montant accepté.");
  const currency = normalizeEstimateCurrency(data?.currency);
  return { name: project.name, acceptedAmount: data?.total_ht_cents != null && currency
    ? formatCurrency(data.total_ht_cents, currency) : null };
}

export const fetchAffaireProjectBasic = requestCache(
  async (projectId: string): Promise<AffaireHubProject> => {
    const context = await getAuthenticatedContext();
    const row = await fetchAffaireHubProjectOrThrow(context, projectId);
    return {
      id: row.id,
      name: row.name,
      reference: row.reference,
      clientName: row.client_name,
    };
  }
);

export async function fetchAffaireHubCurrentVersion(
  projectId: string
): Promise<AffaireHubVersionRow | null> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  const result = await readAffaireHubCurrentVersion(context, project.id);
  if (result.error) {
    throw mapSupabaseError(result.error, "Impossible de charger la version courante.");
  }
  return result.data;
}

export async function fetchAffaireHubCurrentVersionAfterApproval(
  projectId: string,
  expectedVersionId: string | null,
): Promise<{ version: AffaireHubVersionRow; receipt: symbol | null; summary: AffaireHubVersionSummary } | null> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  // Approval projection can write the version inside this request. Read outside
  // React cache; the explicit signal also opts out of Next fetch deduplication.
  const receipt = expectedVersionId ? loadedEstimateItemsReceipt({
    supabase: context.supabase, tenantId: context.tenantId, versionId: expectedVersionId,
  }) : null;
  const result = await queryAffaireHubCurrentVersion(context, project.id)
    .abortSignal(new AbortController().signal)
    .maybeSingle();
  if (result.error) {
    throw mapSupabaseError(result.error, "Impossible de relire la version après les contrôles d’approbation.");
  }
  if ((result.data?.id ?? null) !== expectedVersionId) {
    throw conflict("La version courante de l’affaire a changé. Rechargez la page avant de préparer l’envoi.", undefined, "VERSION_CONFLICT");
  }
  return result.data ? {
    version: result.data,
    receipt,
    summary: await toAffaireHubVersionSummaryWithLiveMargin(context, project, result.data),
  } : null;
}

export async function fetchAffaireHubSummary(
  projectId: string,
  options: { liveV3Margin?: boolean } = {}
): Promise<AffaireHubSummaryResult> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  return fetchAffaireHubSummaryWithContext(context, project, options);
}

export async function fetchAffaireHubDpgfSource(
  projectId: string
): Promise<AffaireHubDpgfSourceResult> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  return fetchAffaireHubDpgfSourceWithContext(context, project);
}

export const fetchAffaireHubPlansSummary = requestCache(
  async (projectId: string): Promise<AffaireHubPlansSummaryResult> => {
    const context = await getAuthenticatedContext();
    const project = await fetchAffaireHubProjectOrThrow(context, projectId);
    return fetchAffaireHubPlansSummaryWithContext(context, project);
  }
);

/**
 * The plans' summary with the list's decisions, for the overview's « Du plan au prix » only (the hub page and the
 * overview's own reload, never the dossier's poll, the estimate page or the cockpit): the summary is the request's
 * shared read, and the table's count is read once a reading finished, the only time the review step says it.
 */
export const fetchAffaireHubPlansSummaryWithItemDecisions = requestCache(
  async (projectId: string): Promise<AffaireHubPlansSummaryResult> => {
    const summary = await fetchAffaireHubPlansSummary(projectId);
    // Once the latest job is over, whatever it ended on: a partial request keeps the answers of its finished plans.
    const finished = summary.latestJob !== null && !(TAKEOFF_IN_FLIGHT_VISIBLE_JOB_STATUSES as readonly string[]).includes(summary.latestJob.status);
    if (!finished) return { ...summary, itemDecisions: null };
    const itemDecisions = await readAffaireHubItemDecisions(await getAuthenticatedContext(), projectId);
    return itemDecisions === undefined ? summary : { ...summary, itemDecisions };
  }
);

async function fetchAffaireHubCoreDataWithContext(
  context: AffaireContext,
  project: AffaireHubProjectRow,
  afterApproval?: EstimateOutlineCheck["after"]
): Promise<AffaireHubCoreDataResult> {
  const [summaryResult, dpgfSourceResult] = await Promise.allSettled([
    fetchAffaireHubSummaryWithContext(context, project, { afterApproval }),
    fetchAffaireHubDpgfSourceWithContext(context, project),
  ]);

  if (summaryResult.status === "rejected") {
    throw summaryResult.reason;
  }

  return { summary: summaryResult.value, dpgfSourceResult };
}

export async function fetchAffaireHubCoreData(
  projectId: string,
  afterApproval?: EstimateOutlineCheck["after"]
): Promise<AffaireHubCoreDataResult> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  return fetchAffaireHubCoreDataWithContext(context, project, afterApproval);
}

/** The versions of « Chiffrage », page by page, behind the hub's own check of the affaire. */
export async function fetchAffaireHubTimeline(
  projectId: string,
  page?: number
): Promise<AffaireHubTimelineResult> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  return listEstimateProjectVersions({ projectId: project.id, page: normalizeHubTimelinePage(page) });
}

async function fetchAffaireHubMarginAnalysisWithContext(
  context: AffaireContext,
  project: AffaireHubProjectRow
): Promise<AffaireHubMarginCardData> {
  const { data: versionsData, error: versionsError } = await readAllRows(() => context.supabase
    .from("estimate_versions")
    .select(
      "id, project_id, version_number, status, total_ht_cents, margin_multiplier, margin_mode, tax_rate_bp, discount_bp, discount_amount_cents, discount_mode, discount_steps, global_coefficient, updated_at, calc_engine_version, rounding_mode, rounding_step_cents, contractor_role, sale_coefficient_fo, sale_coefficient_mo, content_revision, calc_snapshot_content_revision, calc_snapshot_context",
      { count: "exact" }
    )
    .eq("tenant_id", context.tenantId)
    .eq("project_id", project.id)
    .order("version_number", { ascending: true }));

  if (versionsError) {
    throw mapSupabaseError(versionsError, "Impossible de charger les versions pour l'analyse de marge.");
  }

  const versions = (versionsData ?? []) as MarginAnalysisVersionRow[];
  if (versions.length === 0) return null;

  const currentVersion = versions[versions.length - 1];

  const { data: itemsData, error: itemsError } = await readAllRows(() => context.supabase
    .from("estimate_items")
    .select(MARGIN_ANALYSIS_ITEM_COLUMNS, { count: "exact" })
    .eq("tenant_id", context.tenantId)
    .eq("version_id", currentVersion.id), { concurrency: 4 });

  if (itemsError) {
    throw mapSupabaseError(itemsError, "Impossible de charger les lignes pour l'analyse de marge.");
  }

  const items = (itemsData ?? []) as MarginAnalysisItem[];
  if (items.length === 0) return marginEvolutionV3Notice([currentVersion]);

  const rootSections = items.filter(
    (item) => item.item_type === "section" && item.parent_id === null
  );
  const rootSectionIds = rootSections.map((s) => s.id);

  if (rootSectionIds.length === 0) return marginEvolutionV3Notice([currentVersion]);

  const marginMultiplier = Number.isFinite(currentVersion.margin_multiplier)
    ? currentVersion.margin_multiplier
    : 1;
  const taxRateBp = currentVersion.tax_rate_bp ?? 0;
  const globalCoefficient = currentVersion.global_coefficient ?? 1;
  const marginMode: MarginMode =
    currentVersion.margin_mode === "tiered" ? "tiered" : "fixed";
  const discountMode: DiscountMode =
    currentVersion.discount_mode === "cascade" ? "cascade" : "simple";
  const discountStepsBp = (currentVersion.discount_steps ?? []).map(
    (step) => step ?? 0
  );
  const discountCents = computeStoredDiscountCents(
    {
      margin_multiplier: marginMultiplier,
      tax_rate_bp: taxRateBp,
      discount_bp: currentVersion.discount_bp ?? 0,
      discount_amount_cents: currentVersion.discount_amount_cents,
      discount_mode: discountMode,
      discount_steps: currentVersion.discount_steps ?? [],
      global_coefficient: globalCoefficient,
      total_ht_cents: currentVersion.total_ht_cents,
    },
    items
  );

  // EST-E26 (T6, étape 11) : contexte tenant réel, comme le devis.
  // Le flag remplace l'auto-détection du payload split (4e copie divergente
  // supprimée, cf. phase B §4) ; le barème n'est chargé qu'en mode paliers,
  // ignoré jusqu'ici au profit d'un `marginMode: "fixed"` codé en dur.
  const [laborRateById, isLaborSplitEnabled, marginTiers] = await Promise.all([
    readMarginLaborRates(context, items),
    isFeatureEnabled(
      context.tenantId,
      "EST_031_LABOR_SPLIT",
      { supabase: context.supabase }
    ),
    marginMode === "tiered"
      ? loadMarginTiersForTotals({
          supabase: context.supabase,
          tenantId: context.tenantId,
        })
      : Promise.resolve([] as MarginTier[]),
  ]);

  // Lot 2, sous-lot 2.5 (F19) : une v3 est analysée par la façade (moteur 3), jamais par le moteur historique.
  const currentEngine = resolveEstimateEngineVersionForDisplay(currentVersion);
  const currentIsV3 = currentEngine !== null && usesSaleCoefficients(currentEngine);
  const v3Analysis = currentIsV3
    ? computeV3MarginAnalysis({
        version: currentVersion,
        items,
        laborRatesById: laborRateById,
        laborSplitEnabled: isLaborSplitEnabled,
      })
    : null;
  if (currentIsV3 && !v3Analysis) return marginEvolutionV3Notice([currentVersion]);
  const v3Totals = await readMarginEvolutionV3Totals({
    context,
    versions,
    currentVersionId: currentVersion.id,
    laborSplitEnabled: isLaborSplitEnabled,
  });
  if (v3Analysis) {
    // Une version courante émise garde son gel frais (lu ci-dessus) ou reste sans point, comme les autres versions.
    if (currentVersion.status === "draft" && !v3Totals.has(currentVersion.id)) {
      v3Totals.set(currentVersion.id, { saleCents: v3Analysis.global.saleCents, costCents: v3Analysis.global.costCents });
    }
    return {
      ...v3Analysis,
      versionEvolution: buildMarginVersionEvolution(versions, v3Totals),
      ...marginEvolutionV3Notice(versions, v3Totals),
      currentVersionId: currentVersion.id,
    };
  }

  // Les lots de l’analyse se partagent la vente du pied, y compris le coefficient
  // global et la remise. Le calcul du devis conserve son propre moteur.
  const baseComputationInput = {
    items,
    isLaborSplitEnabled,
    laborRateById,
    laborRateAtelierById: laborRateById,
    laborRateChantierById: laborRateById,
    // L'arrondi ne joue que sur le TTC, non utilisé par l'analyse de marge.
    roundingMode: "none" as const,
    roundingStepCents: 0,
    calcEngineVersion: 1 as const,
  };

  // Pass 1 — Costs (margin=1, no coefficient, no discount)
  const costBreakdown = computeEstimateBreakdown({
    ...baseComputationInput,
    taxRateBp: 0,
    marginMultiplier: 1,
    marginMode: "fixed",
    marginTiers: [],
    globalCoefficient: 1,
    discountMode: "simple",
    discountCents: 0,
    discountStepsBp: [],
  });

  // Pass 2 — Sales : coefficient et remise passés SÉPARÉMENT (plus jamais pliés
  // dans le multiplicateur de marge, qui arrondissait ligne à ligne).
  const saleBreakdown = computeEstimateBreakdown({
    ...baseComputationInput,
    taxRateBp,
    marginMultiplier,
    marginMode,
    marginTiers,
    globalCoefficient,
    discountMode,
    discountCents,
    discountStepsBp,
  });

  // 7. Global totals — la vente globale est LE PIED, pas la somme des sections :
  // le coefficient y est appliqué une seule fois (écart d'arrondi ~4 €/400 lignes).
  const globalCostCents = costBreakdown.totals.costSubtotalCents;
  const globalSaleCents = saleBreakdown.totals.saleTotalCents;

  const globalMarginEurCents = globalSaleCents - globalCostCents;
  const globalMarginPercent =
    globalCostCents > 0 ? ((globalSaleCents - globalCostCents) / globalCostCents) * 100 : 0;

  const lines = [...saleBreakdown.lineById];
  const costs = allocateProRata(costBreakdown.totals.saleSubtotalCents, lines.map(([id]) =>
    costBreakdown.lineById.get(id)?.saleGrossCents ?? 0));
  const sales = allocateProRata(saleBreakdown.totals.saleSubtotalCents, lines.map(([, line]) => line.saleGrossCents));
  const discounts = allocateProRata(saleBreakdown.totals.discountCents, sales);
  const amountsBySection = groupMarginAmountsBySection(items, lines.map(([id], index) => ({
    id, costCents: costs[index], saleCents: sales[index] - discounts[index],
  })));

  const sections: MarginSectionBreakdown[] = rootSections
    .sort((a, b) => a.position - b.position)
    .map((section) => {
      const amounts = amountsBySection.get(section.id);
      const costCents = amounts?.cost ?? 0;
      const saleCents = amounts?.sale ?? 0;
      const marginEurCents = saleCents - costCents;
      const marginPercent =
        costCents > 0 ? ((saleCents - costCents) / costCents) * 100 : 0;

      return {
        sectionId: section.id,
        sectionTitle: section.title,
        sectionPosition: section.position,
        costCents,
        saleCents,
        marginPercent,
        marginEurCents,
      };
    });

  const versionEvolution = buildMarginVersionEvolution(versions, v3Totals);

  return {
    global: {
      costCents: globalCostCents,
      saleCents: globalSaleCents,
      marginPercent: globalMarginPercent,
      marginEurCents: globalMarginEurCents,
      marginMultiplier: saleBreakdown.totals.appliedMarginMultiplier,
      globalCoefficient: saleBreakdown.totals.globalCoefficient,
      discountCents: saleBreakdown.totals.discountCents,
    },
    sections,
    versionEvolution,
    ...marginEvolutionV3Notice(versions, v3Totals),
    currentVersionId: currentVersion.id,
  };
}

/** Sous-lot 2.10a (N3) : le moteur de chaque version dit aux entrées du métré si elle peut en être la cible. */
export type AffaireProjectVersionListItem = { id: string; version_number: number; calc_engine_version: number | null };

export const fetchProjectVersionList = requestCache(
  async (
    projectId: string
  ): Promise<AffaireProjectVersionListItem[]> => {
    const context = await getAuthenticatedContext();
    const project = await fetchAffaireHubProjectOrThrow(context, projectId);
    const versions = await readAffaireProjectVersions(context, project.id);
    return versions.map(({ id, version_number, calc_engine_version }) => ({ id, version_number, calc_engine_version }));
  }
);

export async function fetchAffaireHubMarginAnalysis(
  projectId: string
): Promise<AffaireHubMarginAnalysisResult> {
  const data = await fetchAffaireHubMarginCardData(projectId);
  // L'analyse seule : l'avis v3 rendu sans analyse ne sert qu'à la carte du hub.
  return data !== null && "global" in data ? data : null;
}

/** Full hub card: retain the standalone v3 notice when no analysis is calculable. */
export async function fetchAffaireHubMarginCardData(
  projectId: string
): Promise<AffaireHubMarginCardData> {
  const context = await getAuthenticatedContext();
  const project = await fetchAffaireHubProjectOrThrow(context, projectId);
  return fetchAffaireHubMarginAnalysisWithContext(context, project);
}
