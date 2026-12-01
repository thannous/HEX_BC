import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import {
  getFeatureFlagValueForTenant,
  getStalePriceDaysForTenant,
  isFeatureEnabled,
  readFeatureEnabled,
} from "@/lib/feature-flags";
import { GATING_BLOCKING_FLAGS_KEY, GATING_WARNING_FLAGS_KEY } from "@/lib/estimates/gating-policy";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { withSupabaseReadClient } from "@/lib/supabase/read-scope";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import { runInRequestScope } from "@/test/react-request-cache";

// The affaire page reads the takeoff flag, the labor split flag of the margin card and the three flags of the send
// gating: in a server render they come from one read of the tenant's flags.

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_TENANT_ID = "23232323-2323-4232-8232-232323232323";

let sequence = 0;
function flag(tenantId: string, flagKey: string, enabled: boolean, value: string | null = null) {
  sequence += 1;
  return { id: `f0f0f0f0-f0f0-4f0f-8f0f-${String(sequence).padStart(12, "0")}`, tenant_id: tenantId, flag_key: flagKey, enabled, value };
}

function flagsApi(options: { failing?: boolean } = {}) {
  const api = createInMemoryRestApi({
    feature_flags: [
      flag(TENANT_ID, "TAKEOFF_MODULE_ENABLED", true),
      flag(TENANT_ID, "EST_031_LABOR_SPLIT", false),
      flag(TENANT_ID, "STALE_PRICE_DAYS", true, "45"),
      flag(TENANT_ID, GATING_BLOCKING_FLAGS_KEY, true, "stale_price"),
      flag(OTHER_TENANT_ID, "EST_031_LABOR_SPLIT", true),
    ],
  }, options.failing ? { feature_flags: () => {
    // Answered without retry, like the journal's refused reads.
    const refusal = new Error("lecture refusée");
    refusal.name = "AbortError";
    throw refusal;
  } } : {});
  vi.mocked(createSupabaseServerClient).mockResolvedValue(api.client as never);
  return api;
}

/** The five flag reads of one affaire page render, each through its own caller. */
function readPageFlags(supabase: never, tenantId = TENANT_ID) {
  return Promise.all([
    isTakeoffEnabled(tenantId),
    isFeatureEnabled(tenantId, "EST_031_LABOR_SPLIT", { supabase }),
    getStalePriceDaysForTenant(tenantId, { supabase }),
    getFeatureFlagValueForTenant(tenantId, GATING_BLOCKING_FLAGS_KEY, { supabase }),
    getFeatureFlagValueForTenant(tenantId, GATING_WARNING_FLAGS_KEY, { supabase }),
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("feature flags in one server render", () => {
  it("reads the tenant's flags once for every flag of the page, with the answers of one read per flag", async () => {
    const { client, requests } = flagsApi();
    const alone = await readPageFlags(client as never);
    expect(requests).toHaveLength(5);
    requests.length = 0;

    const inRender = await runInRequestScope(() => readPageFlags(client as never));

    expect(inRender).toEqual(alone);
    expect(inRender).toEqual([true, false, 45, "stale_price", null]);
    expect(requests.map((request) => [request.table, request.url.searchParams.get("tenant_id")]))
      .toEqual([["feature_flags", `eq.${TENANT_ID}`]]);
  });

  it("answers a failed read of the tenant's flags as each flag's failed read did", async () => {
    const { client } = flagsApi({ failing: true });
    const supabase = client as never;
    const read = () => Promise.all([
      readFeatureEnabled(TENANT_ID, "TAKEOFF_MODULE_ENABLED", { supabase }),
      getFeatureFlagValueForTenant(TENANT_ID, "STALE_PRICE_DAYS", { supabase }),
    ]);

    const alone = await read();
    const inRender = await runInRequestScope(read);

    expect(inRender).toEqual(alone);
    expect(inRender).toEqual([{ enabled: false, failed: true }, null]);
  });

  it("shares no flags between tenants or with a background client", async () => {
    const { client, requests } = flagsApi();
    const supabase = client as never;

    const [own, other] = await runInRequestScope(() => Promise.all([
      isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase }),
      isFeatureEnabled(OTHER_TENANT_ID, "EST_031_LABOR_SPLIT", { supabase }),
    ]));
    expect([own, other]).toEqual([false, true]);
    expect(requests.map((request) => request.url.searchParams.get("tenant_id")).sort())
      .toEqual([`eq.${TENANT_ID}`, `eq.${OTHER_TENANT_ID}`].sort());

    requests.length = 0;
    await runInRequestScope(() => withSupabaseReadClient(supabase, () => readPageFlags(supabase)));
    // A background read keeps one read per flag.
    expect(requests.map((request) => request.url.searchParams.get("flag_key")).sort()).toEqual([
      "eq.TAKEOFF_MODULE_ENABLED", "eq.EST_031_LABOR_SPLIT", "eq.STALE_PRICE_DAYS",
      `eq.${GATING_BLOCKING_FLAGS_KEY}`, `eq.${GATING_WARNING_FLAGS_KEY}`,
    ].sort());
  });
});

describe("feature flags of two clients in one server render", () => {
  it("never answers a member client with what a service-role client read, nor the reverse", async () => {
    const member = createInMemoryRestApi({ feature_flags: [flag(TENANT_ID, "EST_031_LABOR_SPLIT", false)] });
    const service = createInMemoryRestApi({ feature_flags: [flag(TENANT_ID, "EST_031_LABOR_SPLIT", true)] });

    const answers = await runInRequestScope(() => Promise.all([
      isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: member.client as never }),
      isFeatureEnabled(TENANT_ID, "EST_031_LABOR_SPLIT", { supabase: service.client as never }),
    ]));

    expect(answers).toEqual([false, true]);
    expect([member.requests.length, service.requests.length]).toEqual([1, 1]);
  });
});
