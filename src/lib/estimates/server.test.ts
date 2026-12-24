import { beforeEach, describe, expect, it, vi } from "vitest";

// Pagination faults are covered with the real SDK in read-all.test.ts.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


const { mockRequestHeadersGet } = vi.hoisted(() => ({
  mockRequestHeadersGet: vi.fn(),
}));
const mockServiceRoleRpc = vi.fn();

vi.mock("@/lib/supabase/service-role", () => {
  return {
    createServiceRoleClient: vi.fn(() => ({ rpc: mockServiceRoleRpc })),
  };
});

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(async () => ({
    get: mockRequestHeadersGet,
  })),
}));

import { bulkUpdateEstimateItems } from "@/lib/estimates/item-bulk-server";
import { createEstimateItem } from "@/lib/estimates/item-create-server";
import { computeAssemblyMetrics } from "@/lib/estimates/assembly-metrics";
import { getEstimateLinePriceSources } from "@/lib/estimates/kit-price-sources-server";
import { insertAssemblyIntoVersion } from "@/lib/estimates/assembly-insertion-server";
import { insertTemplateIntoVersion } from "@/lib/estimates/template-insertion-server";
import { patchEstimateVersion } from "@/lib/estimates/version-settings-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { ESTIMATE_DRAFT_LOCK_SESSION_HEADER } from "@/lib/estimates/lock-session";
import type { Database } from "@/types/database";

// Exercise the frozen future contract against the unchanged implementation.
const patchEstimateSettingsPrecode = patchEstimateVersion as unknown as (
  versionId: string,
  input: Parameters<typeof patchEstimateVersion>[1] & {
    expected_content_revision: number;
  },
  concurrencyToken?: string
) => Promise<{
  version: Database["public"]["Tables"]["estimate_versions"]["Row"];
  items: Database["public"]["Tables"]["estimate_items"]["Row"][];
}>;

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const ITEM_ID_1 = "55555555-5555-4555-8555-555555555555";
const ITEM_ID_2 = "66666666-6666-4666-8666-666666666666";
const PARENT_ID_1 = "12121212-1212-4121-8121-121212121212";
const OWNER_USER_ID = "77777777-7777-4777-8777-777777777777";
const CATEGORY_ID = "88888888-8888-4888-8888-888888888888";
const LABOR_ROLE_ID = "99999999-9999-4999-8999-999999999999";
const ASSEMBLY_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INSERTED_SECTION_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const INSERTED_LINE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TEMPLATE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const VERSION_UPDATED_AT = "2026-02-20T10:00:00.000Z";
const NEXT_VERSION_UPDATED_AT = "2026-02-20T10:00:01.000Z";
const LOCK_EXPIRES_AT = "2099-02-20T10:00:00.000Z";
const LOCK_SESSION_ID = "abababab-1111-4111-8111-abababababab";

mockRequestHeadersGet.mockImplementation((name: string) =>
  name === ESTIMATE_DRAFT_LOCK_SESSION_HEADER ? LOCK_SESSION_ID : null
);
const ROOT_SECTION_ID = "f0f0f0f0-f0f0-4f0f-8f0f-f0f0f0f0f0f0";

