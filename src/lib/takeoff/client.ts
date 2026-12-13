import { TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE } from "@/lib/takeoff/limits";
import { revisionResponseSchema, type RevisionRequest } from "@/lib/takeoff/contribution-revision-contracts";
import { pageSurfaceBasisResultSchema, type PageSurfaceBasis } from "@/lib/takeoff/page-surface-basis";
import { redistributionResponseSchema, type RedistributionRequest } from "@/lib/takeoff/item-redistribution-contracts";
import { parseTakeoffApplyResponse, parseTakeoffPreviewConversionResponse } from "@/lib/takeoff/apply-response-contracts";
import {
  takeoffSendPreviewResponseSchema,
  takeoffSendResponseSchema,
  type TakeoffSendPreviewRequest,
  type TakeoffSendPreviewResponse,
  type TakeoffSendRequest,
  type TakeoffSendResponse,
} from "@/lib/takeoff/send-contracts";
import {
  itemSendConfirmResponseSchema,
  itemSendPreviewResponseSchema,
  type ItemSendConfirmRequest,
  type ItemSendConfirmResponse,
  type ItemSendPreviewRequest,
  type ItemSendPreviewResponse,
} from "@/lib/takeoff/item-send-contracts";
import { parseTakeoffResponse } from "@/lib/takeoff/response-contracts";
import { parseTakeoffJobCompareResponse } from "@/lib/takeoff/compare-response-contracts";
import { parseTakeoffItemBatchPatchResponse } from "@/lib/takeoff/item-response-contracts";
import {
  JOB_REVIEW_MEDIA_TYPE, jobReviewResultSchema, parseTakeoffJobActionResponse, parseTakeoffJobDetailResponse,
  parseTakeoffJobListResponse, parseTakeoffJobReviewPage, type TakeoffJobReview, type TakeoffJobReviewPage,
} from "@/lib/takeoff/job-response-contracts";
import { parseSaveTakeoffDpgfManualLinkResponse, parseSaveTakeoffReviewDecisionResponse } from "@/lib/takeoff/review-response-contracts";
import { parseTakeoffRiskRadarResponse, parseUpdateTakeoffRiskAlertStatusResponse } from "@/lib/takeoff/risk-response-contracts";
import {
  parseTakeoffPriceSuggestionResponse,
  parseTakeoffPriceSuggestionReviewResponse,
} from "@/lib/takeoff/price-suggestion-contracts";
import {
  DPGF_QUANTITIES_MEDIA_TYPE, parseTakeoffDpgfQuantitiesResponse,
  DPGF_REVIEW_MEDIA_TYPE, parseTakeoffDpgfReviewResponse,
  DPGF_SUMMARY_MEDIA_TYPE, parseTakeoffDpgfComparisonResponse, parseTakeoffDpgfSummaryResponse,
} from "@/lib/takeoff/dpgf-comparison-contracts";
import { parseTakeoffLineEvidencePanelResponse } from "@/lib/takeoff/line-evidence-contracts";
import { getEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { ESTIMATE_DRAFT_LOCK_SESSION_HEADER } from "@/lib/estimates/lock-session";
import type {
  CreatePlanSetInput as SharedCreatePlanSetInput,
  CreateTakeoffMappingRuleInput as SharedCreateTakeoffMappingRuleInput,
  PlanFileCreateResponse as SharedPlanFileCreateResponse,
  PlanFileDeleteResponse as SharedPlanFileDeleteResponse,
  PlanFilesListResponse as SharedPlanFilesListResponse,
  PlanSetDeleteResponse as SharedPlanSetDeleteResponse,
  PlanSetListItem as SharedPlanSetListItem,
  PlanSetMutationResponse as SharedPlanSetMutationResponse,
  PlanSetsListResponse as SharedPlanSetsListResponse,
  RegisterPlanFileInput as SharedRegisterPlanFileInput,
  SaveTakeoffDpgfManualLinkInput as SharedSaveTakeoffDpgfManualLinkInput,
  SaveTakeoffDpgfManualLinkResponse as SharedSaveTakeoffDpgfManualLinkResponse,
  SaveTakeoffReviewDecisionInput as SharedSaveTakeoffReviewDecisionInput,
  SaveTakeoffReviewDecisionResponse as SharedSaveTakeoffReviewDecisionResponse,
  GetTakeoffPriceSuggestionQuery as SharedGetTakeoffPriceSuggestionQuery,
  RequestTakeoffPriceSuggestionInput as SharedRequestTakeoffPriceSuggestionInput,
  ReviewTakeoffPriceSuggestionInput as SharedReviewTakeoffPriceSuggestionInput,
  ReviewTakeoffPriceSuggestionResponse as SharedReviewTakeoffPriceSuggestionResponse,
  TakeoffPriceSuggestionResponse as SharedTakeoffPriceSuggestionResponse,
  TakeoffActivityCenterResponse as SharedTakeoffActivityCenterResponse,
  TakeoffApplyRequest as SharedTakeoffApplyRequest,
  TakeoffApplyResponse as SharedTakeoffApplyResponse,
  TakeoffDpgfComparisonResponse as SharedTakeoffDpgfComparisonResponse,
  TakeoffRiskRadarQuery as SharedTakeoffRiskRadarQuery,
  TakeoffRiskRadarResponse as SharedTakeoffRiskRadarResponse,
  TakeoffItemBatchPatchRequest as SharedTakeoffItemBatchPatchRequest,
  TakeoffItemBatchPatchResponse as SharedTakeoffItemBatchPatchResponse,
  TakeoffJobCompareResponse as SharedTakeoffJobCompareResponse,
  TakeoffJobActionResponse as SharedTakeoffJobActionResponse,
  TakeoffJobDetailResponse as SharedTakeoffJobDetailResponse,
  TakeoffJobListQuery as SharedTakeoffJobListQuery,
  TakeoffJobListResponse as SharedTakeoffJobListResponse,
  TakeoffLevel as SharedTakeoffLevel,
  TakeoffLineEvidencePanelResponse as SharedTakeoffLineEvidencePanelResponse,
  TakeoffMappingRule as SharedTakeoffMappingRule,
  TakeoffMappingOverride as SharedTakeoffMappingOverride,
  TakeoffMappingRuleDeleteResponse as SharedTakeoffMappingRuleDeleteResponse,
  TakeoffMappingRuleMutationResponse as SharedTakeoffMappingRuleMutationResponse,
  TakeoffMappingRulesListResponse as SharedTakeoffMappingRulesListResponse,
  TakeoffPreviewConversionRequest as SharedTakeoffPreviewConversionRequest,
  TakeoffPreviewConversionResponse as SharedTakeoffPreviewConversionResponse,
  UpdateTakeoffRiskAlertStatusInput as SharedUpdateTakeoffRiskAlertStatusInput,
  UpdateTakeoffRiskAlertStatusResponse as SharedUpdateTakeoffRiskAlertStatusResponse,
  UpdateTakeoffMappingRuleInput as SharedUpdateTakeoffMappingRuleInput,
} from "@/lib/takeoff/types";
import {
  TakeoffApiError,
  isTakeoffApiError,
  TAKEOFF_READ_REQUEST_TIMEOUT_MS,
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS,
} from "@/lib/takeoff/client-http";
import { isRecord, toNonEmptyString } from "@/lib/value-guards";

export {
  TakeoffApiError,
  isTakeoffApiError,
  TAKEOFF_READ_REQUEST_TIMEOUT_MS,
  TAKEOFF_WRITE_REQUEST_TIMEOUT_MS,
};

export type TakeoffLevel = SharedTakeoffLevel;
export type TakeoffJobDetailResponse = SharedTakeoffJobDetailResponse;
export type TakeoffJobListQuery = SharedTakeoffJobListQuery;
export type TakeoffJobListResponse = SharedTakeoffJobListResponse;
export type TakeoffJobActionResponse = SharedTakeoffJobActionResponse;
export type TakeoffJobCompareResponse = SharedTakeoffJobCompareResponse;
export type TakeoffApplyRequest = SharedTakeoffApplyRequest;
export type TakeoffApplyResponse = SharedTakeoffApplyResponse;
export type TakeoffPreviewConversionRequest = SharedTakeoffPreviewConversionRequest;
export type TakeoffPreviewConversionResponse = SharedTakeoffPreviewConversionResponse;
export type TakeoffItemBatchPatchRequest = SharedTakeoffItemBatchPatchRequest;
export type TakeoffItemBatchPatchResponse = SharedTakeoffItemBatchPatchResponse;
export type TakeoffMappingRule = SharedTakeoffMappingRule;
export type TakeoffMappingOverride = SharedTakeoffMappingOverride;
export type CreateTakeoffMappingRuleInput = SharedCreateTakeoffMappingRuleInput;
export type UpdateTakeoffMappingRuleInput = SharedUpdateTakeoffMappingRuleInput;
export type TakeoffMappingRulesListResponse = SharedTakeoffMappingRulesListResponse;
export type TakeoffMappingRuleMutationResponse =
  SharedTakeoffMappingRuleMutationResponse;
export type TakeoffMappingRuleDeleteResponse =
  SharedTakeoffMappingRuleDeleteResponse;

export type CreatePlanSetInput = SharedCreatePlanSetInput;
export type RegisterPlanFileInput = SharedRegisterPlanFileInput;
export type PlanSetListItem = SharedPlanSetListItem;
export type PlanSetsListResponse = SharedPlanSetsListResponse;
export type PlanFilesListResponse = SharedPlanFilesListResponse;
export type PlanSetMutationResponse = SharedPlanSetMutationResponse;
export type PlanSetDeleteResponse = SharedPlanSetDeleteResponse;
export type PlanFileCreateResponse = SharedPlanFileCreateResponse;
export type PlanFileDeleteResponse = SharedPlanFileDeleteResponse;
export type TakeoffDpgfComparisonResponse = SharedTakeoffDpgfComparisonResponse;
export type TakeoffLineEvidencePanelResponse = SharedTakeoffLineEvidencePanelResponse;
export type SaveTakeoffDpgfManualLinkInput = SharedSaveTakeoffDpgfManualLinkInput;
export type SaveTakeoffDpgfManualLinkResponse = SharedSaveTakeoffDpgfManualLinkResponse;
export type SaveTakeoffReviewDecisionInput =
  SharedSaveTakeoffReviewDecisionInput;
export type SaveTakeoffReviewDecisionResponse =
  SharedSaveTakeoffReviewDecisionResponse;
export type GetTakeoffPriceSuggestionQuery = SharedGetTakeoffPriceSuggestionQuery;
export type RequestTakeoffPriceSuggestionInput =
  SharedRequestTakeoffPriceSuggestionInput;
export type ReviewTakeoffPriceSuggestionInput =
  SharedReviewTakeoffPriceSuggestionInput;
export type TakeoffPriceSuggestionResponse =
  SharedTakeoffPriceSuggestionResponse;
export type ReviewTakeoffPriceSuggestionResponse =
  SharedReviewTakeoffPriceSuggestionResponse;
export type TakeoffActivityCenterResponse =
  SharedTakeoffActivityCenterResponse;
export type TakeoffRiskRadarQuery = SharedTakeoffRiskRadarQuery;
export type TakeoffRiskRadarResponse = SharedTakeoffRiskRadarResponse;
export type UpdateTakeoffRiskAlertStatusInput =
  SharedUpdateTakeoffRiskAlertStatusInput;
export type UpdateTakeoffRiskAlertStatusResponse =
  SharedUpdateTakeoffRiskAlertStatusResponse;

type TakeoffApiErrorMetadata = {
  retryable?: boolean;
  jobId?: string;
  level?: TakeoffLevel | string;
};

function toErrorMessage(payload: unknown, fallbackMessage: string): string {
  if (isRecord(payload)) {
    if (isRecord(payload.error)) {
      const nested = toNonEmptyString(payload.error.message);
      if (nested) return nested;
    }

    const rootMessage = toNonEmptyString(payload.message);
    if (rootMessage) return rootMessage;
  }

  return fallbackMessage;
}

function extractErrorCode(payload: unknown): string | null {
  if (!isRecord(payload)) return null;

  if (isRecord(payload.error)) {
    return toNonEmptyString(payload.error.code);
  }

  return toNonEmptyString(payload.code);
}

function extractErrorDetails(payload: unknown): unknown {
  if (!isRecord(payload)) return null;

  if (isRecord(payload.error)) {
    if (Object.prototype.hasOwnProperty.call(payload.error, "details")) {
      return payload.error.details;
    }
  }

  if (Object.prototype.hasOwnProperty.call(payload, "details")) {
    return payload.details;
  }

  return null;
}

function extractErrorRetryable(payload: unknown): boolean {
  if (!isRecord(payload)) return false;

  if (isRecord(payload.error) && typeof payload.error.retryable === "boolean") {
    return payload.error.retryable;
  }

  const details = extractErrorDetails(payload);
  if (isRecord(details) && typeof details.retryable === "boolean") {
    return details.retryable;
  }

  return false;
}

function extractErrorJobId(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;

  if (isRecord(payload.error)) {
    const nested = toNonEmptyString(payload.error.jobId);
    if (nested) return nested;
  }

  const details = extractErrorDetails(payload);
  if (isRecord(details)) {
    const detailsJobId = toNonEmptyString(details.jobId);
    if (detailsJobId) return detailsJobId;

    const detailsSnakeJobId = toNonEmptyString(details.job_id);
    if (detailsSnakeJobId) return detailsSnakeJobId;
  }

  return undefined;
}

function extractErrorLevel(payload: unknown): TakeoffLevel | string | undefined {
  if (!isRecord(payload)) return undefined;

  if (isRecord(payload.error)) {
    const nested = toNonEmptyString(payload.error.level);
    if (nested) return nested;
  }

  const details = extractErrorDetails(payload);
  if (isRecord(details)) {
    const detailsLevel = toNonEmptyString(details.level);
    if (detailsLevel) return detailsLevel;
  }

  return undefined;
}

function buildErrorMetadata(payload: unknown): TakeoffApiErrorMetadata {
  return {
    retryable: extractErrorRetryable(payload),
    jobId: extractErrorJobId(payload),
    level: extractErrorLevel(payload),
  };
}

function unwrapSuccessfulEnvelopePayload(
  payload: unknown,
  fallbackMessage: string
): unknown {
  if (!isRecord(payload)) return payload;

  if (
    Object.prototype.hasOwnProperty.call(payload, "ok") &&
    payload.ok === false
  ) {
    throw new TakeoffApiError(
      toErrorMessage(payload, fallbackMessage),
      200,
      extractErrorDetails(payload),
      extractErrorCode(payload),
      buildErrorMetadata(payload)
    );
  }

  if (Object.prototype.hasOwnProperty.call(payload, "data")) {
    return payload.data;
  }

  return payload;
}

function unwrapValidatedTakeoffEnvelope(payload: unknown): unknown {
  if (!isRecord(payload) || payload.ok !== true
    || !Object.prototype.hasOwnProperty.call(payload, "data")
    || Object.prototype.hasOwnProperty.call(payload, "error")) {
    throw new TakeoffApiError(
      "La réponse du serveur est invalide. Relisez les données avant toute nouvelle action.",
      502, null, "TAKEOFF_INVALID_RESPONSE", { retryable: false }
    );
  }
  return payload.data;
}

function normalizeProgress(value: number) {
  if (!Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  if (value >= 100) return 100;
  return Math.round(value);
}

async function readJsonPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function requestTakeoffJson<T>(
  path: string,
  init: RequestInit,
  fallbackMessage: string,
  strictEnvelope = false
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const timeoutMs =
    method === "GET"
      ? TAKEOFF_READ_REQUEST_TIMEOUT_MS
      : TAKEOFF_WRITE_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const callerSignal = init.signal;
  let timedOut = false;

  const abortFromCaller = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal?.aborted) {
    abortFromCaller();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }

  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...init,
      signal: controller.signal,
    });
    payload = await readJsonPayload(response);
  } catch (error) {
    if (timedOut) {
      throw new TakeoffApiError(
        "Le chargement prend trop de temps. Vérifiez votre connexion puis réessayez.",
        408,
        { path, timeout_ms: timeoutMs },
        "TAKEOFF_REQUEST_TIMEOUT",
        { retryable: true }
      );
    }

    throw error;
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }

  if (!response.ok) {
    throw new TakeoffApiError(
      toErrorMessage(payload, fallbackMessage),
      response.status,
      extractErrorDetails(payload),
      extractErrorCode(payload),
      buildErrorMetadata(payload)
    );
  }

  return (strictEnvelope ? unwrapValidatedTakeoffEnvelope(payload)
    : unwrapSuccessfulEnvelopePayload(payload, fallbackMessage)) as T;
}

