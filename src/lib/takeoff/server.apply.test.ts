import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/item-bulk-server", () => ({
  assertDraftStatus: vi.fn(),
  bulkUpdateEstimateItems: vi.fn(),
}));

vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: vi.fn(),
}));

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(),
}));

vi.mock("@/lib/takeoff/feature-flags", () => ({
  assertTakeoffEnabled: vi.fn(),
  getTakeoffLowConfidenceThresholdForTenant: vi.fn(),
}));

// The rules' recomputation (TI-664) has its own SQL checks and journey; these cases count this client's RPC calls.
vi.mock("@/lib/takeoff/rules/recompute-server", () => ({ recomputeTakeoffRulesQuietly: vi.fn() }));

import { bulkUpdateEstimateItems } from "@/lib/estimates/item-bulk-server";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  assertTakeoffEnabled,
  getTakeoffLowConfidenceThresholdForTenant,
} from "@/lib/takeoff/feature-flags";
import { applyTakeoffJob } from "@/lib/takeoff/server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const JOB_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const SECTION_ID = "55555555-5555-4555-8555-555555555555";
const CREATED_ITEM_ID = "77777777-7777-4777-8777-777777777777";
const TAKEOFF_ITEM_ID_1 = "88888888-8888-4888-8888-888888888888";
const VERSION_UPDATED_AT = "2026-02-25T12:00:00.000Z";