function createSupabaseMock(input: {
  rpcResult: {
    data: number | null;
    error:
      | {
          code: string;
          message: string;
          details: string | null;
          hint: string | null;
        }
      | null;
  };
  touchResult?: {
    data: Record<string, unknown> | null;
    error:
      | {
          code: string;
          message: string;
          details: string | null;
          hint: string | null;
        }
      | null;
  };
  recalculationLineItems?: Array<Record<string, unknown>>;
  auditLogInsertResult?: {
    data: unknown;
    error:
      | {
          code: string;
          message: string;
          details: string | null;
          hint: string | null;
        }
      | null;
  };
  draftLockUserId?: string | null;
  draftLockSessionId?: string | null;
  rejectExclusionsColumn?: boolean;
  calcEngineVersion?: 1 | 2 | 3;
}) {
  const tenantMembershipBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };

  tenantMembershipBuilder.eq.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.order.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.limit.mockResolvedValue({
    data: [
      {
        tenant_id: TENANT_ID,
        role: "engineer",
        is_default: true,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ],
    error: null,
  });

  const estimateVersionAccessBuilder = {
    eq: vi.fn(),
    single: vi.fn(),
    abortSignal: vi.fn(),
  };

  const estimateVersionAccessResponse = {
    data: {
      id: VERSION_ID,
      tenant_id: TENANT_ID,
      project_id: PROJECT_ID,
      status: "draft",
      title: null,
      exclusions: null,
      date_devis: "2026-02-20",
      validite_jours: 30,
      currency: "EUR",
      margin_multiplier: 1,
      margin_mode: "fixed",
      margin_bp: 0,
      discount_bp: 0,
      discount_mode: "simple",
      discount_steps: [],
      global_coefficient: 1,
      tax_rate_bp: 2000,
      contractor_role: "principal",
      rounding_mode: "none",
      rounding_step_cents: 1,
      rounding_adjustment_cents: 0,
      total_ht_cents: 0,
      total_tax_cents: 0,
      total_ttc_cents: 0,
      calc_engine_version: input.calcEngineVersion ?? 1,
      calc_snapshot_content_revision: null,
      calc_snapshot_context: null,
      snapshot_content_hash: null,
      updated_at: VERSION_UPDATED_AT,
      content_revision: 1,
      estimate_projects: {
        id: PROJECT_ID,
        tenant_id: TENANT_ID,
        user_id: USER_ID,
        name: "Project",
        reference: null,
        client_name: null,
        notes: null,
        is_archived: false,
      },
    },
    error: null,
  };
  const estimateVersionFenceBuilder = {
    single: vi.fn().mockResolvedValue(estimateVersionAccessResponse),
  };
  estimateVersionAccessBuilder.eq.mockReturnValue(estimateVersionAccessBuilder);
  estimateVersionAccessBuilder.single.mockResolvedValue(estimateVersionAccessResponse);
  estimateVersionAccessBuilder.abortSignal.mockReturnValue(estimateVersionFenceBuilder);

  const estimateVersionTokenBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue(
      input.touchResult ?? {
        data: {
          id: VERSION_ID,
          updated_at: NEXT_VERSION_UPDATED_AT,
        },
        error: null,
      }
    ),
  };
  estimateVersionTokenBuilder.eq.mockReturnValue(estimateVersionTokenBuilder);

  const estimateVersionUpdateSingle = vi.fn().mockResolvedValue(
    input.touchResult ?? {
      data: {
        id: VERSION_ID,
        updated_at: NEXT_VERSION_UPDATED_AT,
      },
      error: null,
    }
  );

  const estimateVersionUpdateSelect = {
    single: estimateVersionUpdateSingle,
  };

  const estimateVersionUpdateBuilder = {
    eq: vi.fn(),
    select: vi.fn(() => estimateVersionUpdateSelect),
  };

  const estimateVersionUpdate = vi.fn((payload: Record<string, unknown>) => {
    if (
      input.rejectExclusionsColumn &&
      Object.prototype.hasOwnProperty.call(payload, "exclusions")
    ) {
      estimateVersionUpdateSingle.mockResolvedValueOnce({
        data: null,
        error: {
          code: "PGRST204",
          message:
            "Could not find the 'exclusions' column of 'estimate_versions' in the schema cache",
          details: null,
          hint: null,
        },
      });
    }

    return estimateVersionUpdateBuilder;
  });

  estimateVersionUpdateBuilder.eq.mockReturnValue(estimateVersionUpdateBuilder);

  const recalculationItems: Array<Record<string, unknown>> = (input.recalculationLineItems ?? []).map(
    (item, index) => ({
      tenant_id: TENANT_ID,
      version_id: VERSION_ID,
      position: index + 1,
      parent_id: null,
      title: "Ligne de recalcul",
      labor_role_id: null,
      labor_role_atelier_id: null,
      labor_role_chantier_id: null,
      ...item,
    })
  );
  mockServiceRoleRpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name !== "save_estimate_settings_atomic") {
      throw new Error(`Unexpected settings RPC: ${name}`);
    }
    if (input.rejectExclusionsColumn) {
      return { data: null, error: { code: "PGRST204", message: "Missing exclusions column", details: null, hint: null } };
    }
    const projections = args.p_line_projections as Array<Record<string, unknown>>;
    return {
      data: {
        version: {
          ...estimateVersionAccessResponse.data,
          ...(args.p_settings_patch as Record<string, unknown>),
          ...(args.p_totals as Record<string, unknown>),
          updated_at: NEXT_VERSION_UPDATED_AT,
          content_revision: 2,
        },
        items: recalculationItems.map((item) => ({
          ...item,
          ...projections.find((projection) => projection.id === item.id),
        })),
      },
      error: null,
    };
  });
  const estimateItemsBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    abortSignal: vi.fn().mockReturnThis(),
    range: vi.fn((from: number, to: number) =>
      Promise.resolve({
        data: recalculationItems.slice(from, to + 1),
        count: recalculationItems.length,
        error: null,
      })
    ),
    then: (
      resolve: (value: {
        data: Array<Record<string, unknown>>;
        count: number;
        error: null;
      }) => unknown
    ) =>
      Promise.resolve({
        data: recalculationItems,
        count: recalculationItems.length,
        error: null,
      }).then(resolve),
  };
  estimateItemsBuilder.eq.mockReturnValue(estimateItemsBuilder);
  estimateItemsBuilder.order.mockReturnValue(estimateItemsBuilder);

  const emptyCalculationDependencyBuilder = {
    eq: vi.fn(),
    in: vi.fn(),
    order: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    then: (
      resolve: (value: { data: unknown[]; error: null }) => unknown
    ) => Promise.resolve({ data: [], error: null }).then(resolve),
  };
  emptyCalculationDependencyBuilder.eq.mockReturnValue(emptyCalculationDependencyBuilder);
  emptyCalculationDependencyBuilder.in.mockReturnValue(emptyCalculationDependencyBuilder);
  emptyCalculationDependencyBuilder.order.mockReturnValue(emptyCalculationDependencyBuilder);

  const auditLogInsertSelectSingle = vi.fn().mockResolvedValue(
    input.auditLogInsertResult ?? {
      data: null,
      error: null,
    }
  );

  const auditLogInsertSelect = {
    single: auditLogInsertSelectSingle,
  };

  const auditLogInsert = vi.fn(() => ({
    data: null,
    error: null,
    select: vi.fn(() => auditLogInsertSelect),
    single: auditLogInsertSelectSingle,
  }));

  const draftLocksBuilder = {
    eq: vi.fn(),
    gt: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data:
        input.draftLockUserId === null
          ? null
          : {
              id: "lock-1",
              version_id: VERSION_ID,
              user_id: input.draftLockUserId ?? USER_ID,
              session_id: input.draftLockSessionId ?? LOCK_SESSION_ID,
              locked_at: VERSION_UPDATED_AT,
              expires_at: LOCK_EXPIRES_AT,
            },
      error: null,
    }),
  };
  draftLocksBuilder.eq.mockReturnValue(draftLocksBuilder);
  draftLocksBuilder.gt.mockReturnValue(draftLocksBuilder);

  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: {
            id: USER_ID,
          },
        },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      if (table === "tenant_memberships") {
        return {
          select: vi.fn(() => tenantMembershipBuilder),
        };
      }

      if (table === "estimate_versions") {
        const selectEstimateVersions = vi.fn((columns?: string) => {
          if (columns?.includes("estimate_projects")) {
            if (
              input.rejectExclusionsColumn &&
              columns.includes("exclusions")
            ) {
              return {
                eq: vi.fn().mockReturnThis(),
                single: vi.fn().mockResolvedValue({
                  data: null,
                  error: {
                    code: "PGRST204",
                    message:
                      "Could not find the 'exclusions' column of 'estimate_versions' in the schema cache",
                    details: null,
                    hint: null,
                  },
                }),
              };
            }
            return estimateVersionAccessBuilder;
          }

          if (columns === "id, updated_at, content_revision") {
            return estimateVersionTokenBuilder;
          }

          return estimateVersionAccessBuilder;
        });

        return {
          select: selectEstimateVersions,
          update: estimateVersionUpdate,
        };
      }

      if (table === "audit_logs") {
        return {
          insert: auditLogInsert,
        };
      }

      if (["labor_roles", "margin_tiers", "feature_flags"].includes(table)) {
        return {
          select: vi.fn(() => emptyCalculationDependencyBuilder),
        };
      }

      if (table === "draft_locks") {
        return {
          select: vi.fn(() => draftLocksBuilder),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
    rpc: vi.fn((functionName: string) => functionName === "read_estimate_version_items"
      ? estimateItemsBuilder
      : Promise.resolve(input.rpcResult)),
    __mocks: {
      auditLogInsert,
      estimateVersionUpdate,
    },
  };

  return supabase;
}