export async function fetchTakeoffMappingRules(): Promise<TakeoffMappingRule[]> {
  const response = await requestTakeoffJson<TakeoffMappingRulesListResponse>(
    "/api/takeoff/mapping-rules",
    {
      method: "GET",
    },
    "Impossible de récupérer les règles de mapping takeoff."
  );

  return response.mapping_rules;
}

export async function createTakeoffMappingRule(
  input: CreateTakeoffMappingRuleInput
): Promise<TakeoffMappingRule> {
  const response = await requestTakeoffJson<TakeoffMappingRuleMutationResponse>(
    "/api/takeoff/mapping-rules",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
    "Impossible de créer la règle de mapping takeoff."
  );

  return response.mapping_rule;
}

export async function updateTakeoffMappingRule(
  ruleId: string,
  input: UpdateTakeoffMappingRuleInput
): Promise<TakeoffMappingRule> {
  const response = await requestTakeoffJson<TakeoffMappingRuleMutationResponse>(
    `/api/takeoff/mapping-rules/${encodeURIComponent(ruleId)}`,
    {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    },
    "Impossible de mettre à jour la règle de mapping takeoff."
  );

  return response.mapping_rule;
}

export async function deleteTakeoffMappingRule(
  ruleId: string
): Promise<TakeoffMappingRuleDeleteResponse> {
  return requestTakeoffJson<TakeoffMappingRuleDeleteResponse>(
    `/api/takeoff/mapping-rules/${encodeURIComponent(ruleId)}`,
    {
      method: "DELETE",
    },
    "Impossible de supprimer la règle de mapping takeoff."
  );
}

