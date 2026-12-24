import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/supplier-comparison-server", () => ({
  suggestEstimateCataloguePrices: vi.fn(),
}));

vi.mock("@/lib/estimates/item-update-server", () => ({
  updateItemThroughBatch: vi.fn(),
}));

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

import { suggestEstimateCataloguePrices } from "@/lib/estimates/supplier-comparison-server";
import { updateItemThroughBatch } from "@/lib/estimates/item-update-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { ApiError } from "@/lib/http/api-response";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { requestTakeoffPriceSuggestion, reviewTakeoffPriceSuggestion } from "@/lib/takeoff/server";
import { listAccessibleTakeoffJobsForVersion } from "@/lib/takeoff/version-links";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const JOB_ID = "44444444-4444-4444-8444-444444444444";
const LINE_ID = "55555555-5555-4555-8555-555555555555";
const VERSION_UPDATED_AT = "2026-03-06T09:00:00.000Z";
const PROJECT_ID = "66666666-6666-4666-8666-666666666666";
const HISTORY_LINE_ID = "77777777-7777-4777-8777-777777777777";
const OTHER_VERSION_ID = "88888888-8888-4888-8888-888888888888";
const UNRELATED_HISTORY_LINE_ID = "99999999-9999-4999-8999-999999999998";

type EstimateItemRow = {
  id: string;
  tenant_id: string;
  version_id: string;
  position: number;
  title: string;
  description: string | null;
  quantity: number | null;
  selected_supplier_price_id: string | null;
  source_file_name: string | null;
  source_page: number | null;
  source_provider: string | null;
  item_type: "section" | "line";
  unit: string | null;
  category_id: string | null;
  unit_price_ht_cents: number | null;
  updated_at: string;
};

type SuggestionRow = {
  id: string;
  created_at: string;
  updated_at: string;
  tenant_id: string;
  project_id: string;
  version_id: string;
  takeoff_job_id: string;
  estimate_item_id: string;
  requested_by: string | null;
  reviewed_by: string | null;
  snapshot_fingerprint: string;
  status: string;
  current_price_cents: number | null;
  low_cents: number;
  target_cents: number;
  high_cents: number;
  confidence_score: number | null;
  confidence_label: string;
  candidate_count: number;
  outlier_count: number;
  justification: string;
  factors_json: unknown;
  summary_json: unknown;
  selected_action: string | null;
  selected_price_cents: number | null;
  review_note: string | null;
  reviewed_at: string | null;
  superseded_at: string | null;
  superseded_by_suggestion_id: string | null;
};

type SuggestionSourceRow = {
  id: string;
  created_at: string;
  tenant_id: string;
  project_id: string;
  version_id: string;
  takeoff_job_id: string;
  estimate_item_id: string;
  suggestion_id: string;
  source_kind: string;
  kind: string;
  label: string;
  source_ref: string;
  price_cents: number;
  freshness_label: string | null;
  confidence_score: number | null;
  rank: number;
  is_outlier: boolean;
  source_record_table: string | null;
  source_record_id: string | null;
  metadata_json: Record<string, unknown>;
};

function buildThenableSelectBuilder<T>(getRows: () => T[]) {
  const filters: Record<string, string> = {};
  const inFilters: Record<string, string[]> = {};
  const nullFilters = new Map<string, unknown>();
  let limitValue: number | null = null;

  const builder = {
    eq: vi.fn((column: unknown, value: unknown) => {
      filters[String(column)] = String(value);
      return builder;
    }),
    in: vi.fn((column: unknown, values: unknown) => {
      inFilters[String(column)] = Array.isArray(values)
        ? values.map((value) => String(value))
        : [];
      return builder;
    }),
    is: vi.fn((column: unknown, value: unknown) => {
      nullFilters.set(String(column), value);
      return builder;
    }),
    order: vi.fn(() => builder),
    limit: vi.fn((value: number) => {
      limitValue = value;
      return builder;
    }),
    single: vi.fn(() => builder.maybeSingle()),
    maybeSingle: vi.fn(async () => {
      let rows = getRows().filter((row) => {
        const record = row as Record<string, unknown>;
        for (const [column, value] of Object.entries(filters)) {
          if (String(record[column]) !== value) {
            return false;
          }
        }
        for (const [column, values] of Object.entries(inFilters)) {
          if (!values.includes(String(record[column]))) {
            return false;
          }
        }
        for (const [column, value] of nullFilters.entries()) {
          if (value === null && record[column] !== null) {
            return false;
          }
        }
        return true;
      });

      if (typeof limitValue === "number") {
        rows = rows.slice(0, limitValue);
      }

      return {
        data: rows[0] ?? null,
        error: null,
      };
    }),
    then: (
      resolve: (value: { data: T[]; error: null; count?: number | null }) => unknown
    ) => {
      let rows = getRows().filter((row) => {
        const record = row as Record<string, unknown>;
        for (const [column, value] of Object.entries(filters)) {
          if (String(record[column]) !== value) {
            return false;
          }
        }
        for (const [column, values] of Object.entries(inFilters)) {
          if (!values.includes(String(record[column]))) {
            return false;
          }
        }
        for (const [column, value] of nullFilters.entries()) {
          if (value === null && record[column] !== null) {
            return false;
          }
        }
        return true;
      });

      if (typeof limitValue === "number") {
        rows = rows.slice(0, limitValue);
      }

      return Promise.resolve(resolve({ data: rows, error: null, count: rows.length }));
    },
  };

  return builder;
}