describe("bulkUpdateEstimateItems regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps stale bulk update RPC errors to a 409 conflict with parsed counts", async () => {
    const supabase = createSupabaseMock({
      rpcResult: {
        data: null,
        error: {
          code: "P0001",
          message: "STALE_BULK_UPDATE_ITEMS",
          details: "expected_count=2,updated_count=1",
          hint: null,
        },
      },
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      bulkUpdateEstimateItems(VERSION_ID, [
        {
          id: ITEM_ID_1,
          title: "Ligne 1",
        },
        {
          id: ITEM_ID_2,
          title: "Ligne 2",
        },
      ], VERSION_UPDATED_AT)
    ).rejects.toMatchObject({
      status: 409,
      code: "CONFLICT",
      message: "La liste de mise à jour est obsolete.",
      details: {
        expected_count: 2,
        updated_count: 1,
      },
    });
  });

  it("answers an empty call on a v3 draft once the lock is checked, without resolving its engine", async () => {
    const supabase = createSupabaseMock({
      rpcResult: { data: null, error: null },
      calcEngineVersion: 3,
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      bulkUpdateEstimateItems(VERSION_ID, [], VERSION_UPDATED_AT)
    ).resolves.toEqual({
      updated_count: 0,
      // The revision of the same row as the token: the editor has no reason to read the estimate again for it.
      version: { id: VERSION_ID, updated_at: VERSION_UPDATED_AT, content_revision: 1 },
    });
    await expect(
      bulkUpdateEstimateItems(VERSION_ID, [{ id: ITEM_ID_1, title: "Ligne 1" }], VERSION_UPDATED_AT)
    ).rejects.toMatchObject({ code: "ESTIMATE_ENGINE_UNAVAILABLE" });

    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("returns 400 when the concurrency token is missing", async () => {
    const supabase = createSupabaseMock({
      rpcResult: {
        data: 1,
        error: null,
      },
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      bulkUpdateEstimateItems(
        VERSION_ID,
        [
          {
            id: ITEM_ID_1,
            title: "Ligne 1",
          },
        ],
        undefined
      )
    ).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "Jeton de concurrence manquant.",
    });
  });
});

describe("patchEstimateVersion optimistic concurrency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns 400 when the concurrency token is missing", async () => {
    const supabase = createSupabaseMock({
      rpcResult: {
        data: 0,
        error: null,
      },
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      patchEstimateSettingsPrecode(
        VERSION_ID,
        {
          expected_content_revision: 1,
          title: "Maj",
        },
        undefined
      )
    ).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "Jeton de concurrence manquant.",
    });
  });

  it("refuses to reprice lines when the dossier only changes document references", async () => {
    const supabase = createSupabaseMock({
      rpcResult: { data: 0, error: null },
      recalculationLineItems: [{
        id: ITEM_ID_1, item_type: "line", quantity: 1, unit_price_ht_cents: 10000, tax_rate_bp: 2000,
        k_fo: 1, h_mo: 0, h_mo_majoration: 1, k_mo: 1, pu_ht_cents: 10000,
      }],
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(patchEstimateSettingsPrecode(VERSION_ID, {
      expected_content_revision: 1,
      exclusions: "Documents de référence du chiffrage (1)\n• Plan 71.pdf · réf. aabbccddeeff",
    }, VERSION_UPDATED_AT)).rejects.toMatchObject({status:409, message:expect.stringContaining("Les prix ont changé")});
    expect(mockServiceRoleRpc).not.toHaveBeenCalled();
  });

  it("recalculates and atomically persists reverse-charge totals when only the contractor role is patched", async () => {
    const updatedVersion = {
      id: VERSION_ID,
      updated_at: NEXT_VERSION_UPDATED_AT,
      contractor_role: "subcontractor",
      total_ht_cents: 10_000,
      total_tax_cents: 0,
      total_ttc_cents: 10_000,
    };
    const supabase = createSupabaseMock({
      rpcResult: {
        data: 0,
        error: null,
      },
      touchResult: {
        data: {
          id: VERSION_ID,
          updated_at: NEXT_VERSION_UPDATED_AT,
          contractor_role: "subcontractor",
          total_ht_cents: 10_000,
          total_tax_cents: 0,
          total_ttc_cents: 10_000,
        },
        error: null,
      },
      recalculationLineItems: [
        {
          id: ITEM_ID_1,
          item_type: "line",
          quantity: 1,
          unit_price_ht_cents: 10_000,
          tax_rate_bp: 2000,
          k_fo: 1,
          h_mo: 0,
          h_mo_majoration: 1,
          k_mo: 1,
          pu_ht_cents: 10_000,
        },
      ],
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      patchEstimateSettingsPrecode(
        VERSION_ID,
        {
          expected_content_revision: 1,
          contractor_role: "subcontractor",
        },
        VERSION_UPDATED_AT
      )
    ).resolves.toMatchObject({
      version: updatedVersion,
      items: [expect.objectContaining({ id: ITEM_ID_1, line_total_ht_cents: 10_000, line_tax_cents: 0, line_total_ttc_cents: 10_000 })],
    });

    expect(mockServiceRoleRpc).toHaveBeenCalledWith(
      "save_estimate_settings_atomic",
      expect.objectContaining({
        p_version_id: VERSION_ID,
        p_tenant_id: TENANT_ID,
        p_expected_updated_at: VERSION_UPDATED_AT,
        p_actor_user_id: USER_ID,
        p_settings_patch: expect.objectContaining({ contractor_role: "subcontractor" }),
        p_expected_content_revision: 1,
        p_draft_lock_session_id: LOCK_SESSION_ID,
        p_totals: expect.objectContaining({
          total_ht_cents: 10_000,
          total_tax_cents: 0,
          total_ttc_cents: 10_000,
        }),
      })
    );
    expect(supabase.__mocks.estimateVersionUpdate).not.toHaveBeenCalled();
  });

  it("prevents caller totals from overriding the authoritative calculation", async () => {
    const supabase = createSupabaseMock({ rpcResult: { data: 0, error: null } });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(patchEstimateSettingsPrecode(VERSION_ID, {
      expected_content_revision: 1, total_ht_cents: 100_00, total_tax_cents: 20_00, total_ttc_cents: 119_99,
    }, VERSION_UPDATED_AT)).resolves.toMatchObject({
      version: { total_ht_cents: 0, total_tax_cents: 0, total_ttc_cents: 0, content_revision: 2 }, items: [],
    });
    expect(mockServiceRoleRpc).toHaveBeenCalledWith("save_estimate_settings_atomic", expect.objectContaining({
      p_totals: { total_ht_cents: 0, total_tax_cents: 0, total_ttc_cents: 0, rounding_adjustment_cents: 0 },
    }));
    const settings = mockServiceRoleRpc.mock.calls[0]?.[1].p_settings_patch;
    expect(settings).not.toHaveProperty("total_ht_cents");
    expect(settings).not.toHaveProperty("total_tax_cents");
    expect(settings).not.toHaveProperty("total_ttc_cents");
  });

  it("rejects an incoherent atomic confirmation without acknowledging or retrying the write", async () => {
    const supabase = createSupabaseMock({ rpcResult: { data: 0, error: null } });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    mockServiceRoleRpc.mockResolvedValueOnce({ data: { version: {
      id: VERSION_ID, tenant_id: TENANT_ID, project_id: PROJECT_ID, status: "draft",
      updated_at: NEXT_VERSION_UPDATED_AT, content_revision: 2,
      total_ht_cents: 0, total_tax_cents: 0, total_ttc_cents: 1, rounding_adjustment_cents: 0,
    }, items: [] }, error: null });
    await expect(patchEstimateSettingsPrecode(VERSION_ID, {
      expected_content_revision: 1, title: "Maj",
    }, VERSION_UPDATED_AT)).rejects.toMatchObject({ status: 500, code: "INTERNAL_ERROR" });
    expect(mockServiceRoleRpc).toHaveBeenCalledTimes(1);
    expect(supabase.__mocks.estimateVersionUpdate).not.toHaveBeenCalled();
  });
});

function noRowsError() {
  return {
    code: "PGRST116",
    message: "No rows found",
    details: null,
    hint: null,
  };
}

function createCreateItemSupabaseMock() {
  const categoryEqCalls: Array<[string, unknown]> = [];
  const laborRoleEqCalls: Array<[string, unknown]> = [];

  const tenantMembershipBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };

  tenantMembershipBuilder.eq.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.order.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.limit.mockResolvedValue({
    data: [
      {
        tenant_id: TENANT_ID,
        role: "admin",
        is_default: true,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ],
    error: null,
  });

  const estimateVersionBuilder = {
    eq: vi.fn(),
    single: vi.fn(),
  };

  estimateVersionBuilder.eq.mockReturnValue(estimateVersionBuilder);
  estimateVersionBuilder.single.mockResolvedValue({
    data: {
      id: VERSION_ID,
      project_id: PROJECT_ID,
      status: "draft",
      margin_multiplier: 1,
      max_section_depth: 1,
      tax_rate_bp: 2000,
      updated_at: VERSION_UPDATED_AT,
      estimate_projects: {
        id: PROJECT_ID,
        tenant_id: TENANT_ID,
        user_id: OWNER_USER_ID,
        name: "Project",
        reference: null,
        client_name: null,
        notes: null,
        is_archived: false,
      },
    },
    error: null,
  });

  const categoryFilters = new Map<string, unknown>();
  const categoryBuilder = {
    eq: vi.fn((column: string, value: unknown) => {
      categoryEqCalls.push([column, value]);
      categoryFilters.set(column, value);
      return categoryBuilder;
    }),
    single: vi.fn(async () => {
      if (categoryFilters.get("user_id") === OWNER_USER_ID) {
        return {
          data: null,
          error: noRowsError(),
        };
      }

      return {
        data: {
          id: CATEGORY_ID,
          tenant_id: TENANT_ID,
          user_id: USER_ID,
        },
        error: null,
      };
    }),
  };

  const laborRoleFilters = new Map<string, unknown>();
  const laborRoleBuilder = {
    eq: vi.fn((column: string, value: unknown) => {
      laborRoleEqCalls.push([column, value]);
      laborRoleFilters.set(column, value);
      return laborRoleBuilder;
    }),
    single: vi.fn(async () => {
      if (laborRoleFilters.get("user_id") === OWNER_USER_ID) {
        return {
          data: null,
          error: noRowsError(),
        };
      }

      return {
        data: {
          id: LABOR_ROLE_ID,
          tenant_id: TENANT_ID,
          user_id: USER_ID,
          hourly_rate_cents: 4500,
        },
        error: null,
      };
    }),
  };

  // Retained payload/owner regressions only. This fake datastore does not prove
  // atomicity; the native and ordinary HTTP suites establish that separately.
  const createItemRpc = vi.fn(async (name: string, payload: {
    p_item: Record<string, unknown>;
    p_version_id: string;
    p_version_patch: Record<string, number>;
  }) => {
    if (name !== "atomic_create_estimate_item") {
      throw new Error(`Unexpected RPC: ${name}`);
    }
    return {
      data: {
        item: { ...payload.p_item, tenant_id: TENANT_ID, version_id: VERSION_ID },
        version: { id: VERSION_ID, updated_at: NEXT_VERSION_UPDATED_AT },
        totals: payload.p_version_patch,
      },
      error: null,
    };
  });
  const calculationItemsBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    range: vi.fn().mockResolvedValue({ data: [], error: null }),
  };
  calculationItemsBuilder.eq.mockReturnValue(calculationItemsBuilder);
  calculationItemsBuilder.order.mockReturnValue(calculationItemsBuilder);
  const featureFlagBuilder = {
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  featureFlagBuilder.eq.mockReturnValue(featureFlagBuilder);
  const estimateItemsParentBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        id: PARENT_ID_1,
        version_id: VERSION_ID,
        item_type: "section",
        parent_id: null,
      },
      error: null,
    }),
  };
  estimateItemsParentBuilder.eq.mockReturnValue(estimateItemsParentBuilder);

  const estimateItemsHierarchyBuilder = {
    eq: vi.fn(),
    then: (
      resolve: (value: {
        data: Array<{ id: string; parent_id: string | null; item_type: "section" | "line" }>;
        error: null;
      }) => void
    ) =>
      resolve({
        data: [
          {
            id: PARENT_ID_1,
            parent_id: null,
            item_type: "section",
          },
        ],
        error: null,
      }),
  };
  estimateItemsHierarchyBuilder.eq.mockReturnValue(estimateItemsHierarchyBuilder);

  const draftLocksBuilder = {
    eq: vi.fn(),
    gt: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data: {
        id: "lock-2",
        version_id: VERSION_ID,
        user_id: USER_ID,
        tenant_id: TENANT_ID,
        session_id: LOCK_SESSION_ID,
        locked_at: VERSION_UPDATED_AT,
        expires_at: LOCK_EXPIRES_AT,
      },
      error: null,
    }),
  };
  draftLocksBuilder.eq.mockReturnValue(draftLocksBuilder);
  draftLocksBuilder.gt.mockReturnValue(draftLocksBuilder);

  const supabase = {
    rpc: createItemRpc,
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: {
            id: USER_ID,
          },
        },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      if (table === "tenant_memberships") {
        return {
          select: vi.fn(() => tenantMembershipBuilder),
        };
      }

      if (table === "estimate_versions") {
        return {
          select: vi.fn(() => estimateVersionBuilder),
        };
      }

      if (table === "estimate_categories") {
        return {
          select: vi.fn(() => categoryBuilder),
        };
      }

      if (table === "labor_roles") {
        return {
          select: vi.fn(() => laborRoleBuilder),
        };
      }

      if (table === "estimate_items") {
        return {
          select: vi.fn((columns: string) => {
            if (columns === "*") return calculationItemsBuilder;
            if (columns === "id, version_id, item_type, parent_id, source_metadata") {
              return estimateItemsParentBuilder;
            }
            if (columns === "id, parent_id, item_type, source_metadata") {
              return estimateItemsHierarchyBuilder;
            }
            throw new Error(`Unexpected estimate_items select columns: ${columns}`);
          }),
        };
      }

      if (table === "feature_flags") {
        return { select: vi.fn(() => featureFlagBuilder) };
      }

      if (table === "draft_locks") {
        return {
          select: vi.fn(() => draftLocksBuilder),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
  };

  return {
    categoryEqCalls,
    laborRoleEqCalls,
    createItemRpc,
    supabase,
  };
}