export async function fetchTakeoffJob(
  jobId: string,
  options?: { signal?: AbortSignal; itemsLimit?: number; itemsOffset?: number }
): Promise<TakeoffJobDetailResponse> {
  const searchParams = new URLSearchParams();
  if (typeof options?.itemsLimit === "number") {
    searchParams.set("items_limit", String(options.itemsLimit));
  }
  if (typeof options?.itemsOffset === "number") {
    searchParams.set("items_offset", String(options.itemsOffset));
  }
  const query = searchParams.toString();

  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}${query ? `?${query}` : ""}`,
    { method: "GET", signal: options?.signal },
    "Impossible de récupérer les détails du job takeoff.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffJobDetailResponse(response, { jobId, itemsLimit: options?.itemsLimit, itemsOffset: options?.itemsOffset }));
}

/** Lines read per page when every line of a job is needed (the route's largest page). */
const TAKEOFF_JOB_ALL_ITEMS_PAGE_SIZE = 200;

/**
 * A job with every one of its lines, page by page: the apply guard reads them all, as the server does (TI-664). Throws
 * when the pages stop before the job's total, rather than guard part of the lines.
 */
export async function fetchTakeoffJobWithAllItems(
  jobId: string,
  options: { signal?: AbortSignal } = {},
  fetchPage: typeof fetchTakeoffJob = fetchTakeoffJob
): Promise<TakeoffJobDetailResponse> {
  const page = (offset: number) => fetchPage(jobId, { signal: options.signal, itemsLimit: TAKEOFF_JOB_ALL_ITEMS_PAGE_SIZE, itemsOffset: offset });
  return collectJobItems(await page(0), page);
}

export async function fetchTakeoffReview(jobId: string, options: { signal?: AbortSignal } = {}): Promise<TakeoffJobReview> {
  const read = async (offset: number): Promise<TakeoffJobReviewPage> => {
    const limit = TAKEOFF_JOB_ALL_ITEMS_PAGE_SIZE;
    const payload = await requestTakeoffJson<unknown>(
      `/api/takeoff/jobs/${encodeURIComponent(jobId)}?items_limit=${limit}&items_offset=${offset}`,
      { method: "GET", signal: options.signal, headers: { Accept: JOB_REVIEW_MEDIA_TYPE } },
      "Impossible de charger la revue du métré.", true
    );
    return validateTakeoffResponse(jobId, () => {
      const expected = { jobId, itemsLimit: limit, itemsOffset: offset };
      if (isRecord(payload) && "projection" in payload) return parseTakeoffJobReviewPage(payload, expected);
      // A server from before negotiation sends a full result even for a continuation.
      const { job, result, items } = parseTakeoffJobDetailResponse(payload, expected);
      return offset === 0
        ? { projection: "review", job, result: result && jobReviewResultSchema.parse(result), pages: [items] }
        : { projection: "review-items", job_id: job.id, pages: [items] };
    });
  };
  const flatten = ({ pages }: TakeoffJobReviewPage) => ({
    data: pages.flatMap(page => page.data), pagination: pages[0].pagination,
  });
  const first = await read(0);
  if (first.projection !== "review") throw new Error("Première page du métré manquante.");
  return collectJobItems({ job: first.job, result: first.result, items: flatten(first) },
    async offset => ({ items: flatten(await read(offset)) }));
}

async function collectJobItems<T extends Pick<TakeoffJobDetailResponse, "items">>(
  first: T, page: (offset: number) => Promise<Pick<TakeoffJobDetailResponse, "items">>
): Promise<T> {
  const items = [...first.items.data];
  const total = first.items.pagination.total;
  const seen = new Set(items.map(item => item.id.toLowerCase()));
  // Page zero also carries the warnings. Never combine them with rows from a retry of that page.
  while (items.length > 0 && items.length < total) {
    const next = await page(items.length);
    if (!next.items.data.length || next.items.pagination.total !== total || next.items.pagination.offset !== items.length) break;
    for (const item of next.items.data) {
      seen.add(item.id.toLowerCase());
      items.push(item);
    }
    if (seen.size !== items.length) break;
  }
  if (items.length !== total || seen.size !== total) {
    throw new Error("Lignes du job incomplètes ou modifiées. Rechargez la page avant d’appliquer.");
  }
  return { ...first, items: { ...first.items, data: items } };
}

export async function fetchTakeoffJobCompare(
  jobId: string,
  input: {
    withJobId: string;
    threshold?: number;
    signal?: AbortSignal;
  }
): Promise<TakeoffJobCompareResponse> {
  const searchParams = new URLSearchParams();
  searchParams.set("with", input.withJobId);

  if (typeof input.threshold === "number" && Number.isFinite(input.threshold)) {
    searchParams.set("threshold", String(input.threshold));
  }

  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/compare?${searchParams.toString()}`,
    { method: "GET", signal: input.signal },
    "Impossible de comparer les jobs takeoff.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffJobCompareResponse(response, { jobId, withJobId: input.withJobId, threshold: input.threshold }));
}

