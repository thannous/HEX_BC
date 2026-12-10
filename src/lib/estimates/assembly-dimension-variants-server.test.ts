import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));
vi.mock("@/lib/estimates/server-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/estimates/assemblies-server", () => ({ createEstimateAssembly: vi.fn() }));
vi.mock("@/lib/estimates/estimate-assembly-helpers", () => ({
  loadEstimateAssemblyOrThrow: vi.fn(),
  loadEstimateAssemblyItems: vi.fn(),
  loadEstimateAssemblyMembers: vi.fn(),
}));

import { createEstimateAssembly } from "@/lib/estimates/assemblies-server";
import {
  createDimensionVariants,
  getDimensionVariantProposal,
} from "@/lib/estimates/assembly-dimension-variants-server";
import {
  loadEstimateAssemblyItems,
  loadEstimateAssemblyMembers,
  loadEstimateAssemblyOrThrow,
} from "@/lib/estimates/estimate-assembly-helpers";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { ApiError } from "@/lib/http/api-error";

const TENANT = "tenant-1";
const MODEL = "00000000-0000-4000-8000-000000000001";
const LINE_TUBE = "00000000-0000-4000-8000-0000000000a1";
const LINE_SUPPORT = "00000000-0000-4000-8000-0000000000a2";
const TUBE_20 = "00000000-0000-4000-8000-0000000000b1";
const TUBE_25 = "00000000-0000-4000-8000-0000000000b2";
const TUBE_32 = "00000000-0000-4000-8000-0000000000b3";
const SUPPORT = "00000000-0000-4000-8000-0000000000b4";
const DRAFT = "00000000-0000-4000-8000-0000000000b5";
const TUBE_40 = "00000000-0000-4000-8000-0000000000b6";
const COLLAR_20 = "00000000-0000-4000-8000-0000000000b7";
const COLLAR_25 = "00000000-0000-4000-8000-0000000000b8";
const COLLAR_50 = "00000000-0000-4000-8000-0000000000b9";

function product(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, reference: null, workbook_source_reference: null, designation: "Article fictif", material: "Acier fictif",
    dimensions: null, unit: "u", unit_price_cents: 100, reference_price_validation_id: null,
    labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null,
    is_active: true, catalogue_status: "validated", ...overrides,
  };
}
const tube = (id: string, size: string, overrides: Record<string, unknown> = {}) =>
  product(id, { workbook_source_reference: `Tub.FICT.${size}`, designation: `Tube fictif DN${size}`, dimensions: `DN${size}`, unit: "ml", ...overrides });

const products = [
  tube(TUBE_20, "20"),
  tube(TUBE_25, "25", { labor_hours_per_unit: "0.2500", default_k_fo: "1.130000" }),
  tube(TUBE_32, "32"),
  tube(TUBE_40, "40"),
  product(SUPPORT, { designation: "Support fictif" }),
  product(COLLAR_20, { designation: "Collier fictif DN20", dimensions: "DN20" }),
  product(COLLAR_25, { designation: "Collier fictif DN25", dimensions: "DN25" }),
  product(COLLAR_50, { designation: "Collier fictif DN50", dimensions: "DN50" }),
  tube(DRAFT, "50", { catalogue_status: "draft" }),
  // Another company's article: never read.
  tube("other-tenant", "50", { tenant_id: "tenant-2" }),
];

type Filter = { column: string; op: string; value: unknown };
const calls: Array<{ table: string; filters: Filter[]; update?: unknown }> = [];
// The model as the database holds it when the family label is written, and the errors the next writes meet.
const database: { modelMetadata: Record<string, unknown>; modelReadError: unknown; modelUpdateError: unknown } = {
  modelMetadata: {}, modelReadError: null, modelUpdateError: null,
};

function rowsFor(table: string, filters: Filter[]) {
  const matches = (row: Record<string, unknown>) => filters.every(({ column, op, value }) => {
    if (column === "tenant_id") return (row.tenant_id ?? TENANT) === value;
    if (op === "eq") return row[column] === value;
    if (op === "in") return (value as unknown[]).includes(row[column]);
    if (op === "not.is.null") return row[column] !== null;
    return true;
  });
  if (table === "products") return products.filter(matches);
  if (table === "estimate_assemblies") {
    return [
      { id: "existing", name: "Réseau fictif DN32", source_metadata: {} },
      { id: MODEL, name: "Réseau fictif DN20", source_metadata: database.modelMetadata },
    ].filter(matches);
  }
  if (table === "labor_roles") return [{ id: "role-1", user_id: "user-1", is_active: true }].filter(matches);
  return [];
}