describe("estimate owner resource scoping regressions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects category IDs that are not owned by the estimate project owner", async () => {
    const { supabase, categoryEqCalls, createItemRpc } = createCreateItemSupabaseMock();

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      createEstimateItem(VERSION_ID, {
        item_type: "line",
        parent_id: PARENT_ID_1,
        title: "Ligne",
        category_id: CATEGORY_ID,
        labor_role_id: null,
        position: 1,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "category_id invalide.",
    });

    expect(categoryEqCalls).toContainEqual(["user_id", OWNER_USER_ID]);
    expect(createItemRpc).not.toHaveBeenCalled();
  });

  it("rejects labor role IDs that are not owned by the estimate project owner", async () => {
    const { supabase, laborRoleEqCalls, createItemRpc } = createCreateItemSupabaseMock();

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      createEstimateItem(VERSION_ID, {
        item_type: "line",
        parent_id: PARENT_ID_1,
        title: "Ligne",
        category_id: null,
        labor_role_id: LABOR_ROLE_ID,
        position: 1,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "BAD_REQUEST",
      message: "labor_role_id invalide.",
    });

    expect(laborRoleEqCalls).toContainEqual(["user_id", OWNER_USER_ID]);
    expect(createItemRpc).not.toHaveBeenCalled();
  });
});