export async function listTakeoffJobs(
  query: TakeoffJobListQuery = {},
  options?: { signal?: AbortSignal }
): Promise<TakeoffJobListResponse> {
  const searchParams = new URLSearchParams();
  const estimateVersionId = query.estimate_version_id?.trim();
  const projectId = query.project_id?.trim();
  const status = query.status?.trim();
  const level = query.level?.trim();
  const period = query.period?.trim();

  if (projectId) searchParams.set("project_id", projectId);
  if (estimateVersionId) searchParams.set("estimate_version_id", estimateVersionId);
  if (status) searchParams.set("status", status);
  if (level) searchParams.set("level", level);
  if (period) searchParams.set("period", period);
  if (typeof query.limit === "number") searchParams.set("limit", String(query.limit));
  if (typeof query.offset === "number") searchParams.set("offset", String(query.offset));

  const requestPath = searchParams.size
    ? `/api/takeoff/jobs?${searchParams.toString()}`
    : "/api/takeoff/jobs";

  const response = await requestTakeoffJson<unknown>(
    requestPath,
    { method: "GET", signal: options?.signal },
    "Impossible de lister les jobs takeoff.",
    true
  );
  return validateTakeoffResponse(undefined, () => parseTakeoffJobListResponse(response, { versionId: estimateVersionId, projectId: query.project_id, status: query.status, level: query.level, limit: query.limit, offset: query.offset }));
}