type StoredTakeoffJob = {
  id: string;
  estimate_version_id: string;
  tenant_id: string;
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

type SupabaseMockOptions = {
  atomicRpcMissing?: boolean;
  jobStatus?: string;
  jobLevel?: string;
  takeoffItems?: StoredTakeoffItem[];
  mappingRules?: Array<{
    id: string;
    name: string;
    match_pattern: string;
    match_type: "exact" | "contains" | "regex";
    action: "rename" | "set_price" | "set_category" | "apply_assembly" | "skip";
    action_params: Record<string, unknown>;
    priority: number;
    is_active: boolean;
    created_at: string;
  }>;
  rpcError?: {
    code?: string;
    message?: string;
    details?: string | null;
    hint?: string | null;
  };
  auditError?: {
    code?: string;
    message?: string;
    details?: string | null;
    hint?: string | null;
  };
};

function baseJob(overrides: Partial<StoredTakeoffJob> = {}): StoredTakeoffJob {
  return {
    id: JOB_ID,
    estimate_version_id: VERSION_ID,
    tenant_id: TENANT_ID,
    status: "completed",
    level: "A",
    source_file_name: "niveau-a.csv",
    source_file_type: "text/csv",
    source_file_size_bytes: 1024,
    source_file_path: `${TENANT_ID}/${JOB_ID}/source.csv`,
    prompt_version: "takeoff-a-v2",
    schema_version: "v1",
    model: "gemini-3-flash-preview",
    thinking_level: "high",
    media_resolution: null,
    retry_count: 0,
    next_retry_at: null,
    last_error_at: null,
    token_count: 120,
    cost_cents: 4,
    duration_ms: 5000,
    started_at: "2026-02-25T11:59:00.000Z",
    completed_at: "2026-02-25T12:00:00.000Z",
    error_code: null,
    error_message: null,
    created_at: "2026-02-25T11:58:00.000Z",
    updated_at: "2026-02-25T12:00:00.000Z",
    created_by: USER_ID,
    ...overrides,
  };
}

function baseTakeoffItem(overrides: Partial<StoredTakeoffItem> = {}): StoredTakeoffItem {
  return {
    id: TAKEOFF_ITEM_ID_1,
    designation: "Tube PVC 100",
    quantity: 12,
    unit: "ml",
    confidence: 0.9,
    evidence: "Repère A3 sur le plan",
    source_file_name: "niveau-a.csv",
    source_page: 1,
    metadata: {},
    is_excluded: false,
    exclusion_reason: null,
    is_verified: false,
    verified_at: null,
    verified_by: null,
    created_at: "2026-02-25T11:58:00.000Z",
    updated_at: "2026-02-25T11:58:00.000Z",
    ...overrides,
  };
}

function createSupabaseMock(options: SupabaseMockOptions = {}) {
  const state = {
    job: baseJob({
      status: options.jobStatus ?? "completed",
      level: options.jobLevel ?? "A",
    }),
    auditActions: [] as string[],
    takeoffItems:
      options.takeoffItems?.map((item) => ({ ...item })) ?? [baseTakeoffItem()],
    takeoffItemUpdateAppliedCount: 0,
    mappingRules: options.mappingRules ?? [],
  };

  const applyRpc = vi.fn(async (fn: string, args: Record<string, unknown>) => {
    expect(args.p_job_id).toBe(JOB_ID);
    if (fn === "apply_takeoff_job_with_page_decisions" && options.atomicRpcMissing) {
      return {
        data: null,
        error: {
          code: "PGRST202",
          message:
            "Could not find the function public.apply_takeoff_job_with_page_decisions",
        },
      };
    }
    if (fn !== "apply_takeoff_job_with_page_decisions") {
      throw new Error(`Unexpected rpc function: ${fn}`);
    }

    if (options.rpcError) {
      return {
        data: null,
        error: options.rpcError,
      };
    }

    state.job = {
      ...state.job,
      status: "applied",
      updated_at: "2026-02-25T12:01:00.000Z",
    };

    return {
      data: {
        scope: "section",
        created_count: 1,
        updated_count: 0,
        ignored_count: 0,
        created_ids: [CREATED_ITEM_ID],
        item_links: [],
      },
      error: null,
    };
  });

  const supabase = {
    __state: state,
    from: vi.fn((table: string) => {
      if (table === "takeoff_jobs") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              maybeSingle: vi.fn(async () => {
                const matchesTenant =
                  !filters.tenant_id || filters.tenant_id === state.job.tenant_id;
                const matchesId = !filters.id || filters.id === state.job.id;

                if (!matchesTenant || !matchesId) {
                  return { data: null, error: null };
                }

                return { data: { ...state.job }, error: null };
              }),
            };

            return builder;
          }),
        };
      }

      if (table === "estimate_versions") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, string> = {};
            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              maybeSingle: vi.fn(async () => {
                const matchesTenant = filters.tenant_id === TENANT_ID;
                const matchesVersion = filters.id === VERSION_ID;

                if (!matchesTenant || !matchesVersion) {
                  return { data: null, error: null };
                }

                return {
                  data: {
                    id: VERSION_ID,
                    updated_at: VERSION_UPDATED_AT,
                  },
                  error: null,
                };
              }),
            };

            return builder;
          }),
        };
      }

      if (table === "estimate_items") {
        return {
          select: vi.fn(() => {
            const builder = {
              eq: vi.fn(() => builder),
              limit: vi.fn(() => builder),
              maybeSingle: vi.fn(async () => ({ data: null, error: null })),
            };
            return builder;
          }),
        };
      }

      if (table === "takeoff_items") {
        return {
          select: vi.fn((_columns?: string, opts?: { count?: "exact" }) => {
            const filters: Record<string, string> = {};
            const getScopedItems = () => {
              const matchesTenant = !filters.tenant_id || filters.tenant_id === TENANT_ID;
              const matchesJob = !filters.job_id || filters.job_id === JOB_ID;
              return matchesTenant && matchesJob ? state.takeoffItems : [];
            };
            const builder = {
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                return builder;
              }),
              order: vi.fn(() => builder),
              range: vi.fn(async (start: number, end: number) => {
                const scoped = getScopedItems();

                return {
                  data: scoped.slice(start, end + 1).map((item) => ({ ...item })),
                  count: opts?.count === "exact" ? scoped.length : null,
                  error: null,
                };
              }),
              then: (
                resolve: (value: {
                  data: StoredTakeoffItem[];
                  count: number | null;
                  error: null;
                }) => unknown
              ) =>
                resolve({
                  data: getScopedItems().map((item) => ({ ...item })),
                  count: opts?.count === "exact" ? getScopedItems().length : null,
                  error: null,
                }),
            };

            return builder;
          }),
          update: vi.fn((payload: Record<string, unknown>) => {
            const filters: Record<string, string> = {};
            const builder = {
              data: null,
              error: null as null,
              eq: vi.fn((column: string, value: string) => {
                filters[column] = value;
                if (filters.id && filters.job_id && filters.tenant_id) {
                  state.takeoffItemUpdateAppliedCount += 1;
                  state.takeoffItems = state.takeoffItems.map((item) =>
                    item.id === filters.id
                      ? {
                          ...item,
                          ...payload,
                        }
                      : item
                  );
                }
                return builder;
              }),
            };
            return builder;
          }),
        };
      }

      if (table === "takeoff_mapping_rules") {
        return {
          select: vi.fn(() => {
            const filters: Record<string, unknown> = {};
            const builder = {
              eq: vi.fn((column: string, value: unknown) => {
                filters[column] = value;
                return builder;
              }),
              order: vi.fn(() => builder),
              // The active rules are read page by page (listActiveTakeoffMappingRules), the full list at once.
              range: vi.fn(async (start: number, end: number) => {
                const rows = served();
                return { data: rows.slice(start, end + 1), error: null, count: rows.length };
              }),
              then: (resolve: (value: { data: unknown[]; error: null }) => unknown) =>
                resolve({ data: served(), error: null }),
            };
            const served = () => state.mappingRules
              .filter((rule) => {
                if (filters.tenant_id && filters.tenant_id !== TENANT_ID) {
                  return false;
                }
                if (filters.is_active !== undefined) {
                  return rule.is_active === filters.is_active;
                }
                return true;
              })
              .map((rule) => ({
                ...rule,
                tenant_id: TENANT_ID,
                created_by: USER_ID,
                updated_at: rule.created_at,
              }));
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

            const error =
              payload.action === "takeoff.apply.override"
                ? options.auditError ?? null
                : null;
            return { data: null, error };
          }),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
    applyRpc,
    rpc: vi.fn((fn: string, args: Record<string, unknown>, options?: { count?: "exact" }) => {
      if (fn !== "read_takeoff_apply_items") return applyRpc(fn, args);
      const rows = args.p_tenant_id === TENANT_ID && args.p_job_id === JOB_ID ? state.takeoffItems : [];
      const builder = {
        select: () => builder,
        order: () => builder,
        range: (start: number, end: number) => Promise.resolve({
          data: rows.slice(start, end + 1), count: options?.count === "exact" ? rows.length : null, error: null,
        }),
      };
      return builder;
    }),
  };

  vi.mocked(createServiceRoleClient).mockReturnValue(supabase as never);
  return supabase;
}