function createAssemblyInsertSupabaseMock(input?: {
  versionStatus?: "draft" | "sent";
  lineItems?: Array<Record<string, unknown>>;
  draftLockUserId?: string | null;
  rpcError?: {
    code: string;
    message: string;
    details: string | null;
    hint: string | null;
  } | null;
  validLaborRoleIds?: string[];
}) {
  const tenantMembershipBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };

  tenantMembershipBuilder.eq.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.order.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.limit.mockResolvedValue({
    data: [
      {
        tenant_id: TENANT_ID,
        role: "admin",
        is_default: true,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ],
    error: null,
  });

  const estimateVersionAccessBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        id: VERSION_ID,
        tenant_id: TENANT_ID,
        content_revision: 1,
        calc_engine_version: 1,
        project_id: PROJECT_ID,
        status: input?.versionStatus ?? "draft",
        margin_multiplier: 1,
        tax_rate_bp: 2000,
        updated_at: VERSION_UPDATED_AT,
        total_ht_cents: 0,
        total_tax_cents: 0,
        total_ttc_cents: 0,
        estimate_projects: {
          id: PROJECT_ID,
          tenant_id: TENANT_ID,
          user_id: OWNER_USER_ID,
          name: "Project",
          reference: null,
          client_name: null,
          notes: null,
          is_archived: false,
        },
      },
      error: null,
    }),
  };
  estimateVersionAccessBuilder.eq.mockReturnValue(estimateVersionAccessBuilder);

  const draftLocksBuilder = {
    eq: vi.fn(),
    gt: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data:
        input?.draftLockUserId === null
          ? null
          : {
              id: "lock-assembly",
              version_id: VERSION_ID,
              user_id: input?.draftLockUserId ?? USER_ID,
              session_id: LOCK_SESSION_ID,
              locked_at: VERSION_UPDATED_AT,
              expires_at: LOCK_EXPIRES_AT,
            },
      error: null,
    }),
  };
  draftLocksBuilder.eq.mockReturnValue(draftLocksBuilder);
  draftLocksBuilder.gt.mockReturnValue(draftLocksBuilder);

  const assemblyBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        id: ASSEMBLY_ID,
        tenant_id: TENANT_ID,
        created_by: USER_ID,
        name: "Mur",
        description: null,
        created_at: VERSION_UPDATED_AT,
        updated_at: VERSION_UPDATED_AT,
      },
      error: null,
    }),
  };
  assemblyBuilder.eq.mockReturnValue(assemblyBuilder);

  let assemblyItemsOrderCalls = 0;
  const assemblyItemsBuilder = {
    eq: vi.fn(),
    in: vi.fn(),
    is: vi.fn().mockResolvedValue({ data: [], error: null }),
    order: vi.fn(() => {
      assemblyItemsOrderCalls += 1;
      if (assemblyItemsOrderCalls >= 2) {
        return Promise.resolve({
          data: [
            {
              id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
              tenant_id: TENANT_ID,
              assembly_id: ASSEMBLY_ID,
              title: "Parpaing",
              unit: "m2",
              k_fo: 1.2,
              k_mo: 1.1,
              labor_role_id: LABOR_ROLE_ID,
              default_quantity: 2,
              position: 1,
              created_at: VERSION_UPDATED_AT,
              updated_at: VERSION_UPDATED_AT,
            },
          ],
          error: null,
        });
      }
      return assemblyItemsBuilder;
    }),
  };
  assemblyItemsBuilder.eq.mockReturnValue(assemblyItemsBuilder);
  assemblyItemsBuilder.in.mockReturnValue(assemblyItemsBuilder);

  let assemblyMembersOrderCalls = 0;
  const assemblyMembersBuilder = {
    eq: vi.fn(),
    order: vi.fn(() => {
      assemblyMembersOrderCalls += 1;
      if (assemblyMembersOrderCalls % 2 === 0) {
        return Promise.resolve({ data: [], error: null });
      }
      return assemblyMembersBuilder;
    }),
  };
  assemblyMembersBuilder.eq.mockReturnValue(assemblyMembersBuilder);


  const laborRolesBuilder = {
    eq: vi.fn(),
    in: vi.fn().mockResolvedValue({
      data: (input?.validLaborRoleIds ?? []).map((id) => ({ id })),
      error: null,
    }),
  };
  laborRolesBuilder.eq.mockReturnValue(laborRolesBuilder);

  const estimateItemsUpdateIn = vi.fn().mockResolvedValue({
    data: null,
    error: null,
  });
  const estimateItemsUpdateBuilder = {
    eq: vi.fn(),
    in: estimateItemsUpdateIn,
  };
  estimateItemsUpdateBuilder.eq.mockReturnValue(estimateItemsUpdateBuilder);

  const insertedItems: Array<Record<string, unknown>> = [
    { id: INSERTED_SECTION_ID, tenant_id: TENANT_ID, version_id: VERSION_ID, item_type: "section", parent_id: null, position: 2 },
    ...(input?.lineItems ?? [{ id: INSERTED_LINE_ID, item_type: "line", labor_role_id: null, quantity: 2, unit_price_ht_cents: 2500, k_fo: 1, h_mo: 0, k_mo: 1, tax_rate_bp: 2000 }]).map((item) => ({
      tenant_id: TENANT_ID, version_id: VERSION_ID, parent_id: INSERTED_SECTION_ID, position: 1, ...item,
    })),
  ];
  const estimateItemsSelectBuilder = {
    eq: vi.fn(), order: vi.fn(),
    range: vi.fn().mockResolvedValue({ data: insertedItems.filter((item) => item.item_type === "line"), error: null }),
  };
  estimateItemsSelectBuilder.eq.mockReturnValue(estimateItemsSelectBuilder);
  estimateItemsSelectBuilder.order.mockReturnValue(estimateItemsSelectBuilder);
  const emptyDependencyBuilder = {
    eq: vi.fn(), in: vi.fn(), order: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
    then: (resolve: (value: { data: unknown[]; error: null }) => unknown) => Promise.resolve({ data: [], error: null }).then(resolve),
  };
  emptyDependencyBuilder.eq.mockReturnValue(emptyDependencyBuilder);
  emptyDependencyBuilder.in.mockReturnValue(emptyDependencyBuilder);
  emptyDependencyBuilder.order.mockReturnValue(emptyDependencyBuilder);

  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    if (name === "insert_estimate_assembly_with_receipt") return { data: { count: insertedItems.length, items: insertedItems }, error: input?.rpcError ?? null };
    if (name === "finalize_estimate_assembly_calculation") {
      const projections = args.p_item_updates as Array<Record<string, unknown>>;
      return { data: {
        items: insertedItems.map((item) => ({ ...item, ...projections.find((projection) => projection.id === item.id) })),
        version: { id: VERSION_ID, updated_at: NEXT_VERSION_UPDATED_AT, content_revision: 2 },
        totals: args.p_version_patch,
      }, error: null };
    }
    throw new Error(`Unexpected assembly RPC: ${name}`);
  });

  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: {
            id: USER_ID,
          },
        },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      if (table === "tenant_memberships") {
        return {
          select: vi.fn(() => tenantMembershipBuilder),
        };
      }
      if (table === "estimate_versions") {
        return {
          select: vi.fn(() => estimateVersionAccessBuilder),
        };
      }
      if (table === "draft_locks") {
        return {
          select: vi.fn(() => draftLocksBuilder),
        };
      }
      if (table === "estimate_assemblies") {
        return {
          select: vi.fn(() => assemblyBuilder),
        };
      }
      if (table === "estimate_assembly_items") {
        return {
          select: vi.fn(() => assemblyItemsBuilder),
        };
      }
      if (table === "estimate_assembly_members") {
        return {
          select: vi.fn(() => assemblyMembersBuilder),
        };
      }
      if (table === "labor_roles") {
        return {
          select: vi.fn(() => laborRolesBuilder),
        };
      }
      if (["feature_flags", "margin_tiers"].includes(table)) return { select: vi.fn(() => emptyDependencyBuilder) };
      if (table === "products") {
        const builder = {
          select: () => builder, eq: () => builder,
          in: async () => ({ data: [{ id: ITEM_ID_2, unit: "m", unit_price_cents: 1000, catalogue_status: "validated",
            reference_price_validation_id: "interne", reference_quantity: 800 }], error: null }),
          maybeSingle: async () => ({ data: { supply_type_id: ITEM_ID_1, product_type: "Tube" }, error: null }),
        };
        return builder;
      }
      if (table === "estimate_items") {
        return {
          update: vi.fn(() => estimateItemsUpdateBuilder),
          select: vi.fn(() => estimateItemsSelectBuilder),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    }),
    rpc,
    __mocks: {
      estimateItemsUpdateIn,
      assemblyItemsBuilder,
    },
  };

  return supabase;
}

