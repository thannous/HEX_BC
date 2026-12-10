import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { POST } from "@/app/api/catalogue/workbook-import/kits/route";
import type { CostingWorkbookKitsReport } from "@/lib/catalogue/costing-workbook-kits-contract";
import { createFakeSupabase, fakeMembership, type FakeRow } from "@/lib/material-requests/server.test-utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Failure modes of the kits import (« Kits » and « Kits_Lignes » of the costing workbook) as ouvrages.
 * The lines are one insert into estimate_assembly_items, priced and rolled up by triggers pgTAP proves. Companies,
 * articles, roles and kits are invented.
 *  1. A line is linked to another company's article, or a homonym there makes it ambiguous; a component the catalogue
 *     does not hold is dropped silently instead of kept and listed.
 *  2. A kit an ouvrage of the library already bears is created again, or a name already taken makes the kit fail.
 *  3. A labour type is paid at another user's role, or at a role the office did not choose.
 *  4. The preview writes, or the confirmation writes without the preview's token.
 *  5. An ouvrage whose lines are refused stays half written.
 *  6. A viewer creates ouvrages.
 *  7. A resolved line keeps the workbook's price instead of following its article's reference price, or the preview
 *     hides the lines whose workbook price differs from it and the articles without one.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "10000000-0000-4000-8000-000000000002";
const ADMIN = "20000000-0000-4000-8000-000000000001";
const VIEWER = "20000000-0000-4000-8000-000000000002";
const TUBE = "90000000-0000-4000-8000-000000000001";
const COLLIER = "90000000-0000-4000-8000-000000000002";
const MONTEUR = "70000000-0000-4000-8000-000000000001";
const SOUDEUR = "70000000-0000-4000-8000-000000000002";
const FOREIGN_MONTEUR = "70000000-0000-4000-8000-000000000009";

const KITS = [
  ["ID_kit", "Désignation", "U", "Famille", "Statut", "État chiffrage"],
  ["K_TUB_20", "Tuyauterie fictive DN20", "ml", "Tuyauterie", "Actif", "A_VALIDER"],
  ["K_VAN_15", "Vanne fictive DN15", "U", "Robinetterie", "Actif", "A_VALIDER"],
  ["K_EXISTANT", "Kit déjà importé", "U", null, "Actif", null],
];
const LINES = [
  ["ID_kit", "ID_comp", "Désignation", "Dimension", "Qte", "U", "PR. FO", "Type FO", "K FO", "h MO", "Type MO", "K MO"],
  ["K_TUB_20", "TUB.F.20", "Tube - Inox fictif", "DN20", 1, "ml", 4.31, "I4L", 1, 0.25, "MON", 1],
  ["K_TUB_20", "COL.F.20", "Collier fictif", "DN20", 2, "U", 0.5, "ZZZ", 1, 0.05, "SOU", 1],
  ["K_VAN_15", "VAN.F.15", "Vanne - Laiton fictif", "DN15", 1, "U", 12, null, 1, 0.5, "MON", 1],
  ["K_EXISTANT", "TUB.F.20", "Tube - Inox fictif", "DN20", 1, "ml", 4.31, null, 1, 0, null, 1],
];

function product(id: string, reference: string, extra: FakeRow = {}): FakeRow {
  // By default the article's reference price is the workbook's PR FO of the tube (4,31 €).
  return {
    id, tenant_id: TENANT, reference, workbook_source_reference: null, designation: `Fiche ${reference}`, unit: "ml", is_active: true,
    unit_price_cents: 431, reference_price_validation_id: null, ...extra,
  };
}
function role(id: string, name: string, extra: FakeRow = {}): FakeRow {
  return { id, tenant_id: TENANT, user_id: ADMIN, name, hourly_rate_cents: 5000, position: 1, is_active: true, ...extra };
}

const PRODUCTS = [
  product(TUBE, "TUB.F.20"),
  // The valve exists only in another company (1).
  product("90000000-0000-4000-8000-000000000008", "VAN.F.15", { tenant_id: OTHER_TENANT }),
  // Another company's homonym of the tube must not make it ambiguous (1).
  product("90000000-0000-4000-8000-000000000007", "TUB.F.20", { tenant_id: OTHER_TENANT }),
];

type SeedOptions = {
  userId?: string;
  products?: FakeRow[];
  refuseInsert?: (table: string, values: unknown) => string | false;
  beforeDelete?: Parameters<typeof createFakeSupabase>[0]["beforeDelete"];
  beforeRead?: Parameters<typeof createFakeSupabase>[0]["beforeRead"];
};

