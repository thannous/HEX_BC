import { describe, expect, it } from "vitest";

import { KIT_COLUMNS, KIT_LINE_COLUMNS, type KitColumnKey, type KitLineColumnKey } from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneRawCell, MergeOneRawRow } from "@/lib/catalogue/mergeone-workbook-read";
import { EMPTY_ARTICLE_LAYING } from "@/lib/catalogue/mergeone-workbook.test-fixtures";
import { planCatalogueSheets, type PlanProduct, type PlanSnapshot } from "@/lib/catalogue/mergeone-workbook-plan";
import {
  kitSheetsLookups,
  planKitSheets,
  type KitPlanInput,
  type KitPlanSnapshot,
  type KitSnapshotItem,
} from "@/lib/catalogue/mergeone-workbook-plan-kits";

// Fictional library: a kit « KIT-DEMO » of a linked line, a free labour line and a sub-ouvrage at n° 3.
const ID = {
  kit: "1a000000-0000-4000-8000-000000000001",
  otherKit: "1a000000-0000-4000-8000-000000000002",
  child: "1a000000-0000-4000-8000-000000000003",
  foreignKit: "1a000000-0000-4000-8000-000000000009",
  tube: "1b000000-0000-4000-8000-000000000001",
  coude: "1b000000-0000-4000-8000-000000000002",
  me: "1c000000-0000-4000-8000-000000000001",
  colleague: "1c000000-0000-4000-8000-000000000002",
  plombier: "1d000000-0000-4000-8000-000000000001",
  chefColleague: "1d000000-0000-4000-8000-000000000002",
};

const product = (id: string, reference: string, cents: number): PlanProduct => ({
  id, reference, designation: `Article ${reference}`, supply_type_id: null, product_type: null, material: null, grade: null,
  dimensions: null, standard: null, unit: "u", unit_price_cents: cents, reference_price_validated: true, has_packagings: false,
  is_active: true, updated_at: "2026-12-01T10:00:00Z", can_edit: true,
  ...EMPTY_ARTICLE_LAYING,
});

const catalogueSnapshot: PlanSnapshot = {
  today: "2026-12-09", families: [], suppliers: [], prices: [], supplierItems: [], laborRoles: [], canAdd: true,
  products: [product(ID.tube, "DEMO-TUBE", 190), product(ID.coude, "DEMO-COUDE", 320)],
};

function item(overrides: Partial<KitSnapshotItem>): KitSnapshotItem {
  return {
    id: "1e000000-0000-4000-8000-000000000001", assembly_id: ID.kit, position: 1, cost_type: "material", product_id: ID.tube,
    title: "Tube démo", default_quantity: 2, unit: "ml", k_fo: 1, k_mo: 1, h_mo: 0, labor_role_id: null, supply_type_id: null,
    unit_cost_ht_cents: 190, loss_coeff_bp: 0, yield_value: null, yield_unit: null, source_metadata: { origin: "démo" }, ...overrides,
  };
}

function snapshot(overrides: Partial<KitPlanSnapshot> = {}): KitPlanSnapshot {
  return {
    kits: [
      { id: ID.kit, name: "Kit démo", reference_code: "KIT-DEMO", unit: "u", description: null, updated_at: "2026-12-01T10:00:00Z" },
      { id: ID.otherKit, name: "Autre kit", reference_code: "KIT-AUTRE", unit: "u", description: null, updated_at: "2026-12-01T10:00:00Z" },
    ],
    items: [
      item({}),
      item({ id: "1e000000-0000-4000-8000-000000000002", position: 2, cost_type: "labor", product_id: null, title: "Pose",
        default_quantity: 1, unit: "h", h_mo: 0.5, labor_role_id: ID.chefColleague, unit_cost_ht_cents: 4500 }),
    ],
    members: [{ id: "1f000000-0000-4000-8000-000000000001", parent_assembly_id: ID.kit, child_assembly_id: ID.child, quantity: 1, position: 3 }],
    laborRoles: [
      { id: ID.plombier, name: "Plombier", is_active: true, user_id: ID.me },
    ],
    userId: ID.me,
    canWrite: true,
    productsById: new Map([[ID.tube, { id: ID.tube, reference: "DEMO-TUBE", designation: "Article DEMO-TUBE", unit: "u", unit_price_cents: 190 }]]),
    ...overrides,
  };
}