export async function resubmitTakeoffJob(
  jobId: string
): Promise<TakeoffJobActionResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/resubmit`,
    { method: "POST" },
    "Impossible de resoumettre le job takeoff.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffJobActionResponse(response, { jobId, command: "resubmit" }));
}

export async function cancelTakeoffJob(
  jobId: string
): Promise<TakeoffJobActionResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST" },
    "Impossible d'annuler le job takeoff.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffJobActionResponse(response, { jobId, command: "cancel" }));
}

export async function applyTakeoffJob(
  jobId: string,
  payload: TakeoffApplyRequest,
  versionId: string
): Promise<TakeoffApplyResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/apply`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: getEstimateDraftLockSessionId(versionId),
      },
      body: JSON.stringify(payload),
    },
    "Impossible d'envoyer le métré au tableau de chiffrage.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffApplyResponse(response, { jobId, versionId, targetSectionId: payload.target_section_id }));
}

/** Lot 2 M2: the destination and impact of sending a takeoff of an affaire; writes nothing. */
export async function previewTakeoffSend(jobId: string, payload: TakeoffSendPreviewRequest,
  options?: { signal?: AbortSignal }): Promise<TakeoffSendPreviewResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/send-to-estimate/preview`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: options?.signal },
    "Impossible de calculer l’aperçu de l’envoi.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(takeoffSendPreviewResponseSchema, response));
}

/** Lot 2 M2: sends what the preview showed; the same request_id replayed returns the receipt. */
export async function sendTakeoffJobToEstimate(jobId: string, payload: TakeoffSendRequest): Promise<TakeoffSendResponse> {
  const lockVersionId = payload.destination.kind === "existing_draft" ? payload.destination.version_id : null;
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/send-to-estimate`,
    { method: "POST", headers: { "Content-Type": "application/json",
      ...(lockVersionId ? { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: getEstimateDraftLockSessionId(lockVersionId) } : {}) },
      body: JSON.stringify(payload) },
    "Impossible d'envoyer le métré au tableau de chiffrage.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(takeoffSendResponseSchema, response));
}

/** Lot 4, PR 5c: the read-only preview of the send of one plan's retained items to an engine 3 draft; writes nothing. */
export async function previewTakeoffItemSend(jobId: string, payload: ItemSendPreviewRequest,
  options?: { signal?: AbortSignal }): Promise<ItemSendPreviewResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/item-send/preview`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: options?.signal },
    "Impossible de calculer l’aperçu de l’envoi des postes.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(itemSendPreviewResponseSchema, response));
}

/** Lot 4, PR 5c: confirms the plan the preview showed (its digest); the same intention key replayed returns its receipt. */
export async function confirmTakeoffItemSend(jobId: string, payload: ItemSendConfirmRequest): Promise<ItemSendConfirmResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/item-send/confirm`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) },
    "Impossible d’envoyer les postes de ce plan au devis.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(itemSendConfirmResponseSchema, response));
}

export async function previewTakeoffConversion(
  jobId: string,
  payload: TakeoffPreviewConversionRequest
): Promise<TakeoffPreviewConversionResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/preview-conversion`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
    "Impossible de calculer l’aperçu d’impact.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffPreviewConversionResponse(response, { jobId, strategy: payload.strategy, targetSectionId: payload.target_section_id }));
}

export async function patchTakeoffItems(
  jobId: string,
  request: TakeoffItemBatchPatchRequest
): Promise<TakeoffItemBatchPatchResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/items`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    },
    "Impossible de mettre à jour les items takeoff.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffItemBatchPatchResponse(response, request.items.map((item) => item.item_id)));
}

export async function fetchPlanSetsForProject(
  projectId: string,
  options?: { defaultImportOnly?: boolean }
): Promise<PlanSetListItem[]> {
  const response = await requestTakeoffJson<PlanSetsListResponse>(
    `/api/takeoff/plan-sets?project_id=${encodeURIComponent(projectId)}${options?.defaultImportOnly ? "&import_default_only=true" : ""}`,
    { method: "GET" },
    "Impossible de récupérer les jeux de plans."
  );
  return response.plan_sets;
}

