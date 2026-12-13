import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(),
}));

vi.mock("@/lib/takeoff/feature-flags", () => ({
  assertTakeoffEnabled: vi.fn(),
  getTakeoffLowConfidenceThresholdForTenant: vi.fn(),
}));

vi.mock("@/lib/takeoff/version-links", () => ({
  listAccessibleTakeoffJobsForVersion: vi.fn(),
}));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { fetchDpgfReviewPages } from "@/lib/takeoff/dpgf-comparison-server";
import { buildTakeoffDpgfReviewReference } from "@/lib/takeoff/dpgf-compare";
import { TakeoffErrorCode } from "@/lib/takeoff/errors";
import { takeoffDpgfComparisonResponseSchema } from "@/lib/takeoff/dpgf-comparison-contracts";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import {
  fetchDpgfTakeoffComparison,
  fetchTakeoffRiskRadar,
  fetchTakeoffLineEvidencePanel,
  fetchTakeoffDpgfSummaryForHub,
  parseTakeoffDpgfComparisonQuery,
  saveTakeoffReviewDecision,
} from "@/lib/takeoff/server";
import { listAccessibleTakeoffJobsForVersion } from "@/lib/takeoff/version-links";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const SOURCE_VERSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JOB_ID = "44444444-4444-4444-8444-444444444444";
const ESTIMATE_ITEM_ID = "55555555-5555-4555-8555-555555555555";
const TAKEOFF_ITEM_ID = "66666666-6666-4666-8666-666666666666";
const TAKEOFF_ITEM_ID_2 = "77777777-7777-4777-8777-777777777777";

type StoredJob = {
  id: string;
  tenant_id: string;
  estimate_version_id: string;
  status: string;
  level: string;
  source_file_name: string | null;
  source_file_type: string | null;
  source_file_size_bytes: number | null;
  source_file_path: string | null;
  prompt_version: string | null;
  schema_version: string | null;
  model: string | null;
  thinking_level: string | null;
  media_resolution: string | null;
  retry_count: number;
  next_retry_at: string | null;
  last_error_at: string | null;
  token_count: number | null;
  cost_cents: number | null;
  duration_ms: number | null;
  started_at: string | null;
  completed_at: string | null;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  created_by: string | null;
};

type StoredTakeoffItem = {
  id: string;
  tenant_id: string;
  job_id: string;
  designation: string;
  quantity: number;
  unit: string;
  confidence: number | null;
  evidence: string | null;
  source_file_name: string | null;
  source_page: number | null;
  metadata: Record<string, unknown>;
  is_excluded: boolean;
  exclusion_reason: string | null;
  is_verified: boolean;
  verified_at: string | null;
  verified_by: string | null;
  created_at: string;
  updated_at: string;
};

type StoredEstimateItem = {
  id: string;
  tenant_id: string;
  version_id: string;
  position: number;
  title: string;
  description: string | null;
  quantity: number | null;
  source_metadata?: { dpgf_source_quantity: number | null; dpgf_source_unit?: string | null; mapped_row_id?: string };
  pricing_status?: string;
  unit_price_ht_cents?: number;
  selected_supplier_price_id: string | null;
  source_file_name: string | null;
  source_page: number | null;
  source_provider: string | null;
  item_type: "section" | "line";
  updated_at: string;
};

type StoredEvidence = {
  id: string;
  created_at: string;
  tenant_id: string;
  project_id: string;
  version_id: string;
  takeoff_job_id: string;
  estimate_item_id: string;
  fingerprint: string;
  evidence_type: "dpgf" | "takeoff" | "plan_zone" | "formula" | "price_source" | "comment";
  evidence_kind: "fact" | "hypothesis" | "inference";
  label: string;
  source_label: string;
  source_file_name: string | null;
  source_page: number | null;
  confidence_score: number | null;
  note: string | null;
  source_record_table: string | null;
  source_record_id: string | null;
  payload: Record<string, unknown>;
  author_user_id: string | null;
  invalidated_at: string | null;
  invalidated_by: string | null;
  invalidation_reason: string | null;
  supersedes_evidence_id: string | null;
};

type StoredLink = {
  id: string;
  tenant_id: string;
  version_id: string;
  takeoff_job_id: string;
  estimate_item_id: string;
  takeoff_item_id: string;
  created_at: string;
  updated_at: string;
  linked_by: string | null;
};

type StoredDecision = {
  id: string;
  tenant_id: string;
  version_id: string;
  takeoff_job_id: string;
  estimate_item_id: string;
  review_reference: string;
  line_label: string;
  line_position: number;
  source_file_name: string | null;
  source_page: number | null;
  carried_over_from_version_id: string | null;
  carried_over_at: string | null;
  decision: "keep_dpgf" | "keep_takeoff" | "manual_fix" | "out_of_scope";
  reason: string | null;
  decided_at: string;
  updated_at: string;
  decided_by: string | null;
};

function makeJob(): StoredJob {
  return {
    id: JOB_ID,
    tenant_id: TENANT_ID,
    estimate_version_id: VERSION_ID,
    status: "completed",
    level: "A",
    source_file_name: "plans.pdf",
    source_file_type: "application/pdf",
    source_file_size_bytes: 1200,
    source_file_path: `${TENANT_ID}/${JOB_ID}/plans.pdf`,
    prompt_version: "v1",
    schema_version: "v1",
    model: "gemini-3-flash-preview",
    thinking_level: "high",
    media_resolution: null,
    retry_count: 0,
    next_retry_at: null,
    last_error_at: null,
    token_count: 10,
    cost_cents: 1,
    duration_ms: 1200,
    started_at: "2026-03-06T10:00:00.000Z",
    completed_at: "2026-03-06T10:01:00.000Z",
    error_code: null,
    error_message: null,
    created_at: "2026-03-06T09:59:00.000Z",
    updated_at: "2026-03-06T10:01:00.000Z",
    created_by: USER_ID,
  };
}

function buildThenableSelectBuilder<T>(getRows: () => T[]) {
  const builder = {
    eq: vi.fn((...args: unknown[]) => {
      void args;
      return builder;
    }),
    in: vi.fn((...args: unknown[]) => {
      void args;
      return builder;
    }),
    is: vi.fn((...args: unknown[]) => {
      void args;
      return builder;
    }),
    order: vi.fn((...args: unknown[]) => {
      void args;
      return builder;
    }),
    limit: vi.fn((...args: unknown[]) => {
      void args;
      return builder;
    }),
    range: vi.fn(async (start: number, end: number) => {
      const rows = getRows();
      return {
        data: rows.slice(start, end + 1),
        count: rows.length,
        error: null,
      };
    }),
    maybeSingle: vi.fn(async () => ({
      data: getRows()[0] ?? null,
      error: null,
    })),
    single: vi.fn(async () => ({
      data: getRows()[0] ?? null,
      error: null,
    })),
    then: (
      resolve: (value: { data: T[]; error: null; count?: number | null }) => unknown
    ) => {
      const rows = getRows();
      return Promise.resolve(resolve({ data: rows, error: null, count: rows.length }));
    },
  };

  return builder;
}