describe("applyTakeoffJob", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
    vi.mocked(getTakeoffLowConfidenceThresholdForTenant).mockResolvedValue(0.5);
  });

  it("fails closed when the atomic RPC is absent", async () => {
    const supabase = createSupabaseMock({ atomicRpcMissing: true });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);
    vi.mocked(bulkUpdateEstimateItems).mockResolvedValue({
      updated_count: 0,
      version: {
        id: VERSION_ID,
        updated_at: VERSION_UPDATED_AT,
      },
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
      })
    ).rejects.toMatchObject({
      status: 503,
      retryable: true,
      details: {
        guard: "atomic_apply_unavailable",
      },
    });

    // TI-682 lot D: the application and its page decisions (none here) in one call.
    expect(supabase.applyRpc).toHaveBeenCalledTimes(1);
    expect(supabase.applyRpc).toHaveBeenCalledWith(
      "apply_takeoff_job_with_page_decisions",
      expect.any(Object)
    );
    expect(supabase.__state.job.status).toBe("completed");
  });

  // Métré M2 v0.1 : les refus nommés de l'écrivain v3 arrivent à l'opérateur avec leur cause.
  const unresolvedUnitItem = (index: number) => ({
    takeoff_item_id: `00000000-0000-4000-8000-00000000000${index}`,
    designation: `Tube acier ${index}`,
    unit: "barre",
  });

  it.each([
    {
      name: "an unknown unit names its items and keeps the job reviewable",
      rpcError: {
        code: "22023",
        message: "TAKEOFF_V3_UNIT_UNRESOLVED",
        details: JSON.stringify({ items: [unresolvedUnitItem(1), { ...unresolvedUnitItem(2), unit: null }] }),
      },
      expected: {
        status: 422,
        code: "VALIDATION_ERROR",
        retryable: false,
        message:
          "Unité inconnue du devis moteur 3 pour « Tube acier 1 » (barre), « Tube acier 2 » (sans unité). Corrigez l’unité dans la revue (par exemple ml, m2, u, ens ou PM) ou excluez l’item, puis appliquez à nouveau.",
        details: {
          guard: "v3_unit_unresolved",
          items: [unresolvedUnitItem(1), { ...unresolvedUnitItem(2), unit: null }],
        },
      },
    },
    {
      name: "a long list of unknown units names five items and counts the others",
      rpcError: {
        code: "22023",
        message: "TAKEOFF_V3_UNIT_UNRESOLVED",
        details: JSON.stringify({ items: [1, 2, 3, 4, 5, 6, 7].map(unresolvedUnitItem) }),
      },
      expected: {
        status: 422,
        message: expect.stringMatching(/« Tube acier 5 » \(barre\) et 2 autres\. Corrigez/),
      },
    },
    {
      name: "an unreadable unit detail still gives the action to take",
      rpcError: { code: "22023", message: "TAKEOFF_V3_UNIT_UNRESOLVED", details: "not json" },
      expected: {
        status: 422,
        message: expect.stringMatching(/^Une unité du métré est inconnue du devis moteur 3\. Corrigez l’unité/),
        details: { guard: "v3_unit_unresolved", items: [] },
      },
    },
    {
      name: "a target that is no longer a draft is a named conflict",
      rpcError: { code: "P0001", message: "TAKEOFF_TARGET_VERSION_DRAFT_REQUIRED" },
      expected: {
        status: 409,
        code: "CONFLICT",
        retryable: false,
        details: { guard: "target_version_draft_required" },
      },
    },
    {
      name: "an assembly component with hours but no quantity is named",
      rpcError: { code: "22023", message: "ESTIMATE_V3_ASSEMBLY_HOURS_WITHOUT_QUANTITY", details: "Pose collecteur" },
      expected: {
        status: 422,
        code: "VALIDATION_ERROR",
        message: expect.stringContaining("Le composant « Pose collecteur » porte des heures sans quantité par défaut"),
        details: {
          guard: "v3_entry_refusal",
          refusal: "ESTIMATE_V3_ASSEMBLY_HOURS_WITHOUT_QUANTITY",
          title: "Pose collecteur",
        },
      },
    },
    {
      name: "a database without the v3 writer asks to retry after the update",
      rpcError: { code: "0A000", message: "ESTIMATE_V3_WRITER_NOT_SUPPORTED" },
      expected: {
        status: 503,
        code: "INTERNAL_ERROR",
        retryable: true,
        details: { guard: "v3_apply_unavailable" },
      },
    },
    {
      name: "an unreadable quantity or price is named, nothing to retry",
      rpcError: { code: "22023", message: "ESTIMATE_V3_INPUT_INVALID" },
      expected: {
        status: 422,
        code: "VALIDATION_ERROR",
        retryable: false,
        message: expect.stringContaining("ne peut pas être chiffré par le devis moteur 3"),
        details: { guard: "v3_input_invalid" },
      },
    },
    {
      name: "an amount beyond the limit is named",
      rpcError: { code: "22003", message: "ESTIMATE_AMOUNT_OVERFLOW" },
      expected: {
        status: 422,
        code: "VALIDATION_ERROR",
        retryable: false,
        details: { guard: "v3_amount_overflow" },
      },
    },
    {
      name: "a v3 projection mismatch is an internal error, not a retry",
      rpcError: { code: "22023", message: "ESTIMATE_V3_PROJECTION_MISMATCH" },
      expected: {
        status: 500,
        code: "INTERNAL_ERROR",
        retryable: false,
        details: { guard: "v3_projection_mismatch" },
      },
    },
    {
      name: "a statement timeout asks to retry",
      rpcError: { code: "57014", message: "canceling statement due to statement timeout" },
      expected: {
        status: 503,
        code: "INTERNAL_ERROR",
        retryable: true,
        details: { guard: "statement_timeout" },
      },
    },
  ])("maps the v3 writer refusal: $name", async ({ rpcError, expected }) => {
    const supabase = createSupabaseMock({ rpcError });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
      })
    ).rejects.toMatchObject(expected);

    expect(supabase.__state.job.status).toBe("completed");
    expect(supabase.__state.auditActions).toEqual([
      "takeoff.apply.started",
      "takeoff.apply.failed",
    ]);
  });

  it("turns an expired DPGF authorization into an actionable retry", async () => {
    const supabase = createSupabaseMock({
      rpcError: {
        code: "42501",
        message: "TAKEOFF_DPGF_APPLY_AUTHORIZATION_INVALID",
      },
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);
    vi.mocked(bulkUpdateEstimateItems).mockResolvedValue({
      updated_count: 0,
      version: {
        id: VERSION_ID,
        updated_at: VERSION_UPDATED_AT,
      },
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
      })
    ).rejects.toMatchObject({
      status: 422,
      code: "TAKEOFF_APPLY_GUARD_FAILED",
      retryable: true,
      details: {
        guard: "dpgf_authorization",
      },
    });
  });

  it("does not patch takeoff items outside the atomic RPC when apply fails", async () => {
    const assemblyId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const supabase = createSupabaseMock({
      mappingRules: [
        {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          name: "Ouvrage cloisons",
          match_pattern: "tube pvc",
          match_type: "contains",
          action: "apply_assembly",
          action_params: {
            assembly_id: assemblyId,
          },
          priority: 1,
          is_active: true,
          created_at: "2026-02-25T09:00:00.000Z",
        },
      ],
      rpcError: {
        code: "P0001",
        message: "APPLY_CONFLICT",
        details: "already applied",
        hint: null,
      },
    });

    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);
    vi.mocked(bulkUpdateEstimateItems).mockResolvedValue({
      updated_count: 0,
      version: {
        id: VERSION_ID,
        updated_at: VERSION_UPDATED_AT,
      },
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
      })
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
    });

    expect(supabase.__state.takeoffItems[0]).toMatchObject({
      id: TAKEOFF_ITEM_ID_1,
      designation: "Tube PVC 100",
      is_excluded: false,
      exclusion_reason: null,
    });
    expect(supabase.__state.takeoffItemUpdateAppliedCount).toBe(0);
    expect(supabase.__state.auditActions).toEqual([
      "takeoff.apply.started",
      "takeoff.apply.failed",
    ]);
  });

  // TI-686 D10: the override names each blocked line with its coded reason (forced_items); an engineer is refused.
  it("blocks non-admin override attempts for level C guard failures", async () => {
    const supabase = createSupabaseMock({
      jobLevel: "C",
      takeoffItems: [
        baseTakeoffItem({
          id: TAKEOFF_ITEM_ID_1,
          confidence: 0.2,
          evidence: null,
          is_verified: false,
        }),
      ],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "site_manager",
    } as never);
    vi.mocked(bulkUpdateEstimateItems).mockResolvedValue({
      updated_count: 0,
      version: {
        id: VERSION_ID,
        updated_at: VERSION_UPDATED_AT,
      },
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
        override: true,
        forced_justifications: ["Validation manuelle exceptionnelle"],
        forced_items: [{ item_id: TAKEOFF_ITEM_ID_1, reason_code: "additional_evidence", justification_index: 0 }],
      })
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(supabase.applyRpc).not.toHaveBeenCalled();
    expect(supabase.__state.auditActions).toEqual(["takeoff.apply.failed"]);
  });

  it("fails closed when the required admin override audit cannot be persisted", async () => {
    const supabase = createSupabaseMock({
      jobLevel: "C",
      takeoffItems: [
        baseTakeoffItem({
          id: TAKEOFF_ITEM_ID_1,
          confidence: 0.2,
          evidence: null,
          is_verified: false,
        }),
      ],
      auditError: {
        code: "42501",
        message: "new row violates row-level security policy",
      },
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);
    vi.mocked(bulkUpdateEstimateItems).mockResolvedValue({
      updated_count: 0,
      version: {
        id: VERSION_ID,
        updated_at: VERSION_UPDATED_AT,
      },
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
        override: true,
        forced_justifications: ["Validation manuelle exceptionnelle"],
        forced_items: [{ item_id: TAKEOFF_ITEM_ID_1, reason_code: "additional_evidence", justification_index: 0 }],
      })
    ).rejects.toMatchObject({
      status: 403,
    });

    expect(supabase.applyRpc).not.toHaveBeenCalled();
  });

  it("keeps a tenant confidence threshold advisory while applying level C quantities", async () => {
    const supabase = createSupabaseMock({
      jobLevel: "C",
      takeoffItems: [
        baseTakeoffItem({
          id: TAKEOFF_ITEM_ID_1,
          confidence: 0.6,
          is_verified: false,
        }),
      ],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);
    vi.mocked(getTakeoffLowConfidenceThresholdForTenant).mockResolvedValue(0.7);
    vi.mocked(bulkUpdateEstimateItems).mockResolvedValue({
      updated_count: 0,
      version: {
        id: VERSION_ID,
        updated_at: VERSION_UPDATED_AT,
      },
    } as never);

    await applyTakeoffJob(JOB_ID, { strategy: "merge", target_section_id: SECTION_ID });
    expect(getTakeoffLowConfidenceThresholdForTenant).toHaveBeenCalled();
    expect(supabase.applyRpc).toHaveBeenCalled();
  });

  it("blocks a high-confidence level C item when its localized proof is missing", async () => {
    const supabase = createSupabaseMock({
      jobLevel: "C",
      takeoffItems: [
        baseTakeoffItem({
          confidence: 0.95,
          evidence: null,
          source_page: null,
          is_verified: true,
        }),
      ],
    });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase,
      userId: USER_ID,
      tenantId: TENANT_ID,
      tenantRole: "admin",
    } as never);

    await expect(
      applyTakeoffJob(JOB_ID, {
        strategy: "merge",
        target_section_id: SECTION_ID,
      })
    ).rejects.toMatchObject({
      status: 422,
      code: "TAKEOFF_APPLY_GUARD_FAILED",
      details: {
        blocked_items: [
          expect.objectContaining({
            item_id: TAKEOFF_ITEM_ID_1,
            reasons: ["missing_evidence", "missing_source_page"],
          }),
        ],
      },
    });

    expect(supabase.applyRpc).not.toHaveBeenCalled();
  });
});