export async function createPlanSet(
  input: CreatePlanSetInput
): Promise<PlanSetListItem> {
  const response = await requestTakeoffJson<PlanSetMutationResponse>(
    "/api/takeoff/plan-sets",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible de créer le jeu de plans."
  );
  return { ...response.plan_set, file_count: response.plan_set.file_count ?? 0, total_size_bytes: response.plan_set.total_size_bytes ?? 0 };
}

export async function deletePlanSet(
  setId: string
): Promise<PlanSetDeleteResponse> {
  return requestTakeoffJson<PlanSetDeleteResponse>(
    `/api/takeoff/plan-sets/${encodeURIComponent(setId)}`,
    { method: "DELETE" },
    "Impossible de supprimer le jeu de plans."
  );
}

export async function fetchPlanFiles(
  setId: string
): Promise<SharedPlanFilesListResponse["plan_files"]> {
  const response = await requestTakeoffJson<PlanFilesListResponse>(
    `/api/takeoff/plan-sets/${encodeURIComponent(setId)}/files`,
    { method: "GET" },
    "Impossible de récupérer les fichiers de plan."
  );
  return response.plan_files;
}

export async function registerPlanFile(
  setId: string,
  input: RegisterPlanFileInput
): Promise<PlanFileCreateResponse> {
  return requestTakeoffJson<PlanFileCreateResponse>(
    `/api/takeoff/plan-sets/${encodeURIComponent(setId)}/files`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible d'enregistrer le fichier de plan."
  );
}

export async function reconcilePlanSetDossier(setId: string): Promise<void> {
  await requestTakeoffJson<{ synchronized: true }>(
    `/api/takeoff/plan-sets/${encodeURIComponent(setId)}/files/reconcile`,
    { method: "POST" },
    "Impossible d'actualiser les pièces manquantes de l'affaire."
  );
}

export async function reconcileProjectPlanDossier(projectId: string): Promise<boolean> {
  const response = await requestTakeoffJson<{ changed: boolean }>(
    `/api/affaires/${encodeURIComponent(projectId)}/intake/reconcile-plans`,
    { method: "POST" },
    "Impossible d'actualiser les pièces manquantes de l'affaire."
  );
  return response.changed;
}

export async function deletePlanFile(
  setId: string,
  fileId: string
): Promise<PlanFileDeleteResponse> {
  return requestTakeoffJson<PlanFileDeleteResponse>(
    `/api/takeoff/plan-sets/${encodeURIComponent(setId)}/files/${encodeURIComponent(fileId)}`,
    { method: "DELETE" },
    "Impossible de supprimer le fichier de plan."
  );
}

function validateTakeoffResponse<T>(jobId: string | undefined, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new TakeoffApiError(
      error instanceof Error ? error.message : "Réponse de lecture du métré invalide.",
      502, null, "TAKEOFF_INVALID_RESPONSE", { jobId, retryable: false }
    );
  }
}

type DpgfPageQuery = {
  version_id: string;
  cursor?: string;
  page_size?: number;
  view?: "all" | "exceptions_only";
  mode?: "lecture";
};

async function readDpgfPage<T>(
  jobId: string,
  query: DpgfPageQuery,
  options: { signal?: AbortSignal } | undefined,
  parse: (payload: unknown) => T,
  accept?: string
): Promise<T> {
  const params = new URLSearchParams({ version_id: query.version_id });
  if (query.cursor) params.set("cursor", query.cursor);
  if (typeof query.page_size === "number") params.set("page_size", String(query.page_size));
  if (query.view) params.set("view", query.view);
  if (query.mode) params.set("mode", query.mode);
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/dpgf-compare?${params}`,
    { method: "GET", signal: options?.signal, ...(accept ? { headers: { Accept: accept } } : {}) },
    "Impossible de charger la comparaison DPGF.",
    true
  );
  return validateTakeoffResponse(jobId, () => parse(response));
}

/** The review tabs only need counters until the detailed DPGF is opened.
 * Keep the same first-row proof synchronization and authorization checks. */
export async function fetchTakeoffDpgfSummary(
  jobId: string,
  query: { version_id: string; view: "all" | "exceptions_only" },
  options?: { signal?: AbortSignal }
) {
  return readDpgfPage(jobId, { ...query, page_size: 1 }, options, payload =>
    parseTakeoffDpgfSummaryResponse(payload, { jobId, versionId: query.version_id, view: query.view }),
    DPGF_SUMMARY_MEDIA_TYPE
  );
}

export async function fetchTakeoffDpgfComparison(
  jobId: string,
  query: DpgfPageQuery,
  options?: { signal?: AbortSignal }
): Promise<TakeoffDpgfComparisonResponse> {
  return readDpgfPage(jobId, query, options, payload => parseTakeoffDpgfComparisonResponse(payload, {
    jobId, versionId: query.version_id, view: query.view, cursor: query.cursor,
  }));
}

export async function fetchTakeoffLineEvidencePanel(
  jobId: string,
  lineId: string,
  query: {
    version_id: string;
  },
  options?: { signal?: AbortSignal }
): Promise<TakeoffLineEvidencePanelResponse> {
  const searchParams = new URLSearchParams();
  searchParams.set("version_id", query.version_id);

  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/lines/${encodeURIComponent(
      lineId
    )}/evidence?${searchParams.toString()}`,
    { method: "GET", signal: options?.signal },
    "Impossible de charger le panneau preuves.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffLineEvidencePanelResponse(response, {
    jobId, versionId: query.version_id, lineId,
  }));
}

function validatePriceSuggestionResponse<T>(jobId: string, parse: () => T): T {
  try {
    return parse();
  } catch (error) {
    throw new TakeoffApiError(
      error instanceof Error ? error.message : "Réponse de suggestion de prix invalide.",
      502, null, "TAKEOFF_INVALID_RESPONSE", { jobId, retryable: false }
    );
  }
}