function createSupabaseMock() {
  const state: {
    job: StoredJob;
    takeoffItems: StoredTakeoffItem[];
    estimateItems: StoredEstimateItem[];
    estimateItemSelects: string[];
    evidenceSelects: string[];
    beforeProofRead?: (ids: string[]) => void;
    dpgfSelects: string[][];
    riskAlerts: Record<string, unknown>[];
    links: StoredLink[];
    reviewDecisions: StoredDecision[];
    evidences: StoredEvidence[];
    auditActions: string[];
    importId: string;
    importFilters: Record<string, string>[];
    manualLinkRpcError: {
      code: string;
      message: string;
      details: string;
      hint: string | null;
    } | null;
  } = {
    job: makeJob(),
    takeoffItems: [
      {
        id: TAKEOFF_ITEM_ID,
        tenant_id: TENANT_ID,
        job_id: JOB_ID,
        designation: "Faux plafond acoustique",
        quantity: 80,
        unit: "m2",
        confidence: 0.95,
        evidence: "Page 5, zone plafonds",
        source_file_name: "plans.pdf",
        source_page: 5,
        metadata: {},
        is_excluded: false,
        exclusion_reason: null,
        is_verified: false,
        verified_at: null,
        verified_by: null,
        created_at: "2026-03-06T10:01:00.000Z",
        updated_at: "2026-03-06T10:01:00.000Z",
      },
      {
        id: TAKEOFF_ITEM_ID_2,
        tenant_id: TENANT_ID,
        job_id: JOB_ID,
        designation: "Reserve plafonds",
        quantity: 20,
        unit: "m2",
        confidence: 0.72,
        evidence: "Page 8, reserve plafond",
        source_file_name: "plans.pdf",
        source_page: 8,
        metadata: {},
        is_excluded: false,
        exclusion_reason: null,
        is_verified: false,
        verified_at: null,
        verified_by: null,
        created_at: "2026-03-06T10:02:00.000Z",
        updated_at: "2026-03-06T10:02:00.000Z",
      },
    ],
    estimateItems: [
      {
        id: ESTIMATE_ITEM_ID,
        tenant_id: TENANT_ID,
        version_id: VERSION_ID,
        position: 1,
        title: "Faux plafond acoustique",
        description: null,
        quantity: 100,
        source_metadata: { dpgf_source_quantity: 100 },
        selected_supplier_price_id: null,
        source_file_name: "dpgf.xlsx",
        source_page: 12,
        source_provider: "dpgf",
        item_type: "line",
        updated_at: "2026-03-06T09:00:00.000Z",
      },
    ],
    estimateItemSelects: [],
    evidenceSelects: [],
    dpgfSelects: [],
    riskAlerts: [],
    links: [],
    reviewDecisions: [],
    evidences: [],
    auditActions: [],
    importId: "99999999-9999-4999-8999-999999999999",
    importFilters: [],
    manualLinkRpcError: null,
  };

  const saveManualLinks = async (fn: string, args: Record<string, unknown>) => {
    if (fn !== "save_takeoff_dpgf_manual_links") {
      throw new Error(`Unexpected rpc: ${fn}`);
    }

    if (state.manualLinkRpcError) {
      const error = state.manualLinkRpcError;
      state.manualLinkRpcError = null;
      return {
        data: null,
        error,
      };
    }

    const versionId = String(args.p_version_id);
    const takeoffJobId = String(args.p_takeoff_job_id);
    const estimateItemId = String(args.p_estimate_item_id);
    const takeoffItemIds = Array.isArray(args.p_takeoff_item_ids)
      ? args.p_takeoff_item_ids.map((itemId) => String(itemId))
      : [];
    const linkedBy =
      args.p_linked_by === null || args.p_linked_by === undefined
        ? null
        : String(args.p_linked_by);

    state.links = state.links.filter(
      (link) =>
        !(
          link.tenant_id === TENANT_ID &&
          link.version_id === versionId &&
          link.takeoff_job_id === takeoffJobId &&
          link.estimate_item_id === estimateItemId
        )
    );

    const now = "2026-03-06T11:00:00.000Z";
    const insertedLinks = takeoffItemIds.map((takeoffItemId, index) => ({
      id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${index}`,
      tenant_id: TENANT_ID,
      version_id: versionId,
      takeoff_job_id: takeoffJobId,
      estimate_item_id: estimateItemId,
      takeoff_item_id: takeoffItemId,
      created_at: now,
      updated_at: now,
      linked_by: linkedBy,
    }));

    state.links.push(...insertedLinks);

    return {
      data: insertedLinks.map((link) => link.id),
      error: null,
    };
  };

  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "takeoff_jobs") {
        const filters: Record<string, string> = {};
        const builder = {
          eq: vi.fn((column: string, value: string) => {
            filters[column] = value;
            return builder;
          }),
          maybeSingle: vi.fn(async () => ({
            data:
              (!filters.id || state.job.id === filters.id) &&
              (!filters.tenant_id || state.job.tenant_id === filters.tenant_id)
                ? state.job
                : null,
            error: null,
          })),
        };
        return {
          select: vi.fn(() => builder),
        };
      }

      if (table === "takeoff_items") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const inFilters: Record<string, string[]> = {};
            const getRows = () =>
              state.takeoffItems.filter((item) => {
                if (filters.tenant_id && item.tenant_id !== filters.tenant_id) return false;
                if (filters.job_id && item.job_id !== filters.job_id) return false;
                if (filters.id && item.id !== filters.id) return false;
                if (inFilters.id && !inFilters.id.includes(item.id)) return false;
                return true;
              });
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            builder.in.mockImplementation((column: unknown, values: unknown) => {
              inFilters[String(column)] = Array.isArray(values)
                ? values.map((value) => String(value))
                : [];
              return builder;
            });
            return builder;
          }),
        };
      }

      if (table === "estimate_versions") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const inFilters: Record<string, string[]> = {};
            const getRows = () => {
              const allRows = [
                {
                  id: VERSION_ID,
                  project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                  version_number: 3,
                  tenant_id: TENANT_ID,
                  calc_engine_version: 3,
                  status: "draft",
                  tax_rate_bp: 2000,
                  estimate_projects: {
                    id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                    user_id: USER_ID,
                    name: "Affaire radar",
                  },
                },
                {
                  id: SOURCE_VERSION_ID,
                  project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                  version_number: 2,
                },
              ];

              return allRows.filter((row) => {
                if (filters.tenant_id && filters.tenant_id !== TENANT_ID) return false;
                if (filters.id && row.id !== filters.id) return false;
                if (inFilters.id && !inFilters.id.includes(row.id)) return false;
                return true;
              });
            };

            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            builder.in.mockImplementation((column: unknown, values: unknown) => {
              inFilters[String(column)] = Array.isArray(values)
                ? values.map((value) => String(value))
                : [];
              return builder;
            });
            return builder;
          }),
        };
      }

      if (["estimate_item_outlier_dismissals", "estimate_rules", "feature_flags"].includes(table)) {
        return { select: vi.fn(() => buildThenableSelectBuilder(() => [])) };
      }

      if (table === "estimate_risk_alerts") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, unknown> = {};
            const builder = buildThenableSelectBuilder(() => state.riskAlerts.filter((row) =>
              Object.entries(filters).every(([key, value]) => row[key] === value)
            ));
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = value;
              return builder;
            });
            return builder;
          }),
          insert: vi.fn((rows: Record<string, unknown>[]) => {
            const inserted = rows.map((row, index) => ({
              ...row,
              id: `alert-${state.riskAlerts.length + index}`,
            }));
            state.riskAlerts.push(...inserted);
            // The radar takes its inserted alerts from the insert's returned rows.
            return { select: vi.fn(async () => ({ data: inserted, error: null })) };
          }),
        };
      }

      if (table === "estimate_items") {
        return {
          select: vi.fn((columns?: string) => {
            state.estimateItemSelects.push(columns ?? "");
            const filters: Record<string, string> = {};
            const getRows = () =>
              state.estimateItems.filter((item) => {
                if (filters.tenant_id && item.tenant_id !== filters.tenant_id) return false;
                if (filters.version_id && item.version_id !== filters.version_id) return false;
                if (filters.item_type && item.item_type !== filters.item_type) return false;
                if (filters.id && item.id !== filters.id) return false;
                return true;
              });
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            return builder;
          }),
        };
      }

      if (table === "supplier_pricebook") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const inFilters: Record<string, string[]> = {};
            const rows = [
              {
                id: "abababab-abab-4bab-8bab-abababababab",
                tenant_id: TENANT_ID,
                supplier_sku: "SKU-PLAFOND",
                unit: "m2",
                unit_price_cents: 1899,
                currency: "EUR",
                valid_from: "2026-01-01",
                valid_to: null,
                notes: "Tarif accords cadre",
              },
            ];
            const getRows = () =>
              rows.filter((row) => {
                if (filters.tenant_id && row.tenant_id !== filters.tenant_id) return false;
                if (inFilters.id && !inFilters.id.includes(row.id)) return false;
                return true;
              });
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            builder.in.mockImplementation((column: unknown, values: unknown) => {
              inFilters[String(column)] = Array.isArray(values)
                ? values.map((value) => String(value))
                : [];
              return builder;
            });
            return builder;
          }),
        };
      }

      if (table === "takeoff_dpgf_links") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const getRows = () =>
              state.links.filter((link) => {
                if (filters.tenant_id && link.tenant_id !== filters.tenant_id) return false;
                if (filters.version_id && link.version_id !== filters.version_id) return false;
                if (filters.takeoff_job_id && link.takeoff_job_id !== filters.takeoff_job_id) {
                  return false;
                }
                if (filters.estimate_item_id && link.estimate_item_id !== filters.estimate_item_id) {
                  return false;
                }
                if (filters.id && link.id !== filters.id) return false;
                return true;
              });
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            return builder;
          }),
        };
      }

      if (table === "takeoff_dpgf_review_decisions") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const getRows = () =>
              state.reviewDecisions.filter((decision) => {
                if (filters.tenant_id && decision.tenant_id !== filters.tenant_id) return false;
                if (filters.version_id && decision.version_id !== filters.version_id) return false;
                if (filters.takeoff_job_id && decision.takeoff_job_id !== filters.takeoff_job_id) {
                  return false;
                }
                if (
                  filters.review_reference &&
                  decision.review_reference !== filters.review_reference
                ) {
                  return false;
                }
                if (
                  filters.estimate_item_id &&
                  decision.estimate_item_id !== filters.estimate_item_id
                ) {
                  return false;
                }
                return true;
              });
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            return builder;
          }),
          upsert: vi.fn((payload: StoredDecision) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => {
                const nextDecision: StoredDecision = {
                  ...payload,
                  id:
                    state.reviewDecisions.find(
                      (decision) =>
                        decision.version_id === payload.version_id &&
                        decision.takeoff_job_id === payload.takeoff_job_id &&
                        decision.estimate_item_id === payload.estimate_item_id
                    )?.id ?? "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
                };

                state.reviewDecisions = [
                  ...state.reviewDecisions.filter(
                    (decision) =>
                      !(
                        decision.version_id === payload.version_id &&
                        decision.takeoff_job_id === payload.takeoff_job_id &&
                        decision.estimate_item_id === payload.estimate_item_id
                      )
                  ),
                  nextDecision,
                ];

                return {
                  data: nextDecision,
                  error: null,
                };
              }),
            })),
          })),
        };
      }

      if (table === "estimate_line_evidences") {
        return {
          select: vi.fn((columns: string) => {
            state.evidenceSelects.push(columns);
            const fields = columns.split(",").map(key => key.trim() as keyof StoredEvidence);
            const filters: Record<string, string> = {};
            const inFilters: Record<string, string[]> = {};
            const nullFilters = new Map<string, unknown>();
            const getRows = () => {
              if (inFilters.estimate_item_id) state.beforeProofRead?.(inFilters.estimate_item_id);
              return state.evidences.filter((evidence) => {
                if (filters.tenant_id && evidence.tenant_id !== filters.tenant_id) return false;
                if (filters.version_id && evidence.version_id !== filters.version_id) return false;
                if (filters.takeoff_job_id && evidence.takeoff_job_id !== filters.takeoff_job_id) {
                  return false;
                }
                if (filters.estimate_item_id && evidence.estimate_item_id !== filters.estimate_item_id) {
                  return false;
                }
                if (inFilters.estimate_item_id && !inFilters.estimate_item_id.includes(evidence.estimate_item_id)) {
                  return false;
                }
                if (inFilters.id && !inFilters.id.includes(evidence.id)) return false;
                if (nullFilters.has("invalidated_at")) {
                  const expected = nullFilters.get("invalidated_at");
                  if (expected === null && evidence.invalidated_at !== null) return false;
                }
                return true;
              }).map(evidence => Object.fromEntries(fields.map(key => [key, evidence[key]])));
            };
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            builder.in.mockImplementation((column: unknown, values: unknown) => {
              inFilters[String(column)] = Array.isArray(values)
                ? values.map((value) => String(value))
                : [];
              return builder;
            });
            builder.is.mockImplementation((column: unknown, value: unknown) => {
              nullFilters.set(String(column), value);
              return builder;
            });
            return builder;
          }),
          update: vi.fn((payload: Partial<StoredEvidence>) => {
            const filters: Record<string, string> = {};
            const inFilters: Record<string, string[]> = {};
            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              in: vi.fn(async (column: string, values: string[]) => {
                inFilters[column] = values;
                state.evidences = state.evidences.map((evidence) => {
                  if (filters.tenant_id && evidence.tenant_id !== filters.tenant_id) {
                    return evidence;
                  }
                  if (inFilters.id && !inFilters.id.includes(evidence.id)) {
                    return evidence;
                  }

                  return {
                    ...evidence,
                    ...payload,
                  };
                });

                return { error: null };
              }),
            };

            return builder;
          }),
          insert: vi.fn(async (payload: Partial<StoredEvidence>[]) => {
            state.evidences.push(
              ...payload.map((entry, index) => ({
                id:
                  typeof entry.id === "string"
                    ? entry.id
                    : `f0f0f0f0-f0f0-4f0f-8f0f-${String(state.evidences.length + index).padStart(12, "0")}`,
                created_at: String(entry.created_at),
                tenant_id: String(entry.tenant_id),
                project_id: String(entry.project_id),
                version_id: String(entry.version_id),
                takeoff_job_id: String(entry.takeoff_job_id),
                estimate_item_id: String(entry.estimate_item_id),
                fingerprint: String(entry.fingerprint),
                evidence_type: entry.evidence_type as StoredEvidence["evidence_type"],
                evidence_kind: entry.evidence_kind as StoredEvidence["evidence_kind"],
                label: String(entry.label),
                source_label: String(entry.source_label),
                source_file_name:
                  entry.source_file_name === null || entry.source_file_name === undefined
                    ? null
                    : String(entry.source_file_name),
                source_page:
                  typeof entry.source_page === "number" ? entry.source_page : null,
                confidence_score:
                  typeof entry.confidence_score === "number" ? entry.confidence_score : null,
                note:
                  entry.note === null || entry.note === undefined
                    ? null
                    : String(entry.note),
                source_record_table:
                  entry.source_record_table === null || entry.source_record_table === undefined
                    ? null
                    : String(entry.source_record_table),
                source_record_id:
                  entry.source_record_id === null || entry.source_record_id === undefined
                    ? null
                    : String(entry.source_record_id),
                payload:
                  entry.payload && typeof entry.payload === "object" && !Array.isArray(entry.payload)
                    ? (entry.payload as Record<string, unknown>)
                    : {},
                author_user_id:
                  entry.author_user_id === null || entry.author_user_id === undefined
                    ? null
                    : String(entry.author_user_id),
                invalidated_at: null,
                invalidated_by: null,
                invalidation_reason: null,
                supersedes_evidence_id:
                  entry.supersedes_evidence_id === null || entry.supersedes_evidence_id === undefined
                    ? null
                    : String(entry.supersedes_evidence_id),
              }))
            );

            return { error: null };
          }),
        };
      }

      if (table === "profiles") {
        return {
          select: vi.fn(() => {
            const inFilters: Record<string, string[]> = {};
            const rows = [
              {
                id: USER_ID,
                full_name: "Nadia Review",
              },
            ];
            const getRows = () =>
              rows.filter((row) => {
                if (inFilters.id && !inFilters.id.includes(row.id)) return false;
                return true;
              });
            const builder = buildThenableSelectBuilder(getRows);
            builder.in.mockImplementation((column: unknown, values: unknown) => {
              inFilters[String(column)] = Array.isArray(values)
                ? values.map((value) => String(value))
                : [];
              return builder;
            });
            return builder;
          }),
        };
      }

      if (table === "dpgf_imports") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            state.importFilters.push(filters);
            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              order: vi.fn(() => builder),
              limit: vi.fn(() => builder),
              maybeSingle: vi.fn(async () => ({
                data:
                  (!filters.tenant_id || filters.tenant_id === TENANT_ID) &&
                  (!filters.project_id ||
                    filters.project_id === "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb")
                    ? { id: state.importId }
                    : null,
                error: null,
              })),
            };
            return builder;
          }),
        };
      }

      if (table === "dpgf_rows_mapped") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const getRows = () =>
              filters.import_id === state.importId
                ? [
                    {
                      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
                      payload: {
                        row_index: 12,
                        unit: "m2",
                      },
                    },
                  ]
                : [];
            const builder = buildThenableSelectBuilder(getRows);
            builder.eq.mockImplementation((column: unknown, value: unknown) => {
              filters[String(column)] = String(value);
              return builder;
            });
            return builder;
          }),
        };
      }

      if (table === "audit_logs") {
        return {
          insert: vi.fn(async (payload: Record<string, unknown>) => {
            if (typeof payload.action === "string") {
              state.auditActions.push(payload.action);
            }
            return { data: null, error: null };
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
    rpc: vi.fn((fn: string, args: Record<string, unknown>) => fn === "read_takeoff_risk_alerts"
      // The alerts of one job and version: served by the estimate_risk_alerts reads above, under the function's arguments.
      ? {
        select: (columns?: string) => (supabase.from("estimate_risk_alerts") as unknown as {
          select: (columns?: string) => ReturnType<typeof buildThenableSelectBuilder>;
        }).select(columns).eq("tenant_id", args.p_tenant_id).eq("version_id", args.p_version_id)
          .eq("takeoff_job_id", args.p_job_id),
      }
      : fn === "read_takeoff_apply_items"
      ? {
        select: (columns: string) => {
          const fields = columns.split(",").map(key => key.trim());
          state.dpgfSelects.push(fields);
          return buildThenableSelectBuilder(() => state.takeoffItems.filter(
            item => item.tenant_id === args.p_tenant_id && item.job_id === args.p_job_id
          ).map(item => Object.fromEntries(fields.map(key => [key, item[key as keyof StoredTakeoffItem]]))));
        },
      }
      : fn === "read_estimate_version_items"
      // The version's items: served by the estimate_items reads above, under the function's tenant and version.
      ? {
        select: (columns?: string) => {
          const builder = (supabase.from("estimate_items") as unknown as {
            select: (columns?: string) => ReturnType<typeof buildThenableSelectBuilder>;
          }).select(columns).eq("tenant_id", args.p_tenant_id).eq("version_id", args.p_version_id);
          // PostgREST orders a function's rows by the selected columns only (42703 otherwise).
          const selected = (columns ?? "*").split(",").map((column) => column.trim());
          const order = builder.order;
          builder.order = vi.fn((...orderArgs: unknown[]) => {
            if (!selected.includes("*") && !selected.includes(String(orderArgs[0]))) {
              throw new Error(`column estimate_items.${String(orderArgs[0])} does not exist`);
            }
            return order(...orderArgs);
          });
          return builder;
        },
      }
      : saveManualLinks(fn, args)),
  };

  return {
    supabase: supabase as never,
    rpcMock: supabase.rpc,
    fromMock: supabase.from,
    state,
  };
}

describe("takeoff DPGF comparison server helpers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
    vi.mocked(listAccessibleTakeoffJobsForVersion).mockResolvedValue([
      {
        id: JOB_ID,
        estimate_version_id: VERSION_ID,
        status: "completed",
        level: "A",
        source_file_name: "plans.pdf",
        source_file_type: "application/pdf",
        source_file_size_bytes: 1200,
        created_at: "2026-03-06T09:59:00.000Z",
        updated_at: "2026-03-06T10:01:00.000Z",
        linked_from_version_id: null,
        linked_from_version_number: null,
        is_linked: false,
      },
    ]);
  });

  it.each([
    { name: "a clone with an edited live quantity", sourceQuantity: 0, targetQuantity: 0, targetUnit: "m²", sameMapping: true, carries: true },
    { name: "a different physical unit", sourceQuantity: 0, targetQuantity: 0, targetUnit: "ml", sameMapping: true, carries: false },
    { name: "a revised source quantity", sourceQuantity: 0, targetQuantity: 15, targetUnit: "m2", sameMapping: true, carries: false },
    { name: "a blank source changed to zero", sourceQuantity: null, targetQuantity: 0, targetUnit: "m2", sameMapping: true, carries: false },
    { name: "another import with identical values", sourceQuantity: 0, targetQuantity: 0, targetUnit: "m2", sameMapping: false, carries: false },
  ])("checks the carried decision against $name", async (scenario) => {
    const mock = createSupabaseMock();
    const mappedRowId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const sourceMetadata = { mapped_row_id: mappedRowId, dpgf_source_quantity: scenario.sourceQuantity, dpgf_source_unit: "m2" };
    const target = mock.state.estimateItems[0]!;
    target.quantity = 7;
    target.source_metadata = { mapped_row_id: scenario.sameMapping ? mappedRowId : "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      dpgf_source_quantity: scenario.targetQuantity, dpgf_source_unit: scenario.targetUnit };
    target.source_page = null;
    mock.state.estimateItems.push({
      ...target, source_metadata: sourceMetadata, quantity: 4,
      version_id: SOURCE_VERSION_ID, id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
    });
    mock.state.reviewDecisions = [
      {
        id: "99999999-9999-4999-8999-999999999999",
        tenant_id: TENANT_ID,
        version_id: SOURCE_VERSION_ID,
        takeoff_job_id: JOB_ID,
        estimate_item_id: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        review_reference: "1 faux plafond acoustique",
        line_label: "Faux plafond acoustique",
        line_position: 1,
        source_file_name: "dpgf.xlsx",
        source_page: null,
        carried_over_from_version_id: null,
        carried_over_at: null,
        decision: "out_of_scope",
        reason: "Decision issue de la version précédente.",
        decided_at: "2026-03-06T10:10:00.123456+00:00",
        updated_at: "2026-03-06T10:10:00.123456+00:00",
        decided_by: USER_ID,
      },
    ];

    // duplicate_estimate_version persists a target decision as well as the version link.
    const sourceDecision = mock.state.reviewDecisions[0]!;
    mock.state.reviewDecisions.push({
      ...sourceDecision, id: "abababab-abab-4bab-8bab-abababababab", version_id: VERSION_ID,
      estimate_item_id: target.id, carried_over_from_version_id: SOURCE_VERSION_ID,
      carried_over_at: "2026-03-07T10:10:00.000000+00:00",
    });

    vi.mocked(listAccessibleTakeoffJobsForVersion).mockResolvedValue([
      {
        id: JOB_ID,
        estimate_version_id: VERSION_ID,
        status: "completed",
        level: "A",
        source_file_name: "plans.pdf",
        source_file_type: "application/pdf",
        source_file_size_bytes: 1200,
        created_at: "2026-03-06T09:59:00.000Z",
        updated_at: "2026-03-06T10:01:00.000Z",
        linked_from_version_id: SOURCE_VERSION_ID,
        linked_from_version_number: 2,
        is_linked: true,
      },
    ]);

    const summary = await fetchTakeoffDpgfSummaryForHub({
      supabase: mock.supabase as never,
      tenantId: TENANT_ID,
      jobId: JOB_ID,
      versionId: VERSION_ID,
      projectId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    });

    expect(summary.total_lines).toBe(1);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const comparison = await fetchDpgfTakeoffComparison(JOB_ID, {
      version_id: VERSION_ID, view: "all",
    });
    expect(comparison.rows[0]?.dpgf_quantity).toBe(scenario.targetQuantity);
    if (scenario.carries) {
      expect(summary.forced_manual).toBe(0);
      expect(comparison.rows[0]?.applied_decision).toMatchObject({
        source: "carried_over",
        version_id: VERSION_ID,
        estimate_item_id: target.id,
        decided_at: "2026-03-06T10:10:00.123456+00:00",
      });
    } else {
      expect(comparison.rows[0]?.applied_decision).toBeNull();
    }
    expect(takeoffDpgfComparisonResponseSchema.safeParse(comparison)).toMatchObject({ success: true });
  });

  function authenticate(mock: ReturnType<typeof createSupabaseMock>) {
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
  }

  it("compares the authorized version without touching evidence storage in read mode", async () => {
    const mock = createSupabaseMock();
    authenticate(mock);
    const result = await fetchDpgfTakeoffComparison(JOB_ID, parseTakeoffDpgfComparisonQuery({ version_id: VERSION_ID, mode: "lecture" }));
    expect(result.rows[0]).toMatchObject({ line_id: mock.state.estimateItems[0].id, takeoff_quantity: 80 });
    expect(mock.fromMock).not.toHaveBeenCalledWith("estimate_line_evidences");
  });

  it("keeps a matched line whose DPGF quantity cell is blank to confirm", async () => {
    const mock = createSupabaseMock();
    // The DPGF cell is blank; the estimator later typed a live quantity on the line.
    mock.state.estimateItems[0] = { ...mock.state.estimateItems[0]!, quantity: 7,
      source_metadata: { dpgf_source_quantity: null, dpgf_source_unit: "m2" } };
    authenticate(mock);

    const comparison = await fetchDpgfTakeoffComparison(JOB_ID, { version_id: VERSION_ID, view: "all" });

    expect(comparison.rows[0]).toMatchObject({ dpgf_quantity: null, takeoff_quantity: 80, delta_absolute: null,
      delta_percent: null, review_status: "to_confirm", is_exception: true, suggested_decision: null });
    expect(comparison.summary).toMatchObject({ reliable_matches: 0, to_confirm: 1 });
  });

  it("keeps the DPGF summary global when the response rows are paginated", async () => {
    const mock = createSupabaseMock();
    mock.state.estimateItems = [
      ...mock.state.estimateItems,
      {
        id: "88888888-8888-4888-8888-888888888888",
        tenant_id: TENANT_ID,
        version_id: VERSION_ID,
        position: 2,
        title: "Doublage isolant",
        description: null,
        quantity: 42,
        selected_supplier_price_id: null,
        source_file_name: "dpgf.xlsx",
        source_page: 13,
        source_provider: "dpgf",
        item_type: "line",
        updated_at: "2026-03-06T09:01:00.000Z",
      },
    ];

    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const response = await fetchDpgfTakeoffComparison(
      JOB_ID,
      parseTakeoffDpgfComparisonQuery({
        version_id: VERSION_ID,
        view: "all",
        page_size: "1",
      })
    );

    expect(response.rows).toHaveLength(1);
    expect(response.summary.total_lines).toBe(2);
    expect(response.pagination.total).toBe(2);
  });

  it("uses each source for global matching and refreshes only the selected line's evidence", async () => {
    const mock = createSupabaseMock();
    const lineId = "88888888-8888-4888-8888-888888888888";
    mock.state.estimateItems.push({
      ...mock.state.estimateItems[0]!,
      id: lineId,
      position: 2,
      title: "DPGF annexe",
      source_file_name: "annexe.xlsx",
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);

    const panel = await fetchTakeoffLineEvidencePanel(JOB_ID, {
      version_id: VERSION_ID, line_id: lineId,
    });

    expect(mock.state.importFilters).toEqual(["dpgf.xlsx", "annexe.xlsx"].map(filename => ({
      tenant_id: TENANT_ID, project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", filename,
    })));
    expect(panel.evidences.find((evidence) => evidence.type === "dpgf")).toMatchObject({
      source_file_name: "annexe.xlsx",
    });
    expect(new Set(mock.state.evidences.map((row) => row.estimate_item_id))).toEqual(new Set([lineId]));
  });

  it("writes only the requested page and defers the page of a concurrent decision to an authorized reload", async () => {
    const mock = createSupabaseMock();
    mock.state.takeoffItems = [];
    const baseLine = mock.state.estimateItems[0]!;
    mock.state.estimateItems = Array.from({ length: 801 }, (_, index) => ({
      ...baseLine, position: index + 1,
      id: `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`,
    }));
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const query = { version_id: VERSION_ID, view: "all" as const, page_size: 200 };
    const cold = await fetchDpgfReviewPages(JOB_ID, query);
    const firstCount = new Set(mock.state.evidences.map(evidence => evidence.estimate_item_id)).size;
    const lineId = mock.state.estimateItems[800].id;
    let cursor = cold[0].pagination.next_cursor;
    while (cursor) {
      cursor = (await fetchDpgfTakeoffComparison(JOB_ID, { ...query, cursor })).pagination.next_cursor;
    }
    const proof = mock.state.evidences.find(row => row.estimate_item_id === lineId)!;
    const recent = { ...proof, id: "99999999-9999-4999-8999-999999999999", fingerprint: "newer-note",
      evidence_type: "comment" as const, evidence_kind: "hypothesis" as const, note: "Nouvelle justification",
      source_record_table: "takeoff_dpgf_review_decisions", source_record_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
    mock.state.beforeProofRead = ids => {
      if (!ids.includes(lineId)) return;
      mock.state.beforeProofRead = undefined;
      // A second operator saved the decision and its proof after this request loaded its sources.
      mock.state.evidences.push(recent);
      mock.state.reviewDecisions.push({
        id: recent.source_record_id, tenant_id: TENANT_ID, version_id: VERSION_ID, takeoff_job_id: JOB_ID,
        estimate_item_id: lineId, review_reference: "dpgf xlsx row 12", line_label: baseLine.title, line_position: 801,
        source_file_name: "dpgf.xlsx", source_page: 12, carried_over_from_version_id: null, carried_over_at: null,
        decision: "manual_fix", reason: recent.note, decided_at: "2026-03-06T10:10:00.000Z",
        updated_at: "2026-03-06T10:10:00.000Z", decided_by: USER_ID,
      });
    };
    const warm = await fetchDpgfReviewPages(JOB_ID, query);
    expect(mock.state.evidences.find(row => row.id === recent.id)?.invalidated_at).toBeNull();
    expect(warm).toHaveLength(4);
    expect(warm.at(-1)?.pagination.next_cursor).toBeTruthy();
    expect(cold).toHaveLength(1);
    expect(firstCount).toBe(200);
  });

  it("shares reads across five exception pages and resumes beyond the limit", async () => {
    const mock = createSupabaseMock();
    mock.state.takeoffItems = [];
    const baseLine = mock.state.estimateItems[0]!;
    mock.state.estimateItems = Array.from({ length: 1001 }, (_, index) => ({
      ...baseLine,
      id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
      position: index + 1,
      title: `Ligne ${index + 1}`,
      quantity: 1,
      unit_price_ht_cents: 1000,
      pricing_status: "priced",
    }));
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const query = { version_id: VERSION_ID, view: "exceptions_only" as const, page_size: 200, threshold: 0.81 };
    let next: string | null = null;
    do {
      const current = await fetchDpgfTakeoffComparison(JOB_ID, { ...query, cursor: next ?? undefined });
      next = current.pagination.next_cursor;
    } while (next);
    vi.clearAllMocks();
    const first = await fetchDpgfReviewPages(JOB_ID, query);
    expect(first.map(page => page.rows.length)).toEqual([200, 200, 200, 200, 200]);
    expect(first.every(page => page.threshold === 0.81 && page.view === "exceptions_only")).toBe(true);
    expect(listAccessibleTakeoffJobsForVersion).toHaveBeenCalledOnce();
    expect(mock.rpcMock.mock.calls.filter(([name]) => name === "read_takeoff_apply_items")).toHaveLength(1);
    const cursor = first.at(-1)!.pagination.next_cursor!;
    expect(cursor).toBeTruthy();
    const last = await fetchDpgfReviewPages(JOB_ID, { ...query, cursor });
    expect(last).toHaveLength(1);
    expect(last[0].pagination.next_cursor).toBeNull();
    expect([...first, ...last].flatMap(page => page.rows.map(row => row.line_id)))
      .toEqual(mock.state.estimateItems.map(line => line.id));
  });

  it("stops before writing the proofs of a page whose descriptions alone exceed the review budget", async () => {
    const mock = createSupabaseMock();
    mock.state.takeoffItems = [];
    const baseLine = mock.state.estimateItems[0]!;
    mock.state.estimateItems = Array.from({ length: 400 }, (_, index) => ({
      ...baseLine,
      id: `66666666-6666-4666-8666-${String(index).padStart(12, "0")}`,
      position: index + 1,
      title: `Poste ${index + 1}`,
      description: index < 200 ? "Court" : "é".repeat(9000),
    }));
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const pages = await fetchDpgfReviewPages(JOB_ID, { version_id: VERSION_ID, view: "all", page_size: 200 });
    expect(pages).toHaveLength(1);
    expect(pages[0].pagination.next_cursor).toBeTruthy();
    expect(new Set(mock.state.evidences.map(evidence => evidence.estimate_item_id)))
      .toEqual(new Set(mock.state.estimateItems.slice(0, 200).map(line => line.id)));
  });

  it("loads comparison sources once while preserving risk and evidence past the 200-line pages", async () => {
    const mock = createSupabaseMock();
    mock.state.takeoffItems = [];
    const baseLine = mock.state.estimateItems[0]!;
    mock.state.estimateItems = Array.from({ length: 401 }, (_, index) => ({
      ...baseLine,
      id: `55555555-5555-4555-8555-${String(index).padStart(12, "0")}`,
      position: index + 1,
      title: `Ligne ${index + 1}`,
      quantity: 1,
      unit_price_ht_cents: 1000,
      pricing_status: "priced",
    }));
    const lastLine = mock.state.estimateItems[400]!;
    lastLine.unit_price_ht_cents = 0;
    lastLine.pricing_status = "out_of_scope";
    lastLine.selected_supplier_price_id = "abababab-abab-4bab-8bab-abababababab";
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const radar = await fetchTakeoffRiskRadar(JOB_ID, { version_id: VERSION_ID });

    expect(listAccessibleTakeoffJobsForVersion).toHaveBeenCalledTimes(1);
    expect(mock.rpcMock.mock.calls.filter(([name]) => name === "read_takeoff_apply_items")).toHaveLength(1);
    expect(mock.state.dpgfSelects).toEqual([[
      "id", "designation", "quantity", "unit", "confidence", "evidence", "source_file_name", "source_page",
      "metadata", "is_excluded", "rule_results", "created_at", "updated_at",
    ]]);
    expect(mock.rpcMock).toHaveBeenCalledWith(
      "read_takeoff_apply_items", { p_tenant_id: TENANT_ID, p_job_id: JOB_ID }, { count: "exact" }
    );
    expect(mock.fromMock).not.toHaveBeenCalledWith("takeoff_items");
    for (const table of ["dpgf_imports", "dpgf_rows_mapped", "takeoff_dpgf_links", "takeoff_dpgf_review_decisions"]) {
      expect(mock.fromMock.mock.calls.filter(([name]) => name === table)).toHaveLength(1);
    }

    const missingProofs = radar.items.filter((item) => item.cause_code === "missing_proof");
    expect(missingProofs.map((item) => item.line_id).sort()).toEqual(
      mock.state.estimateItems.slice(0, 400).map((item) => item.id).sort()
    );
    expect(radar.items.filter((item) => item.line_id === lastLine.id)).toEqual([]);
    const finalEvidence = mock.state.evidences.filter((row) => row.estimate_item_id === lastLine.id);
    expect(finalEvidence.map((row) => row.evidence_type).sort()).toEqual(["dpgf", "price_source"]);
    expect(finalEvidence.find((row) => row.evidence_type === "dpgf")).toMatchObject({
      source_file_name: "dpgf.xlsx", source_page: 12, version_id: VERSION_ID, takeoff_job_id: JOB_ID,
    });
    expect(new Set(mock.state.evidences.map((row) => row.estimate_item_id)).size).toBe(401);
    // One comparison load and one distinct quality projection; no full reload per page.
    expect(mock.state.estimateItemSelects.filter((select) => !select.includes("pricing_status"))).toHaveLength(1);
    expect(mock.state.estimateItemSelects.filter((select) => select.includes("pricing_status"))).toHaveLength(1);

    const firstPage = await fetchDpgfTakeoffComparison(JOB_ID, {
      version_id: VERSION_ID, view: "all", page_size: 200,
    });
    expect(firstPage.rows).toHaveLength(200);
    expect(firstPage.pagination.total).toBe(401);
    expect(firstPage.pagination.next_cursor).not.toBeNull();

    lastLine.source_file_name = "dpgf-revised.xlsx";
    const lastPage = await fetchDpgfTakeoffComparison(JOB_ID, {
      version_id: VERSION_ID, view: "all", page_size: 200,
      cursor: Buffer.from(JSON.stringify({ offset: 400 })).toString("base64url"),
    });
    expect(lastPage.rows.map((row) => row.line_id)).toEqual([lastLine.id]);
    expect(lastPage.rows[0]?.proofs.find((proof) => proof.type === "dpgf")).toMatchObject({
      source: "DPGF dpgf-revised.xlsx",
    });
    expect(lastPage.pagination.next_cursor).toBeNull();
    expect(lastPage.pagination.total).toBe(401);
    expect(mock.state.estimateItemSelects.filter((select) => !select.includes("pricing_status"))).toHaveLength(3);

    // The source snapshot never escapes the request or bypasses a changed tenant.
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      userId: USER_ID,
      tenantRole: "admin",
    } as never);
    vi.mocked(listAccessibleTakeoffJobsForVersion).mockResolvedValue([]);
    await expect(fetchDpgfTakeoffComparison(JOB_ID, {
      version_id: VERSION_ID, view: "all", page_size: 200,
    })).rejects.toMatchObject({ status: 409, code: TakeoffErrorCode.CONFLICT });
    expect(listAccessibleTakeoffJobsForVersion).toHaveBeenLastCalledWith(expect.objectContaining({
      tenantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", versionId: VERSION_ID,
    }));
    expect(mock.state.estimateItemSelects.filter((select) => !select.includes("pricing_status"))).toHaveLength(3);
  });

  it("uses a single active snapshot for unchanged proofs and reads back new persisted IDs after edits", async () => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const read = () => fetchDpgfTakeoffComparison(JOB_ID, {
      version_id: VERSION_ID, view: "all", page_size: 200,
    });
    const first = await read();
    expect(first.rows[0].proofs.length).toBeGreaterThan(1);
    const savedCount = mock.state.evidences.length;
    expect(mock.state.evidenceSelects).toHaveLength(2);
    const [sync, display] = mock.state.evidenceSelects.map(columns => columns.split(",").map(key => key.trim()));
    expect(sync).toEqual(expect.arrayContaining(["fingerprint", "source_record_table", "source_record_id"]));
    expect(display).toEqual(expect.arrayContaining(["id", "created_at", "estimate_item_id", "label", "source_label"]));
    for (const column of ["tenant_id", "project_id", "version_id", "takeoff_job_id", "payload", "author_user_id"]) {
      expect(sync).not.toContain(column);
      expect(display).not.toContain(column);
    }
    for (const column of ["fingerprint", "source_record_table", "source_record_id"]) {
      expect(display).not.toContain(column);
    }
    mock.state.evidences.reverse();
    mock.fromMock.mockClear();
    const same = await read();
    expect(same.rows.map(row => row.proofs)).toEqual(first.rows.map(row => row.proofs));
    expect(mock.state.evidences).toHaveLength(savedCount);
    expect(mock.fromMock.mock.calls.filter(([name]) => name === "estimate_line_evidences")).toHaveLength(1);

    mock.state.estimateItems[0].source_file_name = "modification.xlsx";
    const updated = await read();
    const replacement = updated.rows[0].proofs.find(proof => proof.type === "dpgf")!;
    expect(replacement.source).toBe("DPGF modification.xlsx");
    expect(mock.state.evidences.find(row => row.id === replacement.proof_id)).toMatchObject({
      invalidated_at: null, source_file_name: "modification.xlsx",
    });
    expect(first.rows[0].proofs.some(proof => proof.proof_id === replacement.proof_id)).toBe(false);
  });

  it("recomputes lines_without_proof from hydrated persisted evidence", async () => {
    const mock = createSupabaseMock();
    mock.state.takeoffItems = [];
    mock.state.estimateItems = [
      {
        ...mock.state.estimateItems[0]!,
        selected_supplier_price_id: "abababab-abab-4bab-8bab-abababababab",
      },
    ];
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const response = await fetchDpgfTakeoffComparison(
      JOB_ID,
      parseTakeoffDpgfComparisonQuery({
        version_id: VERSION_ID,
        view: "all",
      })
    );

    expect(response.rows[0]?.proofs.some((proof) => proof.type === "price_source")).toBe(true);
    expect(response.summary.lines_without_proof).toBe(0);
  });

  it("preserves supersession links when evidence snapshots are replaced", async () => {
    const mock = createSupabaseMock();
    mock.state.reviewDecisions = [
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        tenant_id: TENANT_ID,
        version_id: VERSION_ID,
        takeoff_job_id: JOB_ID,
        estimate_item_id: ESTIMATE_ITEM_ID,
        review_reference: "dpgf xlsx row 12",
        line_label: "Faux plafond acoustique",
        line_position: 1,
        source_file_name: "dpgf.xlsx",
        source_page: 12,
        carried_over_from_version_id: null,
        carried_over_at: null,
        decision: "manual_fix",
        reason: "Hypothese mise a jour.",
        decided_at: "2026-03-06T10:10:00.000Z",
        updated_at: "2026-03-06T10:10:00.000Z",
        decided_by: USER_ID,
      },
    ];
    mock.state.evidences = [
      {
        id: "99999999-9999-4999-8999-999999999999",
        created_at: "2026-03-06T09:55:00.000Z",
        tenant_id: TENANT_ID,
        project_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        version_id: VERSION_ID,
        takeoff_job_id: JOB_ID,
        estimate_item_id: ESTIMATE_ITEM_ID,
        fingerprint: "stale-comment",
        evidence_type: "comment",
        evidence_kind: "hypothesis",
        label: "Hypothèse manuelle",
        source_label: "Décision de revue humaine",
        source_file_name: null,
        source_page: null,
        confidence_score: null,
        note: "Ancienne hypothese.",
        source_record_table: "takeoff_dpgf_review_decisions",
        source_record_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        payload: {},
        author_user_id: USER_ID,
        invalidated_at: null,
        invalidated_by: null,
        invalidation_reason: null,
        supersedes_evidence_id: null,
      },
    ];
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const panel = await fetchTakeoffLineEvidencePanel(JOB_ID, {
      version_id: VERSION_ID,
      line_id: ESTIMATE_ITEM_ID,
    });

    const activeComment = panel.evidences.find((evidence) => evidence.type === "comment");
    expect(mock.state.evidenceSelects.at(-1)?.split(",").map(key => key.trim())).toEqual(
      expect.arrayContaining(["tenant_id", "project_id", "version_id", "takeoff_job_id", "payload", "author_user_id",
        "fingerprint", "source_record_table", "source_record_id", "supersedes_evidence_id"])
    );
    expect(activeComment).toMatchObject({
      author_name: "Nadia Review",
      note: "Hypothese mise a jour.",
      supersedes_evidence_id: "99999999-9999-4999-8999-999999999999",
    });
    expect(panel.history).toContainEqual(
      expect.objectContaining({
        evidence_id: "99999999-9999-4999-8999-999999999999",
        status: "replaced",
        author_name: "Nadia Review",
        note: "Ancienne hypothese.",
        replaced_by_evidence_id: activeComment?.evidence_id ?? null,
      })
    );
  });

  it("builds review carry-over references from the resolved DPGF unit", async () => {
    const mock = createSupabaseMock();
    mock.state.estimateItems = [
      {
        ...mock.state.estimateItems[0]!,
        source_file_name: null,
        description: "Description divergente",
      },
    ];
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    await expect(saveTakeoffReviewDecision(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: ESTIMATE_ITEM_ID,
      decision: "keep_takeoff",
    })).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    expect(mock.state.reviewDecisions).toHaveLength(0);
    await saveTakeoffReviewDecision(JOB_ID, {
      version_id: VERSION_ID, estimate_item_id: ESTIMATE_ITEM_ID, decision: "keep_dpgf",
    });

    expect(mock.state.reviewDecisions[0]?.review_reference).toBe(
      buildTakeoffDpgfReviewReference({
        sourceFileName: null,
        sourcePage: 12,
        position: 1,
        title: "Faux plafond acoustique",
        unit: "m2",
      })
    );
  });
});
