import { beforeEach, describe, expect, it, vi } from "vitest";

const requestScopeState = vi.hoisted(() => ({
  store: null as Map<unknown, unknown> | null,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    cache: <T extends (...args: never[]) => unknown>(fn: T): T =>
      ((...args: Parameters<T>) => {
        if (!requestScopeState.store) return fn(...args);
        if (requestScopeState.store.has(fn)) {
          return requestScopeState.store.get(fn);
        }
        const value = fn(...args);
        requestScopeState.store.set(fn, value);
        return value;
      }) as T,
  };
});

async function withRequestScope<T>(run: () => Promise<T>): Promise<T> {
  const previous = requestScopeState.store;
  requestScopeState.store = new Map();
  try {
    return await run();
  } finally {
    requestScopeState.store = previous;
  }
}

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import {
  getFeatureFlagValueForTenant,
  getStalePriceDaysForTenant,
  isFeatureEnabled,
  readFeatureEnabled,
  toggleFeatureFlagForTenant,
} from "@/lib/feature-flags";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

type QueryResult = {
  data: unknown;
  error: {
    code: string;
    message: string;
    details: string | null;
    hint: string | null;
  } | null;
};

function createSupabaseMock(result: QueryResult) {
  const maybeSingle = vi.fn().mockResolvedValue(result);
  const secondEq = vi.fn(() => ({
    maybeSingle,
  }));
  const firstEq = vi.fn(() => ({
    eq: secondEq,
  }));
  const select = vi.fn(() => ({
    eq: firstEq,
  }));

  return {
    from: vi.fn((table: string) => {
      if (table !== "feature_flags") {
        throw new Error(`Unexpected table: ${table}`);
      }

      return {
        select,
      };
    }),
  };
}

describe("getStalePriceDaysForTenant", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns configured stale days when the flag value is valid", async () => {
    const supabase = createSupabaseMock({
      data: {
        enabled: true,
        value: "120",
      },
      error: null,
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(getStalePriceDaysForTenant(TENANT_ID)).resolves.toBe(120);
  });

  it("ignores value-backed flags when the flag is disabled", async () => {
    const supabase = createSupabaseMock({
      data: {
        enabled: false,
        value: "120",
      },
      error: null,
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(getFeatureFlagValueForTenant(TENANT_ID, "STALE_PRICE_DAYS")).resolves.toBe(
      null
    );
    await expect(getStalePriceDaysForTenant(TENANT_ID)).resolves.toBe(90);
  });
});

function createTableBackedSupabase(initialRows: Array<{ tenant_id: string; flag_key: string; enabled: boolean; value: string | null }>) {
  const rows = initialRows.map((row) => ({ ...row }));
  const flagReadsByTenant: string[] = [];

  const supabase = {
    from: vi.fn((table: string) => {
      if (table === "tenant_memberships") {
        const builder = {
          select: () => builder,
          eq: () => builder,
          maybeSingle: async () => ({ data: { tenant_id: TENANT_ID, user_id: USER_ID, role: "admin" }, error: null }),
        };
        return builder;
      }
      if (table !== "feature_flags") {
        throw new Error(`Unexpected table: ${table}`);
      }
      const filters: Array<(row: (typeof rows)[number]) => boolean> = [];
      let tenantFilter = "";
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          if (column === "tenant_id") tenantFilter = value;
          filters.push((row) => row[column as keyof (typeof rows)[number]] === value);
          return builder;
        },
        upsert: (payload: { tenant_id: string; flag_key: string; enabled: boolean; value?: string | null }) => {
          const existing = rows.find((r) => r.tenant_id === payload.tenant_id && r.flag_key === payload.flag_key);
          if (existing) {
            existing.enabled = payload.enabled;
            if ("value" in payload) existing.value = payload.value ?? null;
          } else {
            rows.push({
              tenant_id: payload.tenant_id,
              flag_key: payload.flag_key,
              enabled: payload.enabled,
              value: payload.value ?? null,
            });
          }
          return {
            select: () => ({
              maybeSingle: async () => ({
                data: rows.find((r) => r.tenant_id === payload.tenant_id && r.flag_key === payload.flag_key) ?? null,
                error: null,
              }),
            }),
          };
        },
        then: <T, U>(resolve: (value: { data: typeof rows; error: null }) => T, reject?: (reason: unknown) => U) => {
          flagReadsByTenant.push(tenantFilter);
          return Promise.resolve({
            data: rows.filter((row) => filters.every((fn) => fn(row))),
            error: null,
          }).then(resolve, reject);
        },
      };
      return builder;
    }),
  };

  return { supabase, rows, flagReadsByTenant };
}