export async function fetchTakeoffPriceSuggestion(
  jobId: string,
  query: GetTakeoffPriceSuggestionQuery,
  options?: { signal?: AbortSignal }
): Promise<TakeoffPriceSuggestionResponse> {
  const searchParams = new URLSearchParams();
  searchParams.set("version_id", query.version_id);
  searchParams.set("estimate_item_id", query.estimate_item_id);

  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/price-suggestions?${searchParams.toString()}`,
    { method: "GET", signal: options?.signal },
    "Impossible de charger la suggestion de prix.",
    true
  );
  return validatePriceSuggestionResponse(jobId, () => parseTakeoffPriceSuggestionResponse(response, {
    jobId, versionId: query.version_id, lineId: query.estimate_item_id,
  }));
}

export async function requestTakeoffPriceSuggestion(
  jobId: string,
  input: RequestTakeoffPriceSuggestionInput
): Promise<TakeoffPriceSuggestionResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/price-suggestions`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible de recalculer la suggestion de prix.",
    true
  );
  return validatePriceSuggestionResponse(jobId, () => parseTakeoffPriceSuggestionResponse(response, {
    jobId, versionId: input.version_id, lineId: input.estimate_item_id,
  }));
}

export async function fetchAllTakeoffDpgfComparison(
  jobId: string,
  query: DpgfPageQuery,
  options?: { signal?: AbortSignal }
): Promise<TakeoffDpgfComparisonResponse> {
  return collectDpgfPages(jobId, query.cursor, cursor =>
    !query.mode && query.page_size === TAKEOFF_DPGF_COMPARE_MAX_PAGE_SIZE
      ? readDpgfPage(jobId, { ...query, cursor }, options, payload => parseTakeoffDpgfReviewResponse(payload, {
          jobId, versionId: query.version_id, view: query.view, cursor,
        }), DPGF_REVIEW_MEDIA_TYPE)
      : fetchTakeoffDpgfComparison(jobId, { ...query, cursor }, options)
  );
}

export async function fetchAllTakeoffDpgfQuantities(
  jobId: string, versionId: string, options?: { signal?: AbortSignal }
) {
  return collectDpgfPages(jobId, undefined, cursor => readDpgfPage(jobId, {
    version_id: versionId, cursor, mode: "lecture",
  }, options, payload => parseTakeoffDpgfQuantitiesResponse(payload, { jobId, versionId, cursor }),
  DPGF_QUANTITIES_MEDIA_TYPE));
}

async function collectDpgfPages<Page extends {
  rows: { line_id: string }[];
  pagination: TakeoffDpgfComparisonResponse["pagination"];
}>(
  jobId: string,
  initialCursor: string | undefined,
  readPage: (cursor?: string) => Promise<Page>
): Promise<Page> {
  const rows: Page["rows"][number][] = [];
  const seenCursors = new Set<string>();
  const seenLineIds = new Set<string>();
  let total: number | undefined;
  let cursor = initialCursor;

  while (true) {
    const response = await readPage(cursor);
    validateTakeoffResponse(jobId, () => {
      if (total !== undefined && response.pagination.total !== total) {
        throw new Error("Pagination DPGF incohérente : le nombre de lignes a changé.");
      }
      total = response.pagination.total;
      for (const row of response.rows) {
        const lineId = row.line_id.toLowerCase();
        if (seenLineIds.has(lineId)) {
          throw new Error("Pagination DPGF incohérente : ligne dupliquée.");
        }
        seenLineIds.add(lineId);
      }
      rows.push(...response.rows);
      if (rows.length > total || (!initialCursor && response.pagination.next_cursor === null && rows.length !== total)) {
        throw new Error("Pagination DPGF incohérente : nombre de lignes incomplet.");
      }
    });

    const nextCursor = response.pagination.next_cursor;
    if (!nextCursor) {
      return {
        ...response,
        rows,
        pagination: {
          ...response.pagination,
          next_cursor: null,
        },
      };
    }

    if (seenCursors.has(nextCursor)) {
      return validateTakeoffResponse(jobId, () => {
        throw new Error("Pagination DPGF incohérente : curseur dupliqué.");
      });
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
}

export async function saveTakeoffDpgfManualLink(
  jobId: string,
  input: SaveTakeoffDpgfManualLinkInput
): Promise<SaveTakeoffDpgfManualLinkResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/dpgf-link`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible de sauvegarder le lien manuel DPGF.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseSaveTakeoffDpgfManualLinkResponse(response, { jobId, versionId: input.version_id, lineId: input.estimate_item_id, itemIds: input.takeoff_item_ids }));
}

export async function saveTakeoffReviewDecision(
  jobId: string,
  input: SaveTakeoffReviewDecisionInput
): Promise<SaveTakeoffReviewDecisionResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/review-decision`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible d'enregistrer la décision de revue.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseSaveTakeoffReviewDecisionResponse(response, { jobId, versionId: input.version_id, lineId: input.estimate_item_id, decision: input.decision, reason: input.reason }));
}

export async function reviewTakeoffPriceSuggestion(
  jobId: string,
  suggestionId: string,
  input: ReviewTakeoffPriceSuggestionInput,
  expectedLineId: string
): Promise<ReviewTakeoffPriceSuggestionResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/price-suggestions/${encodeURIComponent(
      suggestionId
    )}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible d'enregistrer la revue de suggestion de prix.",
    true
  );
  return validatePriceSuggestionResponse(jobId, () => parseTakeoffPriceSuggestionReviewResponse(response, {
    jobId, versionId: input.version_id, suggestionId, lineId: expectedLineId, action: input.action,
  }));
}