function fakeSupabase() {
  return {
    from(table: string) {
      const call: { table: string; filters: Filter[]; update?: unknown } = { table, filters: [] };
      calls.push(call);
      const builder = {
        select: () => builder,
        update: (value: unknown) => { call.update = value; return builder; },
        eq: (column: string, value: unknown) => { call.filters.push({ column, op: "eq", value }); return builder; },
        in: (column: string, value: unknown) => { call.filters.push({ column, op: "in", value }); return builder; },
        not: (column: string, op: string, value: unknown) => { call.filters.push({ column, op: `not.${op}.${String(value)}`, value }); return builder; },
        order: () => builder,
        range: () => builder,
        maybeSingle: () => Promise.resolve(table === "estimate_assemblies" && database.modelReadError
          ? { data: null, error: database.modelReadError }
          : { data: rowsFor(table, call.filters)[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) => {
          if (call.update) {
            return Promise.resolve({ data: null, error: table === "estimate_assemblies" ? database.modelUpdateError : null }).then(resolve);
          }
          const data = rowsFor(table, call.filters);
          return Promise.resolve({ data, error: null, count: data.length }).then(resolve);
        },
      };
      return builder;
    },
  };
}

function modelLine(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, assembly_id: MODEL, tenant_id: TENANT, position: 1, title: "Ligne", unit: "u", cost_type: "material",
    default_quantity: 1, h_mo: 0, k_fo: 1, k_mo: 1, labor_role_id: null, supply_type_id: null, unit_cost_ht_cents: 0,
    loss_coeff_bp: 0, yield_value: null, yield_unit: null, source_metadata: {}, product_id: null,
    created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...overrides,
  };
}

beforeEach(() => {
  calls.length = 0;
  Object.assign(database, { modelMetadata: { kind: "costing_workbook_kit" }, modelReadError: null, modelUpdateError: null });
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    supabase: fakeSupabase(), tenantId: TENANT, userId: "user-1", tenantRole: "engineer",
  } as never);
  vi.mocked(loadEstimateAssemblyOrThrow).mockResolvedValue({
    id: MODEL, tenant_id: TENANT, name: "Réseau fictif DN20", description: "Réseau fictif", unit: "ml",
    reference_code: "KIT-FICT-20", source_metadata: { kind: "costing_workbook_kit" },
  } as never);
  vi.mocked(loadEstimateAssemblyItems).mockResolvedValue([
    modelLine(LINE_TUBE, { position: 1, title: "Tube fictif DN20", unit: "ml", product_id: TUBE_20, default_quantity: 2, h_mo: 0.5 }),
    modelLine(LINE_SUPPORT, { position: 2, title: "Support fictif", product_id: SUPPORT, default_quantity: 3 }),
  ] as never);
  vi.mocked(loadEstimateAssemblyMembers).mockResolvedValue([] as never);
  vi.mocked(createEstimateAssembly).mockReset();
  vi.mocked(createEstimateAssembly).mockImplementation(async (input) => ({ assembly: { id: `created-${input.name}`, name: input.name } }) as never);
});
afterEach(() => vi.restoreAllMocks());

describe("getDimensionVariantProposal", () => {
  it("uses the ouvrage's unit to exclude sizes available only for the collar", async () => {
    vi.mocked(loadEstimateAssemblyItems).mockResolvedValue([
      modelLine(LINE_TUBE, { unit: "ml", product_id: TUBE_20 }),
      modelLine(LINE_SUPPORT, { position: 2, product_id: COLLAR_20 }),
    ] as never);

    const proposal = await getDimensionVariantProposal(MODEL);

    expect(proposal.dimensions.map(({ label }) => label)).toEqual(["DN25", "DN32", "DN40"]);
    expect(proposal.lines[1].cells[0]).toMatchObject({ status: "found", product_id: COLLAR_25 });
  });

  it("reads the active company's validated articles only and flags a name already taken", async () => {
    const proposal = await getDimensionVariantProposal(MODEL);

    expect(proposal.dimensions.map(({ label, name, name_taken }) => ({ label, name, name_taken }))).toEqual([
      { label: "DN25", name: "Réseau fictif DN25", name_taken: false },
      { label: "DN32", name: "Réseau fictif DN32", name_taken: true },
      { label: "DN40", name: "Réseau fictif DN40", name_taken: false },
    ]);
    expect(proposal.lines[0].cells.map((cell) => cell.product_id)).toEqual([TUBE_25, TUBE_32, TUBE_40]);
    for (const call of calls) expect(call.filters).toContainEqual({ column: "tenant_id", op: "eq", value: TENANT });
    const pool = calls.find((call) => call.table === "products" && call.filters.some((filter) => filter.column === "catalogue_status"));
    expect(pool?.filters).toEqual(expect.arrayContaining([
      { column: "is_active", op: "eq", value: true },
      { column: "catalogue_status", op: "eq", value: "validated" },
    ]));
  });

  it("names the model's sub-ouvrages, repeated as they are in each kit", async () => {
    vi.mocked(loadEstimateAssemblyMembers).mockResolvedValue([
      { child_assembly_id: "child-1", quantity: 2, position: 1, child_assembly: { id: "child-1", name: "Calorifuge fictif DN20" } },
      { child_assembly_id: "child-2", quantity: 1, position: 2, child_assembly: null },
    ] as never);
    const proposal = await getDimensionVariantProposal(MODEL);
    expect(proposal.members).toEqual([
      { child_assembly_id: "child-1", name: "Calorifuge fictif DN20", quantity: 2 },
      { child_assembly_id: "child-2", name: "Ouvrage indisponible", quantity: 1 },
    ]);
  });

  it("refuses a reader who cannot write ouvrages", async () => {
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: fakeSupabase(), tenantId: TENANT, userId: "user-1", tenantRole: "viewer",
    } as never);
    await expect(getDimensionVariantProposal(MODEL)).rejects.toBeInstanceOf(ApiError);
  });
});