function row<Key extends string>(columns: readonly { key: Key }[], number: number, values: Partial<Record<Key, MergeOneRawCell>>): MergeOneRawRow {
  return { row: number, cells: columns.map((column) => values[column.key] ?? null) };
}
const kit = (number: number, values: Partial<Record<KitColumnKey, MergeOneRawCell>>) => row(KIT_COLUMNS, number, values);
const line = (number: number, values: Partial<Record<KitLineColumnKey, MergeOneRawCell>>) => row(KIT_LINE_COLUMNS, number, values);

const KIT_AS_EXPORTED = { id: ID.kit, code: "KIT-DEMO", name: "Kit démo", unit: "u", dry_cost: 8.3, archived: "non" };
const LINKED_AS_EXPORTED = {
  kit_id: ID.kit, kit_code: "KIT-DEMO", position: 1, line_type: "Fourniture", product_reference: "DEMO-TUBE", title: "Tube démo",
  quantity: 2, unit: "ml", k_fo: 1, h_mo: 0, labor_role: null, unit_cost: null, remove: "non",
};
// The labour line's role is a colleague's, which the member cannot read: exported empty.
const LABOR_AS_EXPORTED = {
  kit_id: ID.kit, kit_code: "KIT-DEMO", position: 2, line_type: "Main-d’œuvre", product_reference: null, title: "Pose",
  quantity: 1, unit: "h", k_fo: 1, h_mo: 0.5, labor_role: null, unit_cost: 45, remove: "non",
};

let counter = 0;
const newId = () => `1a000000-0000-4000-8000-${String(900 + ++counter).padStart(12, "0")}`;

function plan(input: KitPlanInput, kitSnapshot = snapshot(), articles?: MergeOneRawRow[]) {
  const catalogue = planCatalogueSheets({ articles }, catalogueSnapshot, newId);
  return planKitSheets(input, kitSnapshot, catalogue, catalogueSnapshot, newId);
}

