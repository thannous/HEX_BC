import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/role-policy-server", () => import("@/test/default-role-policy"));

// Création d'un brouillon depuis un import DPGF dont les PU de vente sont imposés : le vrai moteur 3 calcule le pied
// que la création persiste. Seuls la lecture du contexte (rôles, ventilation) et la RPC sont remplacées.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));

const { serviceRoleRpc } = vi.hoisted(() => ({ serviceRoleRpc: vi.fn() }));

vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: vi.fn(() => ({ rpc: serviceRoleRpc })),
}));

vi.mock("@/lib/estimates/version-totals", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/estimates/version-totals")>();
  const { computeVersionBreakdown } = await import("@/lib/estimates/engine/compute");
  const { buildEstimateV3Input } = await import("@/lib/estimates/v3-persistence");
  return {
    ...actual,
    calculateEstimateV3SnapshotForItems: vi.fn(async ({ version, lineItems }: {
      version: Parameters<typeof buildEstimateV3Input>[0]["version"];
      lineItems: Parameters<typeof buildEstimateV3Input>[0]["lines"];
    }) => ({
      breakdown: computeVersionBreakdown({
        calcEngineVersion: 3,
        v3: buildEstimateV3Input({ version, lines: lineItems, laborRatesById: new Map(), laborSplitEnabled: false }),
      }),
    })),
  };
});

import { normalizeMappedRowsForEstimateCreation } from "@/lib/affaires/import-flow";
import { toRpcImportItems } from "@/lib/affaires/import-flow-server";

import { persistCanonicalEstimate } from "./canonical-creation";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const USER_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const IMPORT_ID = "55555555-5555-4555-8555-555555555555";

const POLICY_THREE = {
  tenant_id: TENANT_ID,
  new_estimate_calc_engine: 3,
  default_sale_coefficient_fo: 1.3,
  default_sale_coefficient_mo: 1.2,
  allowed_tax_rates_bp: [2000, 1000, 550, 210],
};

function chain(result: unknown) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in"]) builder[method] = vi.fn(() => builder);
  builder.maybeSingle = vi.fn().mockResolvedValue({ data: result, error: null });
  builder.then = (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null });
  return builder;
}

const supabase = {
  from: vi.fn((table: string) => {
    if (table === "tenant_calc_policies") return chain(POLICY_THREE);
    if (table === "supply_types" || table === "labor_roles") return chain(null);
    throw new Error(`Table inattendue : ${table}`);
  }),
};

function row(id: string, rowIndex: number, mapped: Record<string, unknown>) {
  return { id, payload: { row_index: rowIndex, mapped_row: { designation: `Poste ${id}`, ...mapped } } };
}

describe("brouillon créé depuis des PU de vente imposés", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceRoleRpc.mockResolvedValue({
      data: { project: { id: PROJECT_ID }, version: { id: "44444444-4444-4444-8444-444444444444" } },
      error: null,
    });
  });

  it("persiste chaque PU imposé et un total HT égal, au centime, à la somme attendue", async () => {
    const normalized = normalizeMappedRowsForEstimateCreation([
      row("N1", 1, { designation: "Réseau EF", quantity: "12,5", unit: "ml", imposed_pu_ht: "174,59" }),
      row("N2", 2, { designation: "WC suspendu", quantity: 3, unit: "u", imposed_pu_ht: 1250 }),
      row("N3", 3, { designation: "Calorifuge", quantity: "0,333", unit: "m2", imposed_pu_ht: "19,99" }),
      row("N4", 4, { designation: "Essais", quantity: 1, unit: "ens", imposed_pu_ht: "" }),
      row("N5", 5, { designation: "Dévoiement", quantity: 1, unit: "ens", imposed_pu_ht: "Réserve" }),
      // Un prix fourniture et des heures restent les saisies de la ligne ; le PU imposé fait le prix de vente.
      row("N6", 6, { designation: "Nourrice", quantity: 2, unit: "u", unit_price_ht: 80, imposed_pu_ht: "310,00" }),
    ], { marginMultiplier: 1, defaultTaxRateBp: 2000, entry: "preview", engine: 3,
      saleCoefficientFo: 1.3, saleCoefficientMo: 1.2 });
    const expectedTotalCents = 218_238 + 375_000 + 666 + 62_000;
    expect(normalized.imposedPu?.imposedTotalHtCents).toBe(expectedTotalCents);

    await persistCanonicalEstimate({
      supabase: supabase as never,
      tenantId: TENANT_ID,
      actorUserId: USER_ID,
      project: { kind: "new", id: PROJECT_ID, name: "Affaire fictive" },
      expectedCalcEngineVersion: 3,
      version: { sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2 },
      source: {
        kind: "import",
        engine: 3,
        importId: IMPORT_ID,
        mappingId: null,
        filename: "offre-plomberie.xlsx",
        items: toRpcImportItems(normalized.validItems),
      },
    });

    const payload = serviceRoleRpc.mock.calls[0]?.[1] as {
      p_version_payload: Record<string, unknown>;
      p_items: Array<Record<string, unknown>>;
    };
    const lines = payload.p_items.filter((item) => item.item_type === "line");
    expect(lines.map((line) => [line.title, line.pricing_status, line.imposed_pu_ht_cents ?? null, line.pu_ht_cents,
      line.line_total_ht_cents])).toEqual([
      ["Réseau EF", "priced", 17_459, 17_459, 218_238],
      ["WC suspendu", "priced", 125_000, 125_000, 375_000],
      ["Calorifuge", "priced", 1_999, 1_999, 666],
      ["Essais", "not_priced", null, null, 0],
      ["Dévoiement", "not_priced", null, null, 0],
      ["Nourrice", "priced", 31_000, 31_000, 62_000],
    ]);
    expect(lines.find((line) => line.title === "Nourrice")).toMatchObject({ unit_price_ht_cents: 8_000 });
    expect(lines.find((line) => line.title === "Dévoiement")?.source_metadata).toMatchObject({ dpgf_reserve: true });
    expect(payload.p_version_payload).toMatchObject({
      calc_engine_version: 3,
      gross_ht_cents: expectedTotalCents,
      total_ht_cents: expectedTotalCents,
    });
    expect(lines.reduce((sum, line) => sum + Number(line.line_total_ht_cents), 0)).toBe(expectedTotalCents);
  });
});