describe("estimate assembly metrics", () => {
  it("rounds each line's exact half cent up before adding the costs", () => {
    const component = {
      cost_type: "material" as const,
      default_quantity: 1.005,
      h_mo: 0,
      labor_role_id: null,
      unit_cost_ht_cents: 100,
      k_fo: 1,
      k_mo: 1,
    };

    expect(computeAssemblyMetrics([component, component]).directCostCents).toBe(202);
  });

  it("uses K FO for supplies and K MO for labor without a separate loss factor", () => {
    const metrics = computeAssemblyMetrics(
      [
        {
          title: "Tube inox",
          position: 1,
          cost_type: "material",
          default_quantity: 2,
          h_mo: 3,
          labor_role_id: LABOR_ROLE_ID,
          unit_cost_ht_cents: 1000,
          k_fo: 1.2,
          k_mo: 1.5,
          loss_coeff_bp: 5000,
        },
      ],
      new Map([[LABOR_ROLE_ID, 4000]])
    );

    expect(metrics).toEqual({
      directCostCents: 20400,
      laborHours: 3,
    });
  });
});

describe("estimate assemblies insertion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuse d'inserer un ouvrage contenant de la main-d'oeuvre sans role", async () => {
    const supabase = createAssemblyInsertSupabaseMock({
      validLaborRoleIds: [],
    });
    // Un composant labor sans role : son taux horaire (unit_cost_ht_cents)
    // n'aurait nulle part ou atterrir sur la ligne de devis, et tout le cout
    // MO serait perdu (ligne inseree a 0 EUR).
    supabase.__mocks.assemblyItemsBuilder.in.mockResolvedValueOnce({
      data: [{ id: "labor-1", title: "Pose cloison", cost_type: "labor", h_mo: 1, labor_role_id: null }],
      error: null,
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      insertAssemblyIntoVersion({
        assemblyId: ASSEMBLY_ID,
        versionId: VERSION_ID,
        afterItemId: ITEM_ID_1,
      })
    ).rejects.toMatchObject({
      status: 400,
      code: "ESTIMATE_ASSEMBLY_LABOR_ROLE_REQUIRED",
    });

    // Rien ne doit avoir ete insere.
    expect(supabase.rpc).not.toHaveBeenCalledWith(
      "insert_estimate_assembly_with_receipt",
      expect.anything()
    );
  });

  it("kits, lot B : transmet les tarifs choisis et nomme un tarif que la base refuse", async () => {
    const supabase = createAssemblyInsertSupabaseMock({
      rpcError: { code: "22023", message: "KIT_PRICE_CHOICE_INVALID", details: ITEM_ID_1, hint: null },
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    const priceChoices = [{ assembly_item_id: ITEM_ID_1, supplier_price_id: ITEM_ID_2 }];

    await expect(
      insertAssemblyIntoVersion({ assemblyId: ASSEMBLY_ID, versionId: VERSION_ID, priceChoices })
    ).rejects.toMatchObject({ status: 400, code: "KIT_PRICE_CHOICE_INVALID" });
    expect(supabase.rpc).toHaveBeenCalledWith(
      "insert_estimate_assembly_with_receipt",
      expect.objectContaining({ p_price_choices: priceChoices })
    );
  });

  it("kits, lot C : lit les sources de prix d'une ligne d'ouvrage et refuse une ligne sans article", async () => {
    const supabase = createAssemblyInsertSupabaseMock();
    const sources = {
      item_id: INSERTED_LINE_ID, version_id: VERSION_ID, day: "2026-12-09", currency: "EUR", unit: "ml",
      product_id: ITEM_ID_2, product_reference: "LP-1", product_designation: "Tube", reference_price_cents: 1000,
      current: null, tariffs: [],
    };
    supabase.rpc.mockImplementationOnce(async () => ({ data: sources, error: null }) as never);
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(getEstimateLinePriceSources({ versionId: VERSION_ID, itemId: INSERTED_LINE_ID })).resolves.toEqual({
      ...sources, article_supply_type_id: ITEM_ID_1, reference_price: { product_id: ITEM_ID_2, unit: "m", unit_price_cents: 1000, reference_quantity: 800 },
    });
    expect(supabase.rpc).toHaveBeenCalledWith("estimate_line_price_sources", { p_item_id: INSERTED_LINE_ID });

    supabase.rpc.mockImplementationOnce(async () => ({ data: null,
      error: { code: "22023", message: "ESTIMATE_LINE_PRICE_SOURCES_INVALID", details: null, hint: null } }) as never);
    await expect(getEstimateLinePriceSources({ versionId: VERSION_ID, itemId: INSERTED_LINE_ID }))
      .rejects.toMatchObject({ status: 400, code: "ESTIMATE_LINE_PRICE_SOURCES_INVALID" });

    supabase.rpc.mockImplementationOnce(async () => ({ data: { ...sources, version_id: ITEM_ID_1 }, error: null }) as never);
    await expect(getEstimateLinePriceSources({ versionId: VERSION_ID, itemId: INSERTED_LINE_ID }))
      .rejects.toMatchObject({ status: 404 });
  });

  it("kits, lot B : sans choix, chaque ligne garde son prix de référence", async () => {
    const supabase = createAssemblyInsertSupabaseMock();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await insertAssemblyIntoVersion({ assemblyId: ASSEMBLY_ID, versionId: VERSION_ID });
    expect(supabase.rpc).toHaveBeenCalledWith(
      "insert_estimate_assembly_with_receipt",
      expect.objectContaining({ p_price_choices: [] })
    );
  });
});

function createTemplateInsertSupabaseMock(input?: {
  versionStatus?: "draft" | "sent" | "accepted" | "archived";
  versionMaxSectionDepth?: number;
  calcEngineVersion?: number;
  ownerLaborRoleIds?: string[];
  draftLockUserId?: string | null;
  templateItems?: Array<{
    id: string;
    parent_id: string | null;
    item_type: "section" | "line";
    position: number;
    labor_role_id?: string | null;
  }>;
  afterItemId?: string | null;
  anchorExists?: boolean;
  anchorParentId?: string | null;
  parentItem?: {
    id: string;
    version_id: string;
    parent_id: string | null;
    item_type: "section" | "line";
  };
  hierarchyItems?: Array<{
    id: string;
    parent_id: string | null;
    item_type: "section" | "line";
  }>;
  rpcError?: {
    code: string;
    message: string;
    details: string | null;
    hint: string | null;
  } | null;
}) {
  const tenantMembershipBuilder = {
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };
  tenantMembershipBuilder.eq.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.order.mockReturnValue(tenantMembershipBuilder);
  tenantMembershipBuilder.limit.mockResolvedValue({
    data: [
      {
        tenant_id: TENANT_ID,
        role: "admin",
        is_default: true,
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ],
    error: null,
  });

  const estimateVersionAccessBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        id: VERSION_ID,
        project_id: PROJECT_ID,
        status: input?.versionStatus ?? "draft",
        margin_multiplier: 1,
        tax_rate_bp: 2000,
        max_section_depth: input?.versionMaxSectionDepth ?? 3,
        updated_at: VERSION_UPDATED_AT,
        total_ht_cents: 0,
        total_tax_cents: 0,
        total_ttc_cents: 0,
        ...(input?.calcEngineVersion === undefined ? {} : { calc_engine_version: input.calcEngineVersion }),
        estimate_projects: {
          id: PROJECT_ID,
          tenant_id: TENANT_ID,
          user_id: OWNER_USER_ID,
          name: "Project",
          reference: null,
          client_name: null,
          notes: null,
          is_archived: false,
        },
      },
      error: null,
    }),
  };
  estimateVersionAccessBuilder.eq.mockReturnValue(estimateVersionAccessBuilder);

  const draftLocksBuilder = {
    eq: vi.fn(),
    gt: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({
      data:
        input?.draftLockUserId === null
          ? null
          : {
              id: "lock-template",
              version_id: VERSION_ID,
              user_id: input?.draftLockUserId ?? USER_ID,
              locked_at: VERSION_UPDATED_AT,
              expires_at: LOCK_EXPIRES_AT,
            },
      error: null,
    }),
  };
  draftLocksBuilder.eq.mockReturnValue(draftLocksBuilder);
  draftLocksBuilder.gt.mockReturnValue(draftLocksBuilder);

  const templateBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data: {
        id: TEMPLATE_ID,
        tenant_id: TENANT_ID,
        name: "Template test",
        description: null,
        source_version_id: null,
        created_by: USER_ID,
        margin_multiplier: 1,
        margin_mode: "fixed",
        currency: "EUR",
        margin_bp: 0,
        discount_bp: 0,
        discount_mode: "simple",
        discount_steps: [],
        global_coefficient: 1,
        tax_rate_bp: 2000,
        rounding_mode: "none",
        rounding_step_cents: 1,
        validite_jours: 30,
        created_at: VERSION_UPDATED_AT,
        updated_at: VERSION_UPDATED_AT,
      },
      error: null,
    }),
  };
  templateBuilder.eq.mockReturnValue(templateBuilder);

  const defaultTemplateItems = [
    {
      id: ROOT_SECTION_ID,
      parent_id: null,
      item_type: "section" as const,
      position: 1,
    },
    {
      id: "abababab-abab-4aba-8aba-abababababab",
      parent_id: ROOT_SECTION_ID,
      item_type: "line" as const,
      position: 1,
    },
  ];
  let templateItemsOrderCalls = 0;
  const templateItemsBuilder = {
    eq: vi.fn(),
    order: vi.fn(() => {
      templateItemsOrderCalls += 1;
      if (templateItemsOrderCalls >= 2) {
        return Promise.resolve({
          data: input?.templateItems ?? defaultTemplateItems,
          error: null,
        });
      }
      return templateItemsBuilder;
    }),
  };
  templateItemsBuilder.eq.mockReturnValue(templateItemsBuilder);

  const anchorBuilder = {
    eq: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue(
      input?.anchorExists === false
        ? { data: null, error: null }
        : {
            data: {
              id: input?.afterItemId ?? ITEM_ID_1,
              parent_id: input?.anchorParentId ?? null,
            },
            error: null,
          }
    ),
  };
  anchorBuilder.eq.mockReturnValue(anchorBuilder);

  const parentBuilder = {
    eq: vi.fn(),
    single: vi.fn().mockResolvedValue({
      data:
        input?.parentItem ??
        (input?.anchorParentId
          ? {
              id: input.anchorParentId,
              version_id: VERSION_ID,
              parent_id: null,
              item_type: "section",
            }
          : null),
      error: null,
    }),
  };
  parentBuilder.eq.mockReturnValue(parentBuilder);

  const hierarchyBuilder = {
    eq: vi.fn(),
    data: input?.hierarchyItems ?? [],
    error: null,
  };
  hierarchyBuilder.eq.mockReturnValue(hierarchyBuilder);

  const rpcData = [
    {
      id: INSERTED_SECTION_ID,
      item_type: "section" as const,
      parent_id: null,
      position: 2,
      labor_role_id: null,
    },
    {
      id: INSERTED_LINE_ID,
      item_type: "line" as const,
      parent_id: INSERTED_SECTION_ID,
      position: 1,
      labor_role_id: null,
    },
  ];
  const rpc = vi.fn((functionName: string) => {
    if (functionName === "read_estimate_template_items") {
      const items = input?.templateItems ?? defaultTemplateItems;
      // Unit tests replace readAllRows with a fixture that awaits the query.
      // The builder is thenable so that await sees the rows; range covers the real pager.
      const result = { data: items, error: null, count: items.length };
      const builder = {
        eq: vi.fn(),
        order: vi.fn(),
        range: vi.fn(),
        then: (
          onFulfilled: (value: typeof result) => unknown,
          onRejected?: (reason: unknown) => unknown,
        ) => Promise.resolve(result).then(onFulfilled, onRejected),
      };
      builder.eq.mockReturnValue(builder);
      builder.order.mockReturnValue(builder);
      builder.range.mockResolvedValue(result);
      return builder;
    }
    return Promise.resolve({
      data: rpcData,
      error: input?.rpcError ?? null,
    });
  });

  const estimateItemsSelectIn = vi.fn().mockResolvedValue({
    data: rpcData,
    error: null,
  });
  const estimateItemsSelectBuilder = {
    eq: vi.fn(),
    in: estimateItemsSelectIn,
  };
  estimateItemsSelectBuilder.eq.mockReturnValue(estimateItemsSelectBuilder);

  const supabase = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: {
            id: USER_ID,
          },
        },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      if (table === "tenant_memberships") {
        return {
          select: vi.fn(() => tenantMembershipBuilder),
        };
      }
      if (table === "estimate_versions") {
        return {
          select: vi.fn(() => estimateVersionAccessBuilder),
        };
      }
      if (table === "draft_locks") {
        return {
          select: vi.fn(() => draftLocksBuilder),
        };
      }
      if (table === "estimate_templates") {
        return {
          select: vi.fn(() => templateBuilder),
        };
      }
      if (table === "estimate_template_items") {
        return {
          select: vi.fn(() => templateItemsBuilder),
        };
      }
      if (table === "labor_roles") {
        // Labour roles of the project owner, read as loadValidLaborRoleIdsForOwner reads them.
        const laborRolesBuilder = {
          eq: vi.fn(),
          in: vi.fn((_column: string, ids: string[]) => Promise.resolve({
            data: ids.filter((id) => (input?.ownerLaborRoleIds ?? []).includes(id)).map((id) => ({ id })),
            error: null,
          })),
        };
        laborRolesBuilder.eq.mockReturnValue(laborRolesBuilder);
        return { select: vi.fn(() => laborRolesBuilder) };
      }
      if (table === "estimate_items") {
        return {
          select: vi.fn((columns: string) => {
            if (columns === "id, parent_id") {
              return anchorBuilder;
            }
            if (columns === "id, version_id, item_type, parent_id, source_metadata") {
              return parentBuilder;
            }
            if (columns === "id, parent_id, item_type, source_metadata") {
              return hierarchyBuilder;
            }
            if (columns === "*") {
              return estimateItemsSelectBuilder;
            }
            throw new Error(`Unexpected estimate_items select: ${columns}`);
          }),
        };
      }
      throw new Error(`Unexpected table: ${table}`);
    }),
    rpc,
  };

  return supabase;
}