export async function fetchTakeoffRiskRadar(
  jobId: string,
  query: TakeoffRiskRadarQuery,
  options?: { signal?: AbortSignal }
): Promise<TakeoffRiskRadarResponse> {
  const searchParams = new URLSearchParams();
  searchParams.set("version_id", query.version_id);
  if (query.severity) searchParams.set("severity", query.severity);
  if (query.status) searchParams.set("status", query.status);
  if (query.scope) searchParams.set("scope", query.scope);
  if (query.lot_id) searchParams.set("lot_id", query.lot_id);

  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/risk-radar?${searchParams.toString()}`,
    { method: "GET", signal: options?.signal },
    "Impossible de charger le radar de risque.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffRiskRadarResponse(response, { jobId, versionId: query.version_id, severity: query.severity, status: query.status, scope: query.scope, lotId: query.lot_id }));
}

export async function updateTakeoffRiskAlertStatus(
  jobId: string,
  alertId: string,
  input: UpdateTakeoffRiskAlertStatusInput
): Promise<UpdateTakeoffRiskAlertStatusResponse> {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/risk-alerts/${encodeURIComponent(alertId)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    },
    "Impossible de mettre à jour le statut du risque.",
    true
  );
  return validateTakeoffResponse(jobId, () => parseUpdateTakeoffRiskAlertStatusResponse(response, { jobId, alertId, status: input.status, reviewNote: input.review_note }));
}

export function uploadFileToSignedUrl(
  file: File,
  url: string,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const rejectOnce = (error: TakeoffApiError) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const resolveOnce = () => {
      if (settled) return;
      settled = true;
      resolve();
    };

    const cleanupAbortListener = (() => {
      if (!signal) return () => undefined;

      const handleAbort = () => xhr.abort();

      if (signal.aborted) {
        rejectOnce(new TakeoffApiError("Envoi annulé.", 0, null, "ABORTED"));
        return () => undefined;
      }

      signal.addEventListener("abort", handleAbort, { once: true });
      return () => signal.removeEventListener("abort", handleAbort);
    })();

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || !onProgress) return;
      const progress = normalizeProgress((event.loaded / event.total) * 100);
      onProgress(progress);
    };

    xhr.onerror = () => {
      cleanupAbortListener();
      rejectOnce(
        new TakeoffApiError(
          "Erreur réseau pendant l'envoi du fichier.",
          xhr.status || 0,
          null,
          "NETWORK_ERROR"
        )
      );
    };

    xhr.onabort = () => {
      cleanupAbortListener();
      rejectOnce(new TakeoffApiError("Envoi annulé.", 0, null, "ABORTED"));
    };

    xhr.onload = () => {
      cleanupAbortListener();
      if (xhr.status >= 200 && xhr.status < 300) {
        resolveOnce();
      } else {
        rejectOnce(
          new TakeoffApiError(
            "Échec de l'upload vers le stockage.",
            xhr.status,
            null,
            "STORAGE_UPLOAD_FAILED"
          )
        );
      }
    };

    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", file.type || "application/pdf");

    try {
      xhr.send(file);
    } catch (error) {
      cleanupAbortListener();
      rejectOnce(
        new TakeoffApiError(
          "Impossible de démarrer l'upload du fichier.",
          0,
          error,
          "UPLOAD_INIT_FAILED"
        )
      );
    }
  });
}

/* ─── Activity Center API (V3-007) ─── */

export async function fetchTakeoffActivityCenter(
  projectId: string,
  filters: {
    versionId?: string | null;
    lot?: string | null;
    planSetId?: string | null;
    status?: string | null;
    level?: string | null;
    period?: string | null;
    jobId?: string | null;
    limit?: number;
    offset?: number;
    completionsOffset?: number;
    view?: "tracking";
  }
): Promise<TakeoffActivityCenterResponse> {
  const params = new URLSearchParams();
  params.set("project_id", projectId);
  if (filters.versionId) params.set("versionId", filters.versionId);
  if (filters.lot) params.set("lot", filters.lot);
  if (filters.planSetId) params.set("planSetId", filters.planSetId);
  if (filters.status) params.set("status", filters.status);
  if (filters.level) params.set("level", filters.level);
  if (filters.period) params.set("period", filters.period);
  if (filters.jobId) params.set("jobId", filters.jobId);
  if (filters.limit != null) params.set("limit", String(filters.limit));
  if (filters.offset != null) params.set("offset", String(filters.offset));
  if (filters.completionsOffset) params.set("completionsOffset", String(filters.completionsOffset));
  if (filters.view) params.set("view", filters.view);
  return requestTakeoffJson<TakeoffActivityCenterResponse>(
    `/api/takeoff/activity-center?${params.toString()}`,
    { method: "GET" },
    "Impossible de charger le centre d'activité métrés."
  );
}

export async function requestItemRedistribution(jobId: string, payload: RedistributionRequest, signal?: AbortSignal) {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/item-send/redistribution`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal },
    "Impossible de vérifier la redistribution.", true
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(redistributionResponseSchema, response));
}

export async function requestContributionRevision(jobId: string, payload: RevisionRequest, signal?: AbortSignal) {
  const response = await requestTakeoffJson<unknown>(`/api/takeoff/jobs/${encodeURIComponent(jobId)}/item-send/revision`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal },
    "Impossible de vérifier la correction de cet envoi.", true);
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(revisionResponseSchema, response));
}

export async function saveTakeoffPageBasis(jobId: string, pageId: string, expectedRevision: string | null, declaration: PageSurfaceBasis["declaration"]) {
  const response = await requestTakeoffJson<unknown>(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-pages/${encodeURIComponent(pageId)}/surface-basis`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ expected_revision: expectedRevision, declaration }) },
    "Impossible d’enregistrer la base des surfaces.", true,
  );
  return validateTakeoffResponse(jobId, () => parseTakeoffResponse(pageSurfaceBasisResultSchema, response));
}