function seed(options: SeedOptions = {}) {
  const fake = createFakeSupabase({
    userId: options.userId ?? ADMIN,
    refuseInsert: options.refuseInsert,
    beforeRead: options.beforeRead,
    tables: {
      tenant_memberships: [fakeMembership(ADMIN, TENANT, "admin"), fakeMembership(VIEWER, TENANT, "viewer")],
      products: options.products ?? PRODUCTS,
      supply_types: [
        { id: "80000000-0000-4000-8000-000000000001", tenant_id: TENANT, code: "I4L", name: "Inox fictif" },
      ],
      labor_roles: [
        role(MONTEUR, "Monteur"),
        role(SOUDEUR, "Soudeur", { position: 2 }),
        // Another user's role and another company's role are never used (3).
        role("70000000-0000-4000-8000-000000000008", "Monteur", { user_id: VIEWER }),
        role(FOREIGN_MONTEUR, "Monteur", { tenant_id: OTHER_TENANT }),
      ],
      estimate_assemblies: [
        { id: "30000000-0000-4000-8000-000000000001", tenant_id: TENANT, name: "Kit déjà importé", reference_code: "K_EXISTANT" },
        // The tube kit's name is taken by an ouvrage without code (2).
        { id: "30000000-0000-4000-8000-000000000002", tenant_id: TENANT, name: "Tuyauterie fictive DN20", reference_code: null },
        // Another company's ouvrage bearing the valve kit's code does not stop it (2).
        { id: "30000000-0000-4000-8000-000000000009", tenant_id: OTHER_TENANT, name: "Vanne fictive DN15", reference_code: "K_VAN_15" },
      ],
      estimate_assembly_items: [],
      estimate_assembly_members: [],
    },
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
  return fake;
}

async function send(body: unknown) {
  const response = await POST(new Request("http://localhost/api/catalogue/workbook-import/kits", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const payload = (await response.json()) as { data?: CostingWorkbookKitsReport; error?: { code: string; message: string } };
  return { status: response.status, data: payload.data, error: payload.error };
}

describe("POST /api/catalogue/workbook-import/kits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores manual K FO provenance only for an explicitly filled cell", async () => {
    const fake = seed();
    const family = fake.tables.supply_types[0];
    family.default_fo_provision = 1.10;
    const rows = [
      ["ID_kit", "ID_comp", "Désignation", "Qte", "PR. FO", "Type FO", "K FO"],
      ["K_TUB_20", "", "Fourniture imposée", 1, 100, "I4L", 1],
      ["K_TUB_20", "", "Fourniture automatique", 1, 100, "I4L", null],
    ];
    const body = { kits: KITS, kit_lines: rows };
    const preview = await send({ ...body, confirm: false });
    const confirmed = await send({ ...body, confirm: true, preview_token: preview.data?.preview_token });
    expect(confirmed.status).toBe(200);
    const [manual, automatic] = fake.tables.estimate_assembly_items;
    expect(manual).toMatchObject({ supply_type_id: family.id, k_fo: 1, unit_cost_ht_cents: 10000, source_metadata: { k_fo_manual: true } });
    expect(automatic).toMatchObject({ supply_type_id: family.id, k_fo: 1, unit_cost_ht_cents: 10000 });
    expect(automatic.source_metadata).not.toHaveProperty("k_fo_manual");
  });

  it("proposes the kits as ouvrages with their unresolved components and labour roles, and writes nothing (1, 2, 3, 4)", async () => {
    const fake = seed();

    const preview = await send({ kits: KITS, kit_lines: LINES, confirm: false, source_name: "bible-fictive.xlsm" });

    expect(preview.status).toBe(200);
    expect(fake.writes).toEqual([]);
    expect(fake.rpcArgs).toEqual([]);
    expect(preview.data).toMatchObject({ confirmed: false, to_create: 2, created: 0, already_in_library: 1, lines: 3 });
    expect(preview.data?.preview_token).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.data?.proposed).toEqual([
      { row: 2, code: "K_TUB_20", name: "Tuyauterie fictive DN20 · K_TUB_20", renamed: true, lines: 2, unresolved_lines: 1 },
      { row: 3, code: "K_VAN_15", name: "Vanne fictive DN15", renamed: false, lines: 1, unresolved_lines: 1 },
    ]);
    expect(preview.data?.unresolved_components).toEqual([
      { code: "COL.F.20", lines: 1, ambiguous: false },
      { code: "VAN.F.15", lines: 1, ambiguous: false },
    ]);
    expect(preview.data?.labor_types).toEqual([
      { code: "MON", lines: 2, labor_role_id: MONTEUR, matched_by: "name" },
      { code: "SOU", lines: 1, labor_role_id: SOUDEUR, matched_by: "name" },
    ]);
    expect(preview.data?.labor_roles).toEqual([{ id: MONTEUR, name: "Monteur" }, { id: SOUDEUR, name: "Soudeur" }]);
    expect(preview.data?.supply_types_unmatched).toEqual([{ code: "ZZZ", lines: 1 }]);
  });

  it("creates the previewed ouvrages in the active company, lines linked to their article (1, 3, 4, 7)", async () => {
    const fake = seed();
    const choice = { labor_roles: [{ labor_type: "SOU", labor_role_id: null }] };
    const preview = await send({ kits: KITS, kit_lines: LINES, confirm: false, source_name: "bible-fictive.xlsm", ...choice });
    expect(preview.data?.labor_types[1]).toEqual({ code: "SOU", lines: 1, labor_role_id: null, matched_by: "none" });

    const confirmed = await send({ kits: KITS, kit_lines: LINES, confirm: true, preview_token: preview.data?.preview_token, source_name: "bible-fictive.xlsm", ...choice });

    expect(confirmed.status).toBe(200);
    expect(confirmed.data).toMatchObject({ confirmed: true, created: 2, preview_token: null });
    const created = fake.tables.estimate_assemblies.filter((row) => row.source_metadata);
    expect(created.map(({ tenant_id, name, reference_code, created_by, ds_cents }) => ({ tenant_id, name, reference_code, created_by, ds_cents }))).toEqual([
      // 431 + 2 × 50 supply, 0.25 h × 50 € paid to the fitter; the welder's line is paid at no role.
      { tenant_id: TENANT, name: "Tuyauterie fictive DN20 · K_TUB_20", reference_code: "K_TUB_20", created_by: ADMIN, ds_cents: 431 + 100 + 1250 },
      { tenant_id: TENANT, name: "Vanne fictive DN15", reference_code: "K_VAN_15", created_by: ADMIN, ds_cents: 1200 + 2500 },
    ]);
    expect(created[0].source_metadata).toMatchObject({ kind: "costing_workbook_kit", kit_code: "K_TUB_20", source_name: "bible-fictive.xlsm" });
    const tubeItems = fake.tables.estimate_assembly_items.filter((row) => row.assembly_id === created[0].id);
    expect(tubeItems).toEqual([
      expect.objectContaining({
        tenant_id: TENANT, title: "Tube - Inox fictif DN20", default_quantity: 1, unit_cost_ht_cents: 431, h_mo: 0.25,
        labor_role_id: MONTEUR, supply_type_id: "80000000-0000-4000-8000-000000000001", product_id: TUBE,
        source_metadata: expect.objectContaining({
          product_id: TUBE, product_reference: "TUB.F.20", component_code: "TUB.F.20", workbook_unit_cost_cents: 431,
        }),
      }),
      expect.objectContaining({
        title: "Collier fictif DN20", default_quantity: 2, h_mo: 0.1, labor_role_id: null, supply_type_id: null,
        product_id: null, unit_cost_ht_cents: 50,
        source_metadata: expect.objectContaining({ product_id: null, component_code: "COL.F.20", workbook_unit_cost_cents: 50 }),
      }),
    ]);
  });

  it("prices linked lines at their article's reference price and reports where it differs from the workbook (7)", async () => {
    const fake = seed({
      products: [
        // The validated reference price (4,50 €) is not the workbook's PR FO (4,31 €).
        product(TUBE, "TUB.F.20", { unit_price_cents: 450, reference_price_validation_id: "60000000-0000-4000-8000-000000000001" }),
        // The collar has no reference price: its lines are priced 0 until one is validated.
        product(COLLIER, "COL.F.20", { unit: "U", unit_price_cents: 0 }),
      ],
    });
    const lines = [...LINES, ["K_VAN_15", "COL.F.20", "Collier fictif", "DN15", 1, "U", 0.4, null, 1, 0, null, 1]];

    const preview = await send({ kits: KITS, kit_lines: lines, confirm: false });

    expect(preview.data).toMatchObject({
      linked_lines: 3,
      linked_price_differs: 1,
      linked_without_reference_price: { articles: 1, lines: 2 },
    });
    expect(preview.data?.unresolved_components).toEqual([{ code: "VAN.F.15", lines: 1, ambiguous: false }]);

    await send({ kits: KITS, kit_lines: lines, confirm: true, preview_token: preview.data?.preview_token });
    const created = fake.tables.estimate_assemblies.filter((row) => row.source_metadata);
    // 450 + 2 × 0 supply; 0.25 h × 50 € for the fitter, 0.1 h × 50 € for the welder.
    expect(created.find((row) => row.reference_code === "K_TUB_20")?.ds_cents).toBe(450 + 0 + 1250 + 500);
    const tubeItems = fake.tables.estimate_assembly_items.filter((row) => row.assembly_id === created[0].id);
    expect(tubeItems.map(({ product_id, unit_cost_ht_cents, source_metadata }) => ({
      product_id, unit_cost_ht_cents, workbook: (source_metadata as Record<string, unknown>).workbook_unit_cost_cents,
    }))).toEqual([
      { product_id: TUBE, unit_cost_ht_cents: 450, workbook: 431 },
      { product_id: COLLIER, unit_cost_ht_cents: 0, workbook: 50 },
    ]);
  });

  it("refuses a confirmation without the preview's token, and a viewer (4, 6)", async () => {
    const fake = seed();
    expect((await send({ kits: KITS, kit_lines: LINES, confirm: true })).status).toBe(400);
    expect((await send({ kits: KITS, kit_lines: LINES, confirm: true, preview_token: "0".repeat(64) })).status).toBe(409);
    expect(fake.writes).toEqual([]);

    seed({ userId: VIEWER });
    expect((await send({ kits: KITS, kit_lines: LINES, confirm: false })).status).toBe(403);
  });

  it("removes an ouvrage whose lines are refused and lists it, keeping the others (5)", async () => {
    let calls = 0;
    const fake = seed({
      refuseInsert: (table) => table === "estimate_assembly_items" && (calls += 1) === 1 ? "ESTIMATE_ASSEMBLY_ITEMS_INVALID" : false,
    });
    const preview = await send({ kits: KITS, kit_lines: LINES, confirm: false });

    const confirmed = await send({ kits: KITS, kit_lines: LINES, confirm: true, preview_token: preview.data?.preview_token });

    expect(confirmed.data).toMatchObject({ created: 1 });
    expect(confirmed.data?.not_imported).toEqual([
      expect.objectContaining({ sheet: "Kits", kit_code: expect.any(String), reason: "write_failed", value: "ESTIMATE_ASSEMBLY_ITEMS_INVALID" }),
    ]);
    expect(confirmed.data?.proposed).toHaveLength(1);
    const [kept] = fake.tables.estimate_assemblies.filter((row) => row.source_metadata);
    expect(fake.tables.estimate_assembly_items.every((row) => row.assembly_id === kept.id)).toBe(true);
  });

  it("keeps an ouvrage another import completed while this one's lines were refused (5)", async () => {
    let refused: string | null = null;
    let completed = false;
    const fake = seed({
      refuseInsert: (table, values) => {
        if (table !== "estimate_assembly_items" || refused) return false;
        refused = String((values as FakeRow[])[0].assembly_id);
        return "ESTIMATE_ASSEMBLY_ITEMS_INVALID";
      },
      // Between the refusal and the cleanup, another import resumes the empty header and writes its line.
      beforeRead: ({ table, equalities }, tables) => {
        if (table !== "estimate_assembly_items" || completed || !refused || equalities.assembly_id !== refused) return;
        completed = true;
        tables.estimate_assembly_items.push({ id: "73000000-0000-4000-8000-000000000001", tenant_id: TENANT, assembly_id: refused, position: 1 });
      },
    });
    const preview = await send({ kits: KITS, kit_lines: LINES, confirm: false });

    const confirmed = await send({ kits: KITS, kit_lines: LINES, confirm: true, preview_token: preview.data?.preview_token });

    expect(confirmed.data?.not_imported).toEqual([expect.objectContaining({ reason: "write_failed" })]);
    expect(completed).toBe(true);
    expect(fake.tables.estimate_assemblies.map((row) => row.id)).toContain(refused);
  });
});