describe("estimate templates insertion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Lot 2, sous-lot 2.8 (review): into a v3, a labour role that is not the project owner's is valued at
  // 0 €/h without a word, then breaks every later TypeScript write. Isolation: an E2E would need a second
  // user of the tenant owning a role; the dedicated v3 owner fixture has a single user.
  it("2.8: refuses by name a v3 insertion whose template lines carry another user's labour role", async () => {
    const supabase = createTemplateInsertSupabaseMock({
      calcEngineVersion: 3,
      ownerLaborRoleIds: ["owner-role"],
      templateItems: [
        { id: "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3", parent_id: null, item_type: "section", position: 1 },
        { id: "d4d4d4d4-d4d4-4d4d-8d4d-d4d4d4d4d4d4", parent_id: "c3c3c3c3-c3c3-4c3c-8c3c-c3c3c3c3c3c3",
          item_type: "line", position: 1, labor_role_id: "other-user-role" },
      ],
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      insertTemplateIntoVersion({ templateId: TEMPLATE_ID, versionId: VERSION_ID })
    ).rejects.toMatchObject({ status: 400, code: "ESTIMATE_TEMPLATE_LABOR_ROLE_REQUIRED" });
    expect(supabase.rpc).not.toHaveBeenCalledWith("insert_estimate_template_with_receipt", expect.anything());
  });
});
