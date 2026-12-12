import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildNavGroups } from "@/lib/navigation/build-nav-groups";
import { emptyPlan } from "./plan";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), from: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: mocks.auth,
  getFreshAuthenticatedTenantContext: mocks.auth,
}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
}));
import { financeData, writeFinancePlan } from "./server";

describe("Accès aux finances", () => {
  const plan = emptyPlan("2026-12-11");
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({
      tenantId: "societe",
      userId: "membre",
      tenantRole: "admin",
      supabase: { from: mocks.from, rpc: async () => ({ data: false }) },
    });
  });
  it.each(["viewer", "engineer", "director", "admin"] as const)(
    "navigation et barrière serveur pour %s",
    async (role) => {
      const groups = buildNavGroups({ role, uiMode: "expert", featureFlags: { takeoffEnabled: false } });
      const enabled = role === "admin";
      expect(groups.find((g) => g.key === "finance")?.comingSoon).toBe(!enabled);
      expect(groups.flatMap((g) => g.items).some((i) => i.href === "/dashboard/finance")).toBe(enabled);
      if (!enabled) {
        mocks.auth.mockResolvedValue({
          tenantId: "societe",
          tenantRole: role,
          supabase: { from: mocks.from, rpc: async () => ({ data: false }) },
        });
        await expect(financeData()).rejects.toThrow("404");
        await expect(writeFinancePlan("societe", null, plan)).rejects.toThrow("404");
        expect(mocks.from).not.toHaveBeenCalled();
        expect(mocks.rpc).not.toHaveBeenCalled();
      }
    },
  );
  it("refuse un changement de société ou des données invalides avant toute écriture", async () => {
    expect(await writeFinancePlan("autre", null, plan)).toHaveProperty("error");
    expect(await writeFinancePlan("societe", null, { ...plan, company: {} })).toHaveProperty("error");
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("retient le dernier devis accepté, écarte les coûts périmés et isole les engagements", async () => {
    const version = {
      project_id: "a",
      currency: "EUR",
      calc_engine_version: 3,
      content_revision: 5,
      calc_snapshot_content_revision: 5,
      snapshot_engine: 3,
      snapshot_cost: 9000,
      total_ht_cents: 12000,
    };
    const tables: Record<string, unknown[]> = {
      estimate_projects: ["a", "b", "c", "d"].map((id) => ({ id, name: id })),
      estimate_versions: [
        { ...version, id: "v2", version_number: 2 },
        { ...version, id: "v1", version_number: 1, total_ht_cents: 7000 },
        { ...version, id: "v3", project_id: "b", version_number: 1, content_revision: 6 },
      ],
      affaire_accepted_quotes: ["c", "c", "d"].map((project_id, id) => ({
        id,
        project_id,
        currency: "EUR",
        total_ht_cents: 5000,
      })),
      purchase_orders: [1500, 1000].map((total_ht_cents, id) => ({ id, project_id: "a", total_ht_cents })),
    };
    const eq = vi.fn().mockReturnThis();
    const included = vi.fn().mockReturnThis();
    mocks.from.mockImplementation((table: string) => ({
      select: vi.fn().mockReturnThis(),
      eq,
      in: included,
      not: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      range: async () => ({ data: tables[table], count: tables[table].length, error: null }),
      maybeSingle: async () => ({ data: null, error: null }),
    }));
    const { sources } = await financeData();
    expect(eq).toHaveBeenCalledWith("status", "accepted");
    expect(included).toHaveBeenCalledWith("status", ["confirmed", "received"]);
    expect(sources).toMatchObject([
      { id: "a", sales: 12000, cost: 9000, orders: 2500, orderCount: 2 },
      { id: "b", sales: 12000, cost: null },
      { id: "d", sales: 5000, cost: null },
      { id: "c", sales: null, cost: null },
    ]);
  });
  it("prend l’auteur dans la session et traite la concurrence sans écraser", async () => {
    mocks.rpc.mockReturnValue({ maybeSingle: async () => ({ data: null, error: null }) });
    expect((await writeFinancePlan("societe", "ancienne", plan)).error).toMatch(/autre version/);
    expect(mocks.rpc).toHaveBeenCalledWith("save_finance_plan", {
      p_actor: "membre",
      p_tenant: "societe",
      p_expected: "ancienne",
      p_plan: plan,
    });
  });
});