describe("request-scoped tenant feature flag batching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("batches multiple flag reads per client and tenant into one query within a request without cross-tenant leakage", async () => {
    const { supabase, flagReadsByTenant } = createTableBackedSupabase([
      { tenant_id: TENANT_ID, flag_key: "EST_031_LABOR_SPLIT", enabled: true, value: null },
      { tenant_id: TENANT_ID, flag_key: "STALE_PRICE_DAYS", enabled: true, value: "45" },
      { tenant_id: OTHER_TENANT_ID, flag_key: "EST_031_LABOR_SPLIT", enabled: false, value: null },
    ]);

    await withRequestScope(async () => {
      const [splitA, staleA, enabledA, splitB] = await Promise.all([
        isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never }),
        getStalePriceDaysForTenant(TENANT_ID, { supabase: supabase as never }),
        readFeatureEnabled(TENANT_ID, "TAKEOFF_MODULE_ENABLED", { supabase: supabase as never }),
        isFeatureEnabled(OTHER_TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never }),
      ]);

      expect(splitA).toBe(true);
      expect(staleA).toBe(45);
      expect(enabledA).toEqual({ enabled: false, failed: false });
      expect(splitB).toBe(false);
    });
    expect(flagReadsByTenant.filter((id) => id === TENANT_ID)).toHaveLength(1);
    expect(flagReadsByTenant.filter((id) => id === OTHER_TENANT_ID)).toHaveLength(1);
  });

  it("never pins flags across separate requests even when sharing a singleton service-role client", async () => {
    const { supabase, rows, flagReadsByTenant } = createTableBackedSupabase([
      { tenant_id: TENANT_ID, flag_key: "EST_031_LABOR_SPLIT", enabled: false, value: null },
    ]);

    await withRequestScope(async () => {
      expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(false);
      expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(false);
    });

    // Admin toggles the flag via another client before the next server request.
    rows[0].enabled = true;

    await withRequestScope(async () => {
      expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(true);
    });
    expect(flagReadsByTenant).toHaveLength(2);
  });

  it("invalidates the cached snapshot after toggleFeatureFlagForTenant and bypasses cache under scopedSupabaseReadClient", async () => {
    const { supabase, rows, flagReadsByTenant } = createTableBackedSupabase([
      { tenant_id: TENANT_ID, flag_key: "EST_031_LABOR_SPLIT", enabled: false, value: null },
    ]);

    await withRequestScope(async () => {
      expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(false);
      await toggleFeatureFlagForTenant({
        tenantId: TENANT_ID,
        userId: USER_ID,
        key: "EST_031_LABOR_SPLIT",
        enabled: true,
        supabase: supabase as never,
      });
      expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(true);
    });
    expect(flagReadsByTenant).toHaveLength(2);

    await withRequestScope(async () => {
      await withSupabaseReadClient(supabase as never, async () => {
        rows[0].enabled = false;
        expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(false);
        rows[0].enabled = true;
        expect(await isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: supabase as never })).toBe(true);
      });
    });
    expect(flagReadsByTenant).toHaveLength(4);
  });

  it("reuses the same builder on single-scenario queue mocks when tenant-wide await returns non-array data", async () => {
    // Mirrors src/lib/affaires/server.test.ts's createFromMock FIFO queue where only one
    // feature_flags scenario exists and `then` returns `{ data: null, error: null }` while
    // `.eq("flag_key", ...).maybeSingle()` returns `{ data: { enabled: true }, error: null }`.
    const queue = [{ maybeSingle: { data: { enabled: true }, error: null } }];
    const eqCalls: Array<[string, string]> = [];
    const from = vi.fn((table: string) => {
      if (table !== "feature_flags" || queue.length === 0) {
        throw new Error(`Unexpected from() table call: ${table}`);
      }
      const scenario = queue.shift()!;
      const builder = {
        select: () => builder,
        eq: (column: string, value: string) => {
          eqCalls.push([column, value]);
          return builder;
        },
        maybeSingle: async () => scenario.maybeSingle,
        then: <T, U>(resolve: (value: { data: null; error: null }) => T, reject?: (reason: unknown) => U) =>
          Promise.resolve({ data: null, error: null }).then(resolve, reject),
      };
      return builder;
    });

    await expect(
      isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: { from } as never })
    ).resolves.toBe(true);
    expect(from).toHaveBeenCalledTimes(1);
    expect(eqCalls).toEqual([
      ["tenant_id", TENANT_ID],
      ["flag_key", "EST_031_LABOR_SPLIT"],
    ]);
  });
});
