import { beforeEach, describe, expect, it, vi } from "vitest";

// Reprise des prix (docs/metier/reprise-des-prix.md), écriture : « Reprendre les PU vendus à l'identique » n'agit que si
// l'appel le demande. Un client de l'API écrit avant l'option (champ absent) garde la reprise d'avant : les saisies
// seulement. Le lecteur, le calcul du PU repris et l'écrivain de lot sont remplacés ici ; le plan, lui, est le vrai.

const mocks = vi.hoisted(() => ({
  executeEstimateBatch: vi.fn(),
  computeReusedPus: vi.fn(),
  items: new Map<string, unknown[]>(),
}));

vi.mock("@/lib/ai/decisions", () => ({ getOpenAiDecisionsCapability: vi.fn(() => ({ status: "unavailable", message: "Indisponible." })) }));
vi.mock("@/lib/ai/request-settings-server", () => ({ readAiRequestOptions: vi.fn(async () => ({ defaultSource: null, options: {} })) }));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: vi.fn(async () => false) }));
vi.mock("@/lib/estimates/price-reuse-arbitration", () => ({ arbitratePriceReuseLines: vi.fn() }));
vi.mock("@/lib/estimates/batch", () => ({ executeEstimateBatch: mocks.executeEstimateBatch }));
vi.mock("@/lib/estimates/price-reuse-sold-pu-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/estimates/price-reuse-sold-pu-server")>()),
  computeReusedPus: mocks.computeReusedPus,
}));
vi.mock("@/lib/estimates/section-copy-read-server", () => ({
  readAllItemsForCopy: vi.fn(async (_supabase: unknown, _tenant: string, version: { id: string }) => mocks.items.get(version.id) ?? []),
}));
vi.mock("@/lib/estimates/server-context", () => {
  const rows = { data: [], error: null };
  const query = {
    select: () => query, eq: () => query, in: () => query, maybeSingle: async () => ({ data: null, error: null }),
    then: (resolve: (value: typeof rows) => unknown) => resolve(rows),
  };
  return {
    getAuthenticatedContext: vi.fn(async () => ({ supabase: { from: () => query }, tenantId: "tenant", userId: "owner" })),
    getVersionAccessOrThrow: vi.fn(async (_supabase: unknown, id: string) => ({
      version: { id, updated_at: "2026-12-08T10:00:00Z", status: "draft", calc_engine_version: 3, tax_rate_bp: 2000,
        sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2 },
      project: { id: `project-${id}`, user_id: "owner", name: "Affaire fictive" },
    })),
    assertDraftStatus: vi.fn(),
  };
});

import { applyPriceReuse, previewPriceReuse } from "@/lib/estimates/price-reuse-server";

const TARGET = "10000000-0000-4000-8000-000000000001";
const REFERENCE = "20000000-0000-4000-8000-000000000001";
const LINE = "10000000-0000-4000-8000-000000000011";
const SOURCE = "20000000-0000-4000-8000-000000000011";

const line = (id: string, version: string, extra: Record<string, unknown>) => ({
  id, version_id: version, item_type: "line", parent_id: null, position: 1, title: "Tube cuivre Ø22x1", unit_code: "ml",
  pricing_status: "priced", line_nature: "supply_only", unit_price_ht_cents: 0, supply_type_id: null, k_fo: 1,
  fo_provision: 1, h_mo_per_unit: null, h_mo_atelier_per_unit: null, h_mo_chantier_per_unit: null, h_mo_majoration: 1,
  k_mo: 1, k_mo_atelier: null, k_mo_chantier: null, labor_role_id: null, labor_role_atelier_id: null,
  labor_role_chantier_id: null, selected_supplier_price_id: null, fo_price_origin: null, imposed_pu_ht_cents: null,
  pu_ht_cents: 0, ...extra,
});