describe("createDimensionVariants", () => {
  const kit = (dimension: string, name: string, tubeProduct: string | null) => ({
    dimension,
    name,
    lines: [
      { model_item_id: LINE_TUBE, product_id: tubeProduct, quantity: 4 },
      { model_item_id: LINE_SUPPORT, product_id: SUPPORT, quantity: 3 },
    ],
  });

  it("creates each kit with its family label, skips a taken name and reports a failed write", async () => {
    vi.mocked(createEstimateAssembly).mockImplementation(async (input) => {
      if (input.name === "Réseau fictif DN40 bis") {
        throw new ApiError({ status: 500, code: "INTERNAL", message: "Écriture refusée." });
      }
      return { assembly: { id: `created-${input.name}`, name: input.name } } as never;
    });

    const result = await createDimensionVariants(MODEL, {
      kits: [
        kit("DN25", "Réseau fictif DN25", TUBE_25),
        kit("DN32", "Réseau fictif DN32", TUBE_32),
        kit("DN40", "Réseau fictif DN40 bis", null),
      ],
    });

    expect(result.created).toEqual([{ id: "created-Réseau fictif DN25", name: "Réseau fictif DN25", dimension: "DN25", rounded_hours: [] }]);
    expect(result.not_created).toEqual([
      { name: "Réseau fictif DN32", dimension: "DN32", reason: "name_taken", message: expect.any(String) },
      { name: "Réseau fictif DN40 bis", dimension: "DN40", reason: "write_failed", message: "Écriture refusée." },
    ]);

    const [first, firstOptions] = vi.mocked(createEstimateAssembly).mock.calls[0];
    expect(firstOptions).toEqual({ sourceMetadata: { dimension_family: { key: MODEL, dimension: "DN25" } } });
    expect(first).toMatchObject({ name: "Réseau fictif DN25", description: "Réseau fictif", unit: "ml", members: [] });
    expect(first).not.toHaveProperty("reference_code", "KIT-FICT-20");
    // The sibling's hours per unit × 4 and its K FO; the support kept as the model has it.
    expect(first.items).toEqual([
      expect.objectContaining({ position: 1, product_id: TUBE_25, title: "Tube fictif DN25", default_quantity: 4, h_mo: 1, k_fo: 1.13 }),
      expect.objectContaining({ position: 2, product_id: SUPPORT, title: "Support fictif", default_quantity: 3 }),
    ]);
    // The taken name was never written: the second write is the DN40 kit, its tube left to choose.
    expect(createEstimateAssembly).toHaveBeenCalledTimes(2);
    const [, second] = vi.mocked(createEstimateAssembly).mock.calls.map(([input]) => input);
    expect(second.items[0]).toMatchObject({ unit_cost_ht_cents: 0, title: "Tube fictif DN20 – DN40", source_metadata: expect.objectContaining({ article_to_choose: true }) });
    // The schema reads a null article as none.
    expect(second.items[0].product_id ?? null).toBeNull();

    // The model gets the family key once a kit exists, its own metadata kept.
    const modelUpdate = calls.find((call) => call.table === "estimate_assemblies" && call.update);
    expect(modelUpdate?.update).toEqual({
      source_metadata: { kind: "costing_workbook_kit", dimension_family: { key: MODEL, dimension: "DN20" } },
    });
    expect(modelUpdate?.filters).toEqual(expect.arrayContaining([
      { column: "tenant_id", op: "eq", value: TENANT },
      { column: "id", op: "eq", value: MODEL },
    ]));
  });

  it("refuses an article of another company or a draft article before creating anything", async () => {
    await expect(createDimensionVariants(MODEL, { kits: [kit("DN25", "Réseau fictif DN25", "other-tenant")] }))
      .rejects.toMatchObject({ code: "DIMENSION_VARIANT_ARTICLE_NOT_FOUND" });
    await expect(createDimensionVariants(MODEL, { kits: [kit("DN25", "Réseau fictif DN25", DRAFT)] }))
      .rejects.toMatchObject({ code: "DIMENSION_VARIANT_ARTICLE_UNAVAILABLE" });
    await expect(createDimensionVariants(MODEL, {
      kits: [{ dimension: "DN25", name: "Réseau fictif DN25", lines: [{ model_item_id: "00000000-0000-4000-8000-0000000000ff", product_id: null, quantity: 1 }] }],
    })).rejects.toMatchObject({ code: "DIMENSION_VARIANT_LINE_UNKNOWN" });
    expect(createEstimateAssembly).not.toHaveBeenCalled();
  });

  it("refuses a size it does not propose, the model's own or the same size twice, before creating anything", async () => {
    await expect(createDimensionVariants(MODEL, { kits: [kit("DN50", "Réseau fictif DN50", TUBE_25)] }))
      .rejects.toMatchObject({ status: 400, code: "DIMENSION_VARIANT_DIMENSION_UNKNOWN" });
    await expect(createDimensionVariants(MODEL, { kits: [kit("dn 20", "Réseau fictif bis", TUBE_20)] }))
      .rejects.toMatchObject({ status: 400, code: "DIMENSION_VARIANT_DIMENSION_MODEL" });
    await expect(createDimensionVariants(MODEL, { kits: [kit("DN25", "Réseau fictif DN25", TUBE_25), kit("dn25", "Réseau fictif DN25 bis", TUBE_25)] }))
      .rejects.toMatchObject({ status: 400, code: "DIMENSION_VARIANT_DIMENSION_DUPLICATE" });
    expect(createEstimateAssembly).not.toHaveBeenCalled();
  });

  it("writes the size the proposal spells, and reports the zero total for a zero quantity", async () => {
    const result = await createDimensionVariants(MODEL, {
      kits: [{ ...kit("dn 25", "Réseau fictif DN25", TUBE_25), lines: [
        { model_item_id: LINE_TUBE, product_id: TUBE_25, quantity: 0 },
        { model_item_id: LINE_SUPPORT, product_id: SUPPORT, quantity: 3 },
      ] }],
    });
    expect(result.created).toEqual([{
      id: "created-Réseau fictif DN25",
      name: "Réseau fictif DN25",
      dimension: "DN25",
      rounded_hours: [{
        position: 1,
        title: "Tube fictif DN25",
        message: "Avec une quantité nulle, le temps de pose total est de 0 h. Les heures par unité sont conservées.",
      }],
    }]);
    expect(vi.mocked(createEstimateAssembly).mock.calls[0][1]).toEqual({ sourceMetadata: { dimension_family: { key: MODEL, dimension: "DN25" } } });
  });

  it("reads the model again before labelling it, and leaves a label written meanwhile", async () => {
    database.modelMetadata = { kind: "costing_workbook_kit", dimension_family: { key: "origin", dimension: "DN20" }, note: "écrite entre-temps" };
    const result = await createDimensionVariants(MODEL, { kits: [kit("DN25", "Réseau fictif DN25", TUBE_25)] });
    expect(result.created).toHaveLength(1);
    expect(calls.find((call) => call.table === "estimate_assemblies" && call.update)).toBeUndefined();
  });

  it("keeps the kits created and logs a failed label read or write", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    database.modelUpdateError = { code: "42501", message: "refusé" };
    const written = await createDimensionVariants(MODEL, { kits: [kit("DN25", "Réseau fictif DN25", TUBE_25)] });
    expect(written.created).toHaveLength(1);
    expect(calls.find((call) => call.table === "estimate_assemblies" && call.update)?.update).toEqual({
      source_metadata: { kind: "costing_workbook_kit", dimension_family: { key: MODEL, dimension: "DN20" } },
    });
    expect(log).toHaveBeenCalledWith("estimate.assembly.dimension_family_label_failed", expect.objectContaining({ assembly_id: MODEL }));

    log.mockClear();
    calls.length = 0;
    Object.assign(database, { modelReadError: { code: "57014", message: "délai dépassé" }, modelUpdateError: null });
    const read = await createDimensionVariants(MODEL, { kits: [kit("DN40", "Réseau fictif DN40", TUBE_40)] });
    expect(read.created).toHaveLength(1);
    expect(calls.find((call) => call.table === "estimate_assemblies" && call.update)).toBeUndefined();
    expect(log).toHaveBeenCalledWith("estimate.assembly.dimension_family_label_failed", expect.objectContaining({ assembly_id: MODEL }));
  });
});