function createSupabaseMock(input: { failSuggestionInsertAt?: number } = {}) {
  const state: {
    estimateItems: EstimateItemRow[];
    suggestions: SuggestionRow[];
    suggestionSources: SuggestionSourceRow[];
    failedInsertSupersededIds: string[];
    beforeSuggestionUpdate?: () => void;
  } = {
    estimateItems: [
      {
        id: LINE_ID,
        tenant_id: TENANT_ID,
        version_id: VERSION_ID,
        position: 1,
        title: "Faux plafond acoustique",
        description: "Zone reservee",
        quantity: 100,
        selected_supplier_price_id: null,
        source_file_name: "dpgf.xlsx",
        source_page: 12,
        source_provider: "dpgf",
        item_type: "line",
        unit: "m2",
        category_id: "99999999-9999-4999-8999-999999999999",
        unit_price_ht_cents: 1200,
        updated_at: "2026-03-06T10:00:00.000Z",
      },
      {
        id: HISTORY_LINE_ID,
        tenant_id: TENANT_ID,
        version_id: OTHER_VERSION_ID,
        position: 2,
        title: "Faux plafond acoustique",
        description: "Historique chantier similaire",
        quantity: 95,
        selected_supplier_price_id: null,
        source_file_name: null,
        source_page: null,
        source_provider: "manual",
        item_type: "line",
        unit: "m2",
        category_id: "99999999-9999-4999-8999-999999999999",
        unit_price_ht_cents: 1230,
        updated_at: "2026-02-10T10:00:00.000Z",
      },
    ],
    suggestions: [],
    suggestionSources: [],
    failedInsertSupersededIds: [],
  };

  let suggestionSequence = 0;
  let sourceSequence = 0;

  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "estimate_items") {
        return {
          select: vi.fn(() =>
            buildThenableSelectBuilder(() =>
              state.estimateItems.slice().sort((left, right) => {
                return right.updated_at.localeCompare(left.updated_at);
              })
            )
          ),
        };
      }

      if (table === "estimate_versions") {
        return {
          select: vi.fn(() =>
            buildThenableSelectBuilder(() => [
              {
                id: VERSION_ID,
                project_id: PROJECT_ID,
                version_number: 3,
                tenant_id: TENANT_ID,
                updated_at: VERSION_UPDATED_AT,
              },
              {
                id: OTHER_VERSION_ID,
                project_id: PROJECT_ID,
                version_number: 2,
                tenant_id: TENANT_ID,
              },
            ])
          ),
        };
      }

      if (table === "takeoff_price_suggestions") {
        return {
          select: vi.fn(() =>
            buildThenableSelectBuilder(() => state.suggestions.slice())
          ),
          insert: vi.fn((payload: Record<string, unknown>) => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => {
                suggestionSequence += 1;
                if (suggestionSequence === input.failSuggestionInsertAt) {
                  state.failedInsertSupersededIds = state.suggestions
                    .filter((suggestion) => suggestion.superseded_at !== null)
                    .map((suggestion) => suggestion.id);
                  return {
                    data: null,
                    error: { code: "XX000", message: "Snapshot insertion failed" },
                  };
                }
                const now = `2026-03-06T10:0${suggestionSequence}:00.000Z`;
                const row: SuggestionRow = {
                  id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa${suggestionSequence}`,
                  created_at: now,
                  updated_at: now,
                  tenant_id: String(payload.tenant_id),
                  project_id: String(payload.project_id),
                  version_id: String(payload.version_id),
                  takeoff_job_id: String(payload.takeoff_job_id),
                  estimate_item_id: String(payload.estimate_item_id),
                  requested_by:
                    typeof payload.requested_by === "string"
                      ? payload.requested_by
                      : null,
                  reviewed_by: null,
                  snapshot_fingerprint: String(payload.snapshot_fingerprint),
                  status: String(payload.status),
                  current_price_cents:
                    typeof payload.current_price_cents === "number"
                      ? payload.current_price_cents
                      : null,
                  low_cents: Number(payload.low_cents),
                  target_cents: Number(payload.target_cents),
                  high_cents: Number(payload.high_cents),
                  confidence_score:
                    typeof payload.confidence_score === "number"
                      ? payload.confidence_score
                      : null,
                  confidence_label: String(payload.confidence_label),
                  candidate_count: Number(payload.candidate_count),
                  outlier_count: Number(payload.outlier_count),
                  justification: String(payload.justification),
                  factors_json: payload.factors_json ?? [],
                  summary_json: payload.summary_json ?? {},
                  selected_action: null,
                  selected_price_cents: null,
                  review_note: null,
                  reviewed_at: null,
                  superseded_at: null,
                  superseded_by_suggestion_id: null,
                };
                state.suggestions.push(row);

                return {
                  data: row,
                  error: null,
                };
              }),
            })),
          })),
          update: vi.fn((payload: Record<string, unknown>) => {
            state.beforeSuggestionUpdate?.();
            const filters: Record<string, string> = {};
            const builder = {
              eq: vi.fn((column: unknown, value: unknown) => {
                filters[String(column)] = String(value);
                return builder;
              }),
              select: vi.fn(() => ({
                maybeSingle: vi.fn(async () => {
                  const row = state.suggestions.find((entry) => {
                    return Object.entries(filters).every(([column, value]) => {
                      return String((entry as Record<string, unknown>)[column]) === value;
                    });
                  });
                  if (!row) {
                    return {
                      data: null,
                      error: null,
                    };
                  }

                  Object.assign(row, payload, {
                    updated_at: "2026-03-06T10:05:00.000Z",
                  });

                  return {
                    data: row,
                    error: null,
                  };
                }),
              })),
              then: (
                resolve: (value: { data: SuggestionRow[]; error: null }) => unknown
              ) => {
                state.suggestions = state.suggestions.map((entry) => {
                  const matches = Object.entries(filters).every(([column, value]) => {
                    return String((entry as Record<string, unknown>)[column]) === value;
                  });
                  if (!matches) return entry;
                  return {
                    ...entry,
                    ...payload,
                    updated_at: "2026-03-06T10:04:00.000Z",
                  };
                });
                return Promise.resolve(resolve({ data: state.suggestions, error: null }));
              },
            };

            return builder;
          }),
        };
      }

      if (table === "takeoff_price_suggestion_sources") {
        return {
          select: vi.fn(() =>
            buildThenableSelectBuilder(() =>
              state.suggestionSources.slice().sort((left, right) => left.rank - right.rank)
            )
          ),
          insert: vi.fn(async (payload: Array<Record<string, unknown>>) => {
            state.suggestionSources.push(
              ...payload.map((entry) => {
                sourceSequence += 1;
                const parentSuggestion = state.suggestions.find(
                  (suggestion) => suggestion.id === entry.suggestion_id
                );

                return {
                  id: `bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb${sourceSequence}`,
                  created_at: `2026-03-06T10:0${sourceSequence}:30.000Z`,
                  tenant_id: parentSuggestion?.tenant_id ?? TENANT_ID,
                  project_id: parentSuggestion?.project_id ?? PROJECT_ID,
                  version_id: parentSuggestion?.version_id ?? VERSION_ID,
                  takeoff_job_id: parentSuggestion?.takeoff_job_id ?? JOB_ID,
                  estimate_item_id: parentSuggestion?.estimate_item_id ?? LINE_ID,
                  suggestion_id: String(entry.suggestion_id),
                  source_kind: String(entry.source_kind),
                  kind: String(entry.kind),
                  label: String(entry.label),
                  source_ref: String(entry.source_ref),
                  price_cents: Number(entry.price_cents),
                  freshness_label:
                    typeof entry.freshness_label === "string"
                      ? entry.freshness_label
                      : null,
                  confidence_score:
                    typeof entry.confidence_score === "number"
                      ? entry.confidence_score
                      : null,
                  rank: Number(entry.rank),
                  is_outlier: Boolean(entry.is_outlier),
                  source_record_table:
                    typeof entry.source_record_table === "string"
                      ? entry.source_record_table
                      : null,
                  source_record_id:
                    typeof entry.source_record_id === "string"
                      ? entry.source_record_id
                      : null,
                  metadata_json:
                    entry.metadata_json &&
                    typeof entry.metadata_json === "object" &&
                    !Array.isArray(entry.metadata_json)
                      ? (entry.metadata_json as Record<string, unknown>)
                      : {},
                } satisfies SuggestionSourceRow;
              })
            );

            return { error: null };
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
  };

  return {
    state,
    supabase: supabase as never,
  };
}

describe("takeoff price suggestion server helpers", () => {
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
        linked_from_version_id: OTHER_VERSION_ID,
        linked_from_version_number: 2,
        is_linked: true,
      },
    ]);
    vi.mocked(suggestEstimateCataloguePrices).mockResolvedValue({
      query: "Faux plafond acoustique Zone reservee",
      stale_price_days: 90,
      suggestions: [
        {
          supplier_price_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          product_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          product_designation: "Faux plafond acoustique",
          product_reference: "FP-01",
          supplier_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
          supplier_name: "Fournisseur A",
          supplier_reference: "SKU-PLAFOND",
          unit: "m2",
          unit_price_cents: 1180,
          adjusted_unit_price_cents: 1180,
          currency: "EUR",
          updated_at: "2026-02-20T10:00:00.000Z",
          is_stale: false,
          stale_days: 90,
          relevance_score: 0.82,
          has_material_index_adjustment: false,
          material_index_code: null,
          material_index_value: null,
          catalogue_url: null,
          alternatives: [],
        },
      ],
    } as never);
  });

  it("ignores unrelated same-project history rows when building the snapshot", async () => {
    const mock = createSupabaseMock();
    mock.state.estimateItems.push({
      id: UNRELATED_HISTORY_LINE_ID,
      tenant_id: TENANT_ID,
      version_id: OTHER_VERSION_ID,
      position: 3,
      title: "Peinture facade exterieure",
      description: "Ravalement lot facade",
      quantity: 40,
      selected_supplier_price_id: null,
      source_file_name: null,
      source_page: null,
      source_provider: "manual",
      item_type: "line",
      unit: "ml",
      category_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      unit_price_ht_cents: 9900,
      updated_at: "2026-02-09T10:00:00.000Z",
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const response = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });

    expect(
      response.suggestion.sources.map((source) => source.source_record_id)
    ).toContain(HISTORY_LINE_ID);
    expect(
      response.suggestion.sources.map((source) => source.source_record_id)
    ).not.toContain(UNRELATED_HISTORY_LINE_ID);
  });

  it("rejects a second review once the snapshot is no longer pending", async () => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);
    const created = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });
    vi.mocked(updateItemThroughBatch).mockResolvedValue({
      item: {
        id: LINE_ID,
        unit_price_ht_cents: created.suggestion.target_cents,
        updated_at: "2026-03-06T10:05:00.000Z",
      },
    } as never);

    await reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
      version_id: VERSION_ID,
      action: "apply_target",
      review_note: "Premiere revue validee.",
    });

    await expect(
      reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
        version_id: VERSION_ID,
        action: "reject",
        review_note: "Seconde revue concurrente.",
      })
    ).rejects.toMatchObject({
      status: 409,
    });

    expect(updateItemThroughBatch).toHaveBeenCalledTimes(1);
    expect(mock.state.suggestions[0]).toMatchObject({
      status: "applied",
      selected_action: "apply_target",
      review_note: "Premiere revue validee.",
    });
  });

  it("reports an invalid committed review response without retrying or undoing the mutation", async () => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const created = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID, estimate_item_id: LINE_ID,
    });
    vi.mocked(updateItemThroughBatch).mockResolvedValue({
      item: {
        id: LINE_ID,
        unit_price_ht_cents: created.suggestion.target_cents + 1,
        updated_at: "2026-03-06T10:05:00.000Z",
      },
    } as never);

    await expect(reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
      version_id: VERSION_ID, action: "apply_target", review_note: "Prix cible confirmé.",
    })).rejects.toMatchObject({
      status: 500, code: "INTERNAL_ERROR", retryable: false,
      details: { reason: "INVALID_PRICE_SUGGESTION_RESPONSE" },
    });

    expect(updateItemThroughBatch).toHaveBeenCalledTimes(1);
    expect(mock.state.suggestions[0]).toMatchObject({
      status: "applied", selected_action: "apply_target",
      selected_price_cents: created.suggestion.target_cents,
    });
  });

  it("creates a fresh pending snapshot when force_refresh is requested", async () => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);

    const created = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });

    await reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
      version_id: VERSION_ID,
      action: "reject",
      review_note: "Premiere revue cloturee.",
    });

    const refreshed = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
      force_refresh: true,
    });

    expect(refreshed.suggestion.suggestion_id).not.toBe(created.suggestion.suggestion_id);
    expect(refreshed.suggestion.status).toBe("pending");
    expect(mock.state.suggestions).toHaveLength(2);
    expect(mock.state.suggestions[0]).toMatchObject({
      id: created.suggestion.suggestion_id,
      superseded_by_suggestion_id: refreshed.suggestion.suggestion_id,
    });
    expect(mock.state.suggestions[0]?.superseded_at).not.toBeNull();
  });

  it("restores the previous suggestion after its estimate price update fails without a second line mutation", async () => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);
    const created = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });
    const previous = structuredClone(mock.state.suggestions[0]);
    const previousItems = structuredClone(mock.state.estimateItems);
    const previousSources = structuredClone(mock.state.suggestionSources);
    const refusal = new Error("Estimate version became read-only");
    vi.mocked(updateItemThroughBatch).mockImplementationOnce(async () => {
      expect(mock.state.suggestions[0]).toMatchObject({
        status: "applied",
        selected_action: "apply_target",
        selected_price_cents: created.suggestion.target_cents,
        review_note: "Valider le prix cible.",
        reviewed_by: USER_ID,
      });
      throw refusal;
    });

    await expect(reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
      version_id: VERSION_ID,
      action: "apply_target",
      review_note: "Valider le prix cible.",
    })).rejects.toBe(refusal);

    expect(updateItemThroughBatch).toHaveBeenCalledExactlyOnceWith({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      versionId: VERSION_ID,
      expectedUpdatedAt: VERSION_UPDATED_AT,
      id: LINE_ID,
      data: { unit_price_ht_cents: created.suggestion.target_cents },
    });
    // Compensation is a new write; only its technical update timestamp may change.
    expect(mock.state.suggestions).toEqual([{
      ...previous,
      updated_at: mock.state.suggestions[0].updated_at,
    }]);
    expect(mock.state.estimateItems).toEqual(previousItems);
    expect(mock.state.suggestionSources).toEqual(previousSources);
    const recovered = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });
    expect(recovered.suggestion).toMatchObject({
      suggestion_id: created.suggestion.suggestion_id,
      status: "pending",
      selected_action: null,
      selected_price_cents: null,
      review_note: null,
      reviewed_at: null,
      reviewed_by: null,
    });
  });

  it.each([
    { outcome: "written", linePrice: "target", kept: true },
    { outcome: "not written", linePrice: "current", kept: false },
  ] as const)("reads the line again when the outcome of the write is unknown: price $outcome", async ({ linePrice, kept }) => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const { suggestion } = await requestTakeoffPriceSuggestion(JOB_ID, { version_id: VERSION_ID, estimate_item_id: LINE_ID });
    expect(suggestion.target_cents).not.toBe(suggestion.current_price_cents);
    const unknown = new ApiError({ status: 503, code: "BATCH_OUTCOME_UNKNOWN", message: "Résultat à vérifier." });
    vi.mocked(updateItemThroughBatch).mockImplementationOnce(async () => {
      if (linePrice === "target") mock.state.estimateItems[0].unit_price_ht_cents = suggestion.target_cents;
      throw unknown;
    });
    const review = reviewTakeoffPriceSuggestion(JOB_ID, suggestion.suggestion_id, {
      version_id: VERSION_ID, action: "apply_target", review_note: "Prix cible retenu.",
    });
    if (kept) {
      await expect(review).resolves.toMatchObject({
        suggestion: { status: "applied", selected_price_cents: suggestion.target_cents },
        applied_item: { id: LINE_ID, unit_price_ht_cents: suggestion.target_cents },
      });
    } else await expect(review).rejects.toBe(unknown);
    expect(mock.state.suggestions[0].status).toBe(kept ? "applied" : "pending");
  });

  it("answers a conflict to the second of two people deciding at once", async () => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const { suggestion } = await requestTakeoffPriceSuggestion(JOB_ID, { version_id: VERSION_ID, estimate_item_id: LINE_ID });
    // The other decision lands between this one's read of the pending suggestion and its write.
    mock.state.beforeSuggestionUpdate = () => { mock.state.suggestions[0].status = "applied"; };
    await expect(reviewTakeoffPriceSuggestion(JOB_ID, suggestion.suggestion_id, {
      version_id: VERSION_ID, action: "reject", review_note: "Hors sujet.",
    })).rejects.toMatchObject({ status: 409, message: "La suggestion de prix cible n'est plus en attente de revue." });
    expect(mock.state.suggestions[0]).toMatchObject({ status: "applied", review_note: null });
  });

  it.each(["apply_low", "keep_current"] as const)("refuses %s once the price has been typed again, and leaves the suggestion pending", async (action) => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase, tenantId: TENANT_ID, userId: USER_ID, tenantRole: "admin",
    } as never);
    const created = await requestTakeoffPriceSuggestion(JOB_ID, { version_id: VERSION_ID, estimate_item_id: LINE_ID });
    mock.state.estimateItems[0].unit_price_ht_cents = 1900;

    await expect(reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
      version_id: VERSION_ID, action, review_note: "Décision prise sur l’ancien prix.",
    })).rejects.toMatchObject({
      status: 409, message: "Le prix de cette ligne a changé depuis cette suggestion. Recalculez-la avant de décider.",
    });

    expect(updateItemThroughBatch).not.toHaveBeenCalled();
    expect(mock.state.suggestions[0]).toMatchObject({ status: "pending", selected_action: null });
  });

  it("reactivates the previous snapshot when its replacement cannot be inserted", async () => {
    const mock = createSupabaseMock({ failSuggestionInsertAt: 2 });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);
    const created = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });
    const previous = structuredClone(mock.state.suggestions[0]);
    const previousSources = structuredClone(mock.state.suggestionSources);

    await expect(requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
      force_refresh: true,
    })).rejects.toMatchObject({ message: "Impossible de persister la suggestion de prix." });

    expect(mock.state.failedInsertSupersededIds).toEqual([created.suggestion.suggestion_id]);
    expect(mock.state.suggestions).toEqual([{
      ...previous,
      updated_at: mock.state.suggestions[0].updated_at,
    }]);
    expect(mock.state.suggestionSources).toEqual(previousSources);
    const recovered = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });
    expect(recovered.suggestion.suggestion_id).toBe(created.suggestion.suggestion_id);
    expect(recovered.suggestion.sources).toEqual(created.suggestion.sources);
    expect(mock.state.suggestions).toHaveLength(1);
    expect(updateItemThroughBatch).not.toHaveBeenCalled();
  });

  it.each([
    { action: "reject", status: "rejected", selectedPriceCents: null },
    { action: "keep_current", status: "kept_current", selectedPriceCents: 1200 },
  ] as const)("records $action without writing an estimate price", async ({ action, status, selectedPriceCents }) => {
    const mock = createSupabaseMock();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: mock.supabase,
      tenantId: TENANT_ID,
      userId: USER_ID,
      tenantRole: "admin",
    } as never);
    const created = await requestTakeoffPriceSuggestion(JOB_ID, {
      version_id: VERSION_ID,
      estimate_item_id: LINE_ID,
    });
    const previousItems = structuredClone(mock.state.estimateItems);

    const reviewed = await reviewTakeoffPriceSuggestion(JOB_ID, created.suggestion.suggestion_id, {
      version_id: VERSION_ID,
      action,
      review_note: "Décision humaine sans changement de prix.",
    });

    expect(reviewed.applied_item).toBeNull();
    expect(reviewed.suggestion).toMatchObject({
      suggestion_id: created.suggestion.suggestion_id,
      status,
      selected_action: action,
      selected_price_cents: selectedPriceCents,
      review_note: "Décision humaine sans changement de prix.",
      reviewed_by: USER_ID,
    });
    expect(mock.state.suggestions[0]).toMatchObject({
      status,
      selected_action: action,
      selected_price_cents: selectedPriceCents,
    });
    expect(mock.state.estimateItems).toEqual(previousItems);
    expect(updateItemThroughBatch).not.toHaveBeenCalled();
  });
});