describe("planKitSheets", () => {
  it("leaves a kit and its lines exported unchanged alone, keeping a role the member cannot read", () => {
    const result = plan({ kits: [kit(2, KIT_AS_EXPORTED)], kitLines: [line(2, LINKED_AS_EXPORTED), line(3, LABOR_AS_EXPORTED)] });
    expect(result.sheets.map((sheet) => sheet.counts)).toEqual([
      { created: 0, updated: 0, unchanged: 1, errors: 0 },
      { created: 0, updated: 0, unchanged: 2, errors: 0 },
    ]);
    expect(result.kits).toEqual([]);
  });

  it("compares K FO through its sixth decimal and preserves an existing empty quantity on write", () => {
    const result = plan({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, quantity: null, k_fo: "1,073457" })] },
      snapshot({ items: [item({ default_quantity: null, k_fo: 1.073456 })] }));
    expect(result.sheets[0].rows[0]).toMatchObject({ status: "update", changes: [
      { field: "K FO", before: "1,073456", after: "1,073457" },
    ] });
    expect(result.kits[0].items[0]).toMatchObject({ default_quantity: null, k_fo: 1.073457 });
    // A K FO the file changes is the office's: an estimate keeps it instead of the family's coefficient.
    expect(result.kits[0].items[0].source_metadata).toEqual({ origin: "démo", k_fo_manual: true });
    const backToOne = plan({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, k_fo: 1 })] }, snapshot({ items: [item({ k_fo: 1.13 })] }));
    expect(backToOne.kits[0].items[0]).toMatchObject({ k_fo: 1, source_metadata: { origin: "démo", k_fo_manual: true } });
    const cleared = plan({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, quantity: null })] });
    expect(cleared.sheets[0].rows[0].changes).toEqual([{ field: "Quantité par unité de kit", before: "2", after: "" }]);
    expect(cleared.kits[0].items[0].default_quantity).toBeNull();
    // K FO left as exported: the line's flag is kept as it was.
    expect(cleared.kits[0].items[0].source_metadata).toEqual({ origin: "démo" });
    const missingQuantity = plan({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, position: 4, quantity: null })] });
    expect(missingQuantity.sheets[0].rows[0].errors).toContain("« Quantité par unité de kit » est obligatoire.");
  });

  it("rewrites the composition through the editor's path: changed line, kept fields, sub-ouvrage kept, linked line priced by its article", () => {
    const result = plan({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, quantity: "2,5", product_reference: "DEMO-COUDE" })] });
    expect(result.sheets[0].rows).toEqual([{
      row: 2, label: "KIT-DEMO · n° 1", status: "update", errors: [], notes: [],
      changes: [
        { field: "Référence article", before: "DEMO-TUBE", after: "DEMO-COUDE" },
        { field: "Désignation", before: "Tube démo", after: "Article DEMO-COUDE" },
        { field: "Quantité par unité de kit", before: "2", after: "2,5" },
      ],
    }]);
    expect(result.kits).toHaveLength(1);
    const [payload] = result.kits;
    expect(payload).toMatchObject({ id: ID.kit, is_new: false, expected_updated_at: "2026-12-01T10:00:00Z", replace_contents: true,
      name: "Kit démo", members: [{ child_assembly_id: ID.child, quantity: 1, position: 3 }] });
    expect(payload.items).toEqual([
      expect.objectContaining({ position: 1, product_id: ID.coude, default_quantity: 2.5, unit_cost_ht_cents: 320, source_metadata: { origin: "démo" } }),
      // The line absent from the file is kept as it is, its role included.
      expect.objectContaining({ position: 2, product_id: null, labor_role_id: ID.chefColleague, unit_cost_ht_cents: 4500 }),
    ]);
  });

  it("gives a line newly linked to an article the article's family, and keeps the family of a line that keeps its article", () => {
    const family = "1f000000-0000-4000-8000-000000000001";
    const withFamily: PlanSnapshot = { ...catalogueSnapshot, products: catalogueSnapshot.products.map((entry) => ({ ...entry, supply_type_id: family })) };
    const run = (input: KitPlanInput, kitSnapshot = snapshot()) =>
      planKitSheets(input, kitSnapshot, planCatalogueSheets({}, withFamily, newId), withFamily, newId);
    const added = run({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, position: 4, product_reference: "DEMO-COUDE", quantity: 1 })] });
    expect(added.kits[0].items.find((entry) => entry.position === 4)).toMatchObject({ product_id: ID.coude, supply_type_id: family });
    const kept = run({ kitLines: [line(2, { ...LINKED_AS_EXPORTED, quantity: 3 })] }, snapshot({ items: [item({ supply_type_id: null })] }));
    expect(kept.kits[0].items[0]).toMatchObject({ product_id: ID.tube, default_quantity: 3, supply_type_id: null });
  });

  it("adds a line at a new number, removes one with « Retirer la ligne », and assigns one of the member's roles", () => {
    const result = plan({ kitLines: [
      line(2, { ...LINKED_AS_EXPORTED, remove: "oui" }),
      line(3, { kit_code: "kit-demo", position: 4, line_type: "Main-d’œuvre", title: "Essais", quantity: 1, unit: "h", h_mo: "0,25", labor_role: "plombier", unit_cost: "52,50" }),
    ] });
    expect(result.sheets[0].counts).toEqual({ created: 1, updated: 1, unchanged: 0, errors: 0 });
    expect(result.kits[0].items.map((entry) => [entry.position, entry.title, entry.labor_role_id, entry.unit_cost_ht_cents]))
      .toEqual([[2, "Pose", ID.chefColleague, 4500], [4, "Essais", ID.plombier, 5250]]);
  });

  it("keeps a colleague's role the export named when a line changes, never a homonym of the member's own", () => {
    const ownChef = "1d000000-0000-4000-8000-000000000003";
    const kitSnapshot = snapshot({
      laborRoles: [
        { id: ID.plombier, name: "Plombier", is_active: true, user_id: ID.me },
        { id: ID.chefColleague, name: "Chef de chantier", is_active: true, user_id: "1c000000-0000-4000-8000-000000000009" },
        { id: ownChef, name: "Chef de chantier", is_active: true, user_id: ID.me },
      ],
    });
    const result = plan({ kitLines: [line(2, { ...LABOR_AS_EXPORTED, labor_role: "Chef de chantier", quantity: 2 })] }, kitSnapshot);

    expect(result.sheets[0].rows[0].errors).toEqual([]);
    expect(result.kits[0].items.find((entry) => entry.position === 2)?.labor_role_id).toBe(ID.chefColleague);
  });

  it("refuses a cost on a linked line, an article on a labour line, another member's role and a sub-ouvrage's number", () => {
    const result = plan({ kitLines: [
      line(2, { ...LINKED_AS_EXPORTED, unit_cost: "1,90" }),
      line(3, { ...LABOR_AS_EXPORTED, product_reference: "DEMO-TUBE", unit_cost: null }),
      line(4, { ...LABOR_AS_EXPORTED, position: 6, labor_role: "Chef de chantier" }),
      line(5, { ...LABOR_AS_EXPORTED, position: 3 }),
    ] });
    expect(result.sheets[0].rows.map((entry) => entry.errors.join(" | "))).toEqual([
      expect.stringContaining("videz « Coût unitaire HT »"),
      expect.stringContaining("ne se lie pas à un article"),
      expect.stringContaining("Rôle MO inconnu"),
      expect.stringContaining("sous-ouvrage"),
    ]);
    expect(result.kits).toEqual([]);
  });

  it("refuses an ID of another company, an unknown code and archiving, and writes nothing for them", () => {
    const result = plan({
      kits: [kit(2, { ...KIT_AS_EXPORTED, id: ID.foreignKit }), kit(3, { ...KIT_AS_EXPORTED, archived: "oui" })],
      kitLines: [line(2, { ...LINKED_AS_EXPORTED, kit_id: null, kit_code: "KIT-INCONNU" })],
    });
    expect(result.sheets[0].rows.map((entry) => entry.errors[0])).toEqual([
      expect.stringContaining("n’existe pas dans votre entreprise"),
      expect.stringContaining("ne s’archivent pas"),
    ]);
    expect(result.sheets[1].rows[0].errors[0]).toContain("Ouvrage inconnu");
    expect(result.kits).toEqual([]);
  });

  it("matches a kit without ID by its code, and refuses a name another kit holds", () => {
    const renamed = plan({ kits: [kit(2, { ...KIT_AS_EXPORTED, id: null, name: "Kit démo renommé", description: "Pour essai" })] });
    expect(renamed.sheets[0].rows[0]).toMatchObject({ status: "update", changes: [
      { field: "Désignation", before: "Kit démo", after: "Kit démo renommé" },
      { field: "Description", before: "", after: "Pour essai" },
    ] });
    expect(renamed.kits[0]).toMatchObject({ id: ID.kit, replace_contents: false, items: [], name: "Kit démo renommé" });

    const taken = plan({ kits: [kit(2, { ...KIT_AS_EXPORTED, name: "Autre kit" })] });
    expect(taken.sheets[0].rows[0].errors).toEqual([expect.stringContaining("s’appelle déjà « Autre kit »")]);

    // The library refuses two kits of one name at any moment: a name this file frees waits for the next file.
    const reused = plan({ kits: [
      kit(2, { ...KIT_AS_EXPORTED, name: "Kit démo renommé" }),
      kit(3, { code: "KIT-NEW", name: "Kit démo", unit: "u" }),
    ] });
    expect(reused.sheets[0].rows.map((row) => row.status)).toEqual(["update", "error"]);
    expect(reused.sheets[0].rows[1].errors).toEqual([expect.stringContaining("importez d’abord le renommage")]);
  });

  it("requires a unit for a new kit and when editing a kit that already has one", () => {
    const result = plan({ kits: [
      kit(2, { code: "KIT-NEW", name: "Kit nouveau" }),
      kit(3, { ...KIT_AS_EXPORTED, unit: null }),
    ] });
    expect(result.sheets[0].rows.map((entry) => entry.errors)).toEqual([
      ["« Unité » est obligatoire."], ["« Unité » est obligatoire."],
    ]);
    expect(result.kits).toEqual([]);
  });

  it("creates a kit with its lines, and refuses a new kit without any", () => {
    const created = plan({
      kits: [kit(2, { code: "KIT-NEW", name: "Kit nouveau", unit: "ml" })],
      kitLines: [line(2, { kit_code: "KIT-NEW", position: 1, line_type: "Fourniture", product_reference: "DEMO-NEW", quantity: 1 })],
    }, snapshot(), [row([{ key: "id" }, { key: "reference" }, { key: "designation" }, { key: "family" }, { key: "product_type" },
      { key: "material" }, { key: "grade" }, { key: "dimensions" }, { key: "standard" }, { key: "unit" }, { key: "reference_price" },
      { key: "archived" }] as const, 2, { reference: "DEMO-NEW", designation: "Nouveau", unit: "u", reference_price: "4,5" })]);
    expect(created.sheets.map((sheet) => [sheet.sheet, sheet.counts.created, sheet.counts.errors])).toEqual([["kits", 1, 0], ["kitLines", 1, 0]]);
    expect(created.kits).toEqual([expect.objectContaining({
      is_new: true, name: "Kit nouveau", reference_code: "KIT-NEW", replace_contents: true, members: [],
      items: [expect.objectContaining({ position: 1, title: "Nouveau", unit_cost_ht_cents: 450 })],
    })]);

    const empty = plan({ kits: [kit(2, { code: "KIT-VIDE", name: "Kit vide", unit: "u" })] });
    expect(empty.sheets[0].rows[0]).toMatchObject({ status: "error", errors: [expect.stringContaining("au moins une ligne")] });
    expect(empty.kits).toEqual([]);
  });

  it("keeps the file order and final counts when a composition invalidates an unchanged header", () => {
    const result = plan({
      kits: [
        kit(2, { code: "NEW", name: "Nouveau", unit: "u" }),
        kit(4, KIT_AS_EXPORTED),
        kit(6, { code: "EMPTY", name: "Sans ligne", unit: "u" }),
        kit(9, { code: "KIT-AUTRE", name: "Autre kit", unit: "u" }),
      ],
      kitLines: [
        line(2, { kit_id: ID.kit, position: 1, remove: "oui" }),
        line(3, { kit_code: "NEW", position: 1, line_type: "Fourniture", product_reference: "DEMO-TUBE", quantity: 1 }),
      ],
    }, snapshot({ items: [item({})], members: [] }));

    expect(result.sheets[0].counts).toEqual({ created: 1, updated: 0, unchanged: 1, errors: 2 });
    expect(result.sheets[0].rows.map(({ row, status }) => [row, status])).toEqual([[2, "create"], [4, "error"], [6, "error"]]);
    expect(result.sheets[0].rows[1].errors).toEqual([expect.stringContaining("plus aucune ligne")]);
    expect(result.kits.map((entry) => entry.reference_code)).toEqual(["NEW"]);
  });

  it("accepts 50 lines and keeps a composition error on the first affected line without a Kits sheet", () => {
    const many = Array.from({ length: 49 }, (_, index) => line(index + 2, {
      kit_id: ID.kit, position: index + 10, line_type: "Matériel", title: `Ligne ${index}`, quantity: 1, unit_cost: 1,
    }));
    expect(plan({ kitLines: many.slice(0, 48) }).kits[0].items).toHaveLength(50);
    const result = plan({ kitLines: many });
    expect(result.kits).toEqual([]);
    expect(result.sheets[0].rows.slice(0, 3)).toMatchObject([
      { row: 2, status: "create" },
      { row: 2, status: "error", errors: [expect.stringContaining("51 lignes : 50 au plus")] },
      { row: 3, status: "create" },
    ]);
  });
});

describe("kitSheetsLookups", () => {
  it("lists the kits and article references the file names", () => {
    expect(kitSheetsLookups({
      kits: [kit(2, KIT_AS_EXPORTED)],
      kitLines: [line(2, { ...LINKED_AS_EXPORTED, kit_id: ID.kit.toUpperCase() })],
    })).toEqual({ kitIds: [ID.kit], kitCodes: ["KIT-DEMO"], kitNames: ["Kit démo"], productReferences: ["demo-tube"], hasRows: true });
  });
});
