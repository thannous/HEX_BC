import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { kitLineExportRow, tariffExportRow } from "@/lib/catalogue/mergeone-workbook-export-server";
import { readMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-read";
import { planCatalogueSheets, type PlanSnapshot } from "@/lib/catalogue/mergeone-workbook-plan";
import { planKitSheets, type KitPlanSnapshot } from "@/lib/catalogue/mergeone-workbook-plan-kits";
import { writeMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-write";
import { EMPTY_ARTICLE_LAYING, SAMPLE_IDS, sampleWorkbookContent } from "@/lib/catalogue/mergeone-workbook.test-fixtures";

/**
 * Failure mode: a file exported and re-imported untouched changes the catalogue (a number read back with another
 * rounding, a formula-like text keeping its apostrophe, a date shifted by the time zone, an empty cell read as a value).
 * The fictional sample is written by the export's writer, read by the browser's reader and planned against the same rows.
 */

const FAMILY = "44444444-4444-4444-8444-444444444441";
const SUPPLIER = "55555555-5555-4555-8555-555555555551";
const ROLE = "66666666-6666-4666-8666-666666666661";
const ME = "77777777-7777-4777-8777-777777777771";
const AT = "2026-12-09T09:00:00Z";

const catalogue: PlanSnapshot = {
  today: "2026-12-09",
  families: [{ id: FAMILY, name: "Démo Tube" }],
  suppliers: [{ id: SUPPLIER, name: "Comptoir Démo", is_active: true }],
  laborRoles: [{ id: ROLE, name: "Monteur démo", is_active: true, own: true }],
  products: [
    { id: SAMPLE_IDS.article, reference: "DEMO-TUBE-20", designation: "Tube démo Ø20", supply_type_id: FAMILY, product_type: "Tube",
      material: "Acier", grade: null, dimensions: "Ø20", standard: null, unit: "ml", unit_price_cents: 190,
      reference_price_validated: true, has_packagings: false, is_active: true, updated_at: AT, can_edit: true,
      labor_hours_per_unit: 0.3125, labor_role_id: ROLE, default_k_fo: 999_999_999.999999, default_k_mo: 0 },
    { id: SAMPLE_IDS.article2, reference: "-DEMO-NEG", designation: "=HYPERLINK(\"http://exemple.test\")", supply_type_id: null,
      product_type: null, material: null, grade: null, dimensions: null, standard: null, unit: "u", unit_price_cents: 0,
      reference_price_validated: false, has_packagings: false, is_active: false, updated_at: AT, can_edit: true, ...EMPTY_ARTICLE_LAYING },
  ],
  prices: [{ id: SAMPLE_IDS.tariff, product_id: SAMPLE_IDS.article, supplier_id: SUPPLIER, supplier_sku: "CD-20", unit_price_cents: 0,
    zero_price_kind: "included", estimate_units_per_purchase_unit: null,
    unit: "ml", currency: "EUR", min_quantity: 1, valid_from: "2026-11-01", valid_to: "2027-04-30", notes: "@remise chantier",
    is_active: true, updated_at: AT, can_edit: true }],
  supplierItems: [{ product_id: SAMPLE_IDS.article, supplier_id: SUPPLIER, supplier_sku: "CD-20", reference_needs_review: false }],
  canAdd: true,
};

const kits: KitPlanSnapshot = {
  kits: [{ id: SAMPLE_IDS.kit, name: "Kit démo réseau", reference_code: "KIT-DEMO", unit: "ml", description: null, updated_at: AT }],
  items: [
    { id: "88888888-8888-4888-8888-888888888881", assembly_id: SAMPLE_IDS.kit, position: 1, cost_type: "material",
      product_id: SAMPLE_IDS.article, title: "Tube démo Ø20", default_quantity: 1, unit: "ml", k_fo: 1.073456, k_mo: 1, h_mo: 0,
      labor_role_id: null, supply_type_id: null, unit_cost_ht_cents: 190, loss_coeff_bp: 0, yield_value: null, yield_unit: null,
      source_metadata: {} },
    { id: "88888888-8888-4888-8888-888888888882", assembly_id: SAMPLE_IDS.kit, position: 2, cost_type: "labor", product_id: null,
      title: "Pose démo", default_quantity: null, unit: "h", k_fo: 1, k_mo: 1, h_mo: 0.25, labor_role_id: ROLE, supply_type_id: null,
      unit_cost_ht_cents: 4500, loss_coeff_bp: 0, yield_value: null, yield_unit: null, source_metadata: {} },
  ],
  members: [],
  laborRoles: [{ id: ROLE, name: "Monteur démo", is_active: true, user_id: ME }],
  userId: ME,
  canWrite: true,
  productsById: new Map([[SAMPLE_IDS.article, { id: SAMPLE_IDS.article, reference: "DEMO-TUBE-20", designation: "Tube démo Ø20", unit: "ml", unit_price_cents: 190 }]]),
};

describe("MergeOne workbook round trip", () => {
  it("re-imports an untouched export without any change or error", async () => {
    const content = sampleWorkbookContent();
    const offer = catalogue.prices[0];
    content.rows.tariffs = [tariffExportRow({ ...offer, supplier_name: catalogue.suppliers[0].name,
      product_reference: catalogue.products[0].reference, product_name: catalogue.products[0].designation,
      supplier_reference: offer.supplier_sku, validity_state: "current" })];
    content.rows.kitLines = kits.items.map((item) => kitLineExportRow({ ...kits.kits[0], ds_cents: 1234 }, item,
      item.product_id ? catalogue.products[0].reference : null, item.labor_role_id ? kits.laborRoles[0].name : null));
    const bytes = await writeMergeOneWorkbook(content);
    const file = await readMergeOneWorkbook(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    if (file.format !== "mergeone") throw new Error(`format ${file.format}`);
    expect(file.issues).toEqual([]);

    const newId = () => { throw new Error("nothing is created"); };
    const plan = planCatalogueSheets({ articles: file.sheets.articles, tariffs: file.sheets.tariffs }, catalogue, newId);
    const kitPlan = planKitSheets({ kits: file.sheets.kits, kitLines: file.sheets.kitLines }, kits, plan, catalogue, newId);

    expect([...plan.sheets, ...kitPlan.sheets].map((sheet) => [sheet.name, sheet.counts, sheet.rows])).toEqual([
      ["Articles", { created: 0, updated: 0, unchanged: 2, errors: 0 }, []],
      ["Tarifs fournisseurs", { created: 0, updated: 0, unchanged: 1, errors: 0 }, []],
      ["Kits", { created: 0, updated: 0, unchanged: 1, errors: 0 }, []],
      ["Lignes de kit", { created: 0, updated: 0, unchanged: 2, errors: 0 }, []],
    ]);
    expect([plan.products, plan.price_creates, plan.price_updates, kitPlan.kits]).toEqual([[], [], [], []]);
  });
});