const apply = (extra: Record<string, unknown> = {}) => applyPriceReuse(TARGET, {
  reference_version_id: REFERENCE, reference_updated_at: "2026-12-08T10:00:00Z", target_updated_at: "2026-12-08T10:00:00Z",
  operation_key: "30000000-0000-4000-8000-000000000001", selections: [{ line_id: LINE, reference_line_id: SOURCE }], ...extra,
}, "2026-12-08T10:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.items.set(TARGET, [line(LINE, TARGET, {})]);
  // Sold at 29,55 € with c_FO 1 ; the same inputs give 33,38 € in the target quote.
  mocks.items.set(REFERENCE, [line(SOURCE, REFERENCE, { unit_price_ht_cents: 2955, pu_ht_cents: 2955 })]);
  mocks.computeReusedPus.mockResolvedValue(new Map([[SOURCE, 3338]]));
  mocks.executeEstimateBatch.mockImplementation(async (versionId: string, operations: Array<{ id: string }>) => ({
    committed: true, version: { id: versionId, updated_at: "2026-12-08T10:01:00Z" },
    results: operations.map((operation, index) => ({ index, op: "update", status: "ok", data: { item: { id: operation.id, pu_ht_cents: 3338 } } })),
  }));
});

describe("price reuse apply, sold unit prices", () => {
  it("keeps today's reuse when the API call does not ask for the sold prices", async () => {
    const result = await apply();
    expect(mocks.computeReusedPus).not.toHaveBeenCalled();
    expect(mocks.executeEstimateBatch.mock.calls[0][1][0].data).toMatchObject({ unit_price_ht_cents: 2955, imposed_pu_ht_cents: null });
    expect(result.lines).toEqual([expect.objectContaining({ line_id: LINE, pu_imposed: false })]);
  });

  it("imposes the sold PU when asked and the reused inputs give another PU here", async () => {
    const result = await apply({ reuse_sold_pu: true });
    expect(mocks.executeEstimateBatch.mock.calls[0][1][0].data).toMatchObject({ unit_price_ht_cents: 2955, imposed_pu_ht_cents: 2955 });
    expect(result.lines).toEqual([expect.objectContaining({ line_id: LINE, pu_imposed: true })]);
  });

  it("copies the imposed PU of the reference as is, whatever the option", async () => {
    mocks.items.set(REFERENCE, [line(SOURCE, REFERENCE, { unit_price_ht_cents: 2955, pu_ht_cents: 2800, imposed_pu_ht_cents: 2800 })]);
    await apply();
    expect(mocks.executeEstimateBatch.mock.calls[0][1][0].data).toMatchObject({ imposed_pu_ht_cents: 2800 });
  });
});

// Revue Codex (P2, PR #1054) : la comparaison et la reprise calculent le PU de chaque article seul, par le vrai calcul.
// Mille articles à Q 0,001 et 30 000 € de PR (30 000 € au total dans la référence) se comparent et se reprennent.
describe("price reuse of a thousand articles, sold unit prices computed line by line", () => {
  const id = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

  beforeEach(async () => {
    const actual = await vi.importActual<typeof import("@/lib/estimates/price-reuse-sold-pu-server")>(
      "@/lib/estimates/price-reuse-sold-pu-server");
    mocks.computeReusedPus.mockImplementation(actual.computeReusedPus);
    const titles = Array.from({ length: 1000 }, (_, n) => `Tube acier DN${n + 1}`);
    mocks.items.set(TARGET, titles.map((title, n) => line(id("10000000", n + 1), TARGET, { title })));
    mocks.items.set(REFERENCE, titles.map((title, n) => line(id("20000000", n + 1), REFERENCE, {
      title, quantity: 0.001, unit_price_ht_cents: 3_000_000, pu_ht_cents: 3_000_000 })));
  });

  it("compares them, marks the sold PUs, and imposes them on apply", async () => {
    const preview = await previewPriceReuse(TARGET, { reference_version_id: REFERENCE });
    expect(preview.references).toHaveLength(1000);
    expect(new Set(preview.references.map((reference) => reference.reused_pu_ht_cents))).toEqual(new Set([3_900_000]));

    await apply({ reuse_sold_pu: true,
      selections: Array.from({ length: 1000 }, (_, n) => ({ line_id: id("10000000", n + 1), reference_line_id: id("20000000", n + 1) })) });
    const operations = mocks.executeEstimateBatch.mock.calls[0][1] as Array<{ data: { imposed_pu_ht_cents: number | null } }>;
    expect(operations).toHaveLength(1000);
    expect(new Set(operations.map((operation) => operation.data.imposed_pu_ht_cents))).toEqual(new Set([3_000_000]));
  });
});
