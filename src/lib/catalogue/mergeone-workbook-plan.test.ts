import { describe, expect, it } from "vitest";

import { ARTICLE_COLUMNS, TARIFF_COLUMNS, type ArticleColumnKey, type TariffColumnKey } from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneRawCell, MergeOneRawRow } from "@/lib/catalogue/mergeone-workbook-read";
import {
  catalogueSheetsLookups,
  planCatalogueSheets,
  type PlanPrice,
  type PlanProduct,
  type PlanSnapshot,
} from "@/lib/catalogue/mergeone-workbook-plan";
import { PRICE_VALIDITY_ERROR } from "@/lib/catalogue/price-validity";
import { EMPTY_ARTICLE_LAYING } from "@/lib/catalogue/mergeone-workbook.test-fixtures";

// Fictional company: one family, two suppliers, two articles, one tariff.
const ID = {
  family: "0a000000-0000-4000-8000-000000000001",
  supplier: "0b000000-0000-4000-8000-000000000001",
  archivedSupplier: "0b000000-0000-4000-8000-000000000002",
  tube: "0c000000-0000-4000-8000-000000000001",
  coude: "0c000000-0000-4000-8000-000000000002",
  price: "0d000000-0000-4000-8000-000000000001",
  otherCompany: "0e000000-0000-4000-8000-000000000001",
};

function product(overrides: Partial<PlanProduct> = {}): PlanProduct {
  return {
    id: ID.tube, reference: "DEMO-TUBE-20", designation: "Tube démo 20", supply_type_id: ID.family, product_type: null,
    material: "Acier", grade: null, dimensions: "20", standard: null, unit: "ml", unit_price_cents: 190,
    reference_price_validated: true, has_packagings: false, is_active: true, updated_at: "2026-12-01T10:00:00Z",
    can_edit: true, ...EMPTY_ARTICLE_LAYING, ...overrides,
  };
}

function price(overrides: Partial<PlanPrice> = {}): PlanPrice {
  return {
    id: ID.price, product_id: ID.tube, supplier_id: ID.supplier, supplier_sku: "CD-20", unit_price_cents: 175, unit: "ml",
    zero_price_kind: null, estimate_units_per_purchase_unit: null,
    currency: "EUR", min_quantity: 1, valid_from: "2026-11-01", valid_to: "2027-04-30", notes: null, is_active: true,
    updated_at: "2026-12-01T10:00:00Z", can_edit: true, ...overrides,
  };
}

function snapshot(overrides: Partial<PlanSnapshot> = {}): PlanSnapshot {
  return {
    today: "2026-12-09",
    families: [{ id: ID.family, name: "Démo Tube" }],
    suppliers: [
      { id: ID.supplier, name: "Comptoir Démo", is_active: true },
      { id: ID.archivedSupplier, name: "Ancien Négoce", is_active: false },
    ],
    laborRoles: [],
    products: [product(), product({ id: ID.coude, reference: "DEMO-COUDE", designation: "Coude démo", unit: "u",
      unit_price_cents: 0, reference_price_validated: false })],
    prices: [price()],
    supplierItems: [{ product_id: ID.tube, supplier_id: ID.supplier, supplier_sku: "CD-20", reference_needs_review: false }],
    canAdd: true,
    ...overrides,
  };
}

function row<Key extends string>(columns: readonly { key: Key }[], number: number, values: Partial<Record<Key, MergeOneRawCell>>): MergeOneRawRow {
  return { row: number, cells: columns.map((column) => values[column.key] ?? null) };
}

const article = (number: number, values: Partial<Record<ArticleColumnKey, MergeOneRawCell>>) => row(ARTICLE_COLUMNS, number, values);
const tariff = (number: number, values: Partial<Record<TariffColumnKey, MergeOneRawCell>>) => row(TARIFF_COLUMNS, number, values);

const TUBE_AS_EXPORTED = {
  id: ID.tube, reference: "DEMO-TUBE-20", designation: "Tube démo 20", family: "Démo Tube", material: "Acier",
  dimensions: "20", unit: "ml", reference_price: 1.9, archived: "non",
} satisfies Partial<Record<ArticleColumnKey, MergeOneRawCell>>;

const PRICE_AS_EXPORTED = {
  id: ID.price, supplier: "Comptoir Démo", product_reference: "DEMO-TUBE-20", product_designation: "Tube démo 20",
  supplier_sku: "CD-20", unit_price: 1.75, unit: "ml", currency: "EUR", min_quantity: 1, valid_from: "2026-11-01",
  valid_to: "2027-04-30", state: "À jour", archived: "non",
} satisfies Partial<Record<TariffColumnKey, MergeOneRawCell>>;

let counter = 0;
const newId = () => `0f000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`;

describe("planCatalogueSheets: articles", () => {
  it("leaves a line exported unchanged alone", () => {
    const plan = planCatalogueSheets({ articles: [article(2, TUBE_AS_EXPORTED)] }, snapshot(), newId);
    expect(plan.sheets[0].counts).toEqual({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    expect(plan.sheets[0].rows).toEqual([]);
    expect(plan.products).toEqual([]);
  });

  it("shows each changed field old → new, clears an empty optional cell, archives with « Archiver »", () => {
    const plan = planCatalogueSheets({
      articles: [article(2, { ...TUBE_AS_EXPORTED, designation: "Tube démo 20 galva", material: null, archived: "oui" })],
    }, snapshot(), newId);
    expect(plan.sheets[0].rows).toEqual([{
      row: 2, label: "DEMO-TUBE-20", status: "update", errors: [], notes: [],
      changes: [
        { field: "Désignation", before: "Tube démo 20", after: "Tube démo 20 galva" },
        { field: "Matière", before: "Acier", after: "" },
        { field: "Archiver", before: "non", after: "oui" },
      ],
    }]);
    expect(plan.products).toEqual([expect.objectContaining({
      id: ID.tube, is_new: false, expected_updated_at: "2026-12-01T10:00:00Z", designation: "Tube démo 20 galva",
      material: null, is_active: false,
    })]);
    expect(plan.products[0]).not.toHaveProperty("unit_price_cents");
  });

  it("shows the full precision and role names in the preview and clears a blank laying value", () => {
    const plan = planCatalogueSheets({ articles: [article(2, {
      ...TUBE_AS_EXPORTED, labor_hours_per_unit: "0,3125", labor_role: " POSEUR ", default_k_fo: "1,123456", default_k_mo: null,
    })] }, snapshot({
      products: [product({ labor_hours_per_unit: 0, labor_role_id: "old", default_k_fo: 1, default_k_mo: 1.125 })],
      laborRoles: [{ id: "old", name: "Monteur", is_active: false, own: true },
        { id: "new", name: "Poseur", is_active: true, own: true }, { id: "other", name: "Poseur", is_active: true, own: false }],
    }), newId);
    expect(plan.sheets[0].rows[0].changes).toEqual([
      { field: "Temps de pose (h par unité)", before: "0", after: "0,3125" },
      { field: "Rôle de main-d’œuvre", before: "Monteur", after: "Poseur" },
      { field: "K FO", before: "1", after: "1,123456" },
      { field: "K MO", before: "1,125", after: "" },
    ]);
    expect(plan.products[0]).toMatchObject({ labor_hours_per_unit: 0.3125, labor_role_id: "new", default_k_fo: 1.123456, default_k_mo: null });
  });

  it.each([
    ["labor_hours_per_unit", "0,00001", "4 décimales"],
    ["labor_hours_per_unit", 1e-15, "4 décimales"],
    ["default_k_fo", "1,0000001", "6 décimales"],
    ["default_k_mo", 1.0001, "3 décimales"],
    ["default_k_mo", -1, "0 inclus"],
    ["default_k_fo", 1e9, "exclu"],
    ["labor_role", "Inconnu", "inconnu ou inactif"],
    ["labor_role", "Archivé", "inconnu ou inactif"],
    ["labor_role", "Doublon", "Plusieurs rôles"],
  ] as const)("refuses %s = %s", (key, value, error) => {
    const plan = planCatalogueSheets({ articles: [article(2, { ...TUBE_AS_EXPORTED, [key]: value })] }, snapshot({
      laborRoles: [{ id: "archived", name: "Archivé", is_active: false, own: true },
        { id: "a", name: "Doublon", is_active: true, own: false }, { id: "b", name: "Doublon", is_active: true, own: false }],
    }), newId);
    expect(plan.sheets[0].rows[0]).toMatchObject({ status: "error", errors: [expect.stringContaining(error)] });
    expect(plan.products).toEqual([]);
  });

  it.each(["Rôle actuel (hors de votre liste)", "Archivé"])("keeps the exported current role %s when editing another field", (name) => {
    const plan = planCatalogueSheets({ articles: [article(2, {
      ...TUBE_AS_EXPORTED, designation: "Tube révisé", labor_role: name,
    })] }, snapshot({
      products: [product({ labor_role_id: name === "Archivé" ? "archived" : "hidden" })],
      laborRoles: [{ id: "archived", name: "Archivé", is_active: false, own: true }],
    }), newId);
    expect(plan.sheets[0].rows[0].changes).toEqual([{ field: "Désignation", before: "Tube démo 20", after: "Tube révisé" }]);
    expect(plan.products[0]).not.toHaveProperty("labor_role_id");
  });

  it("matches a line without ID to the article of the same reference (any case)", () => {
    const plan = planCatalogueSheets({
      articles: [article(2, { ...TUBE_AS_EXPORTED, id: null, reference: " demo-tube-20 ", designation: "Renommé" })],
    }, snapshot(), newId);
    expect(plan.sheets[0].counts.updated).toBe(1);
    expect(plan.products[0]).toMatchObject({ id: ID.tube, is_new: false });
  });

  it("creates an article unknown by reference, with the file's reference price in exact cents", () => {
    const plan = planCatalogueSheets({
      articles: [article(3, { reference: "DEMO-NEW", designation: "Nouveau", unit: "u", reference_price: "1 250,5" })],
    }, snapshot(), () => "0f000000-0000-4000-8000-0000000000aa");
    expect(plan.sheets[0].counts.created).toBe(1);
    expect(plan.products).toEqual([expect.objectContaining({
      id: "0f000000-0000-4000-8000-0000000000aa", is_new: true, reference: "DEMO-NEW", unit_price_cents: 125_050, is_active: true,
    })]);
  });

  it("never writes an existing article's reference price: a different one is a note of the line", () => {
    const plan = planCatalogueSheets({ articles: [article(2, { ...TUBE_AS_EXPORTED, reference_price: "2,10" })] }, snapshot(), newId);
    expect(plan.products).toEqual([]);
    expect(plan.sheets[0].counts).toEqual({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    expect(plan.sheets[0].rows[0]).toMatchObject({ status: "unchanged" });
    expect(plan.sheets[0].rows[0].notes[0]).toContain("Prix de référence non appliqué : 2,10 € dans le fichier, 1,90 € enregistré.");
  });

  it("refuses an ID unknown in the company (another company's included) and writes nothing for it", () => {
    const plan = planCatalogueSheets({
      articles: [article(4, { ...TUBE_AS_EXPORTED, id: ID.otherCompany, reference: "DEMO-B" })],
    }, snapshot(), newId);
    expect(plan.sheets[0].rows[0]).toMatchObject({ status: "error", errors: [expect.stringContaining("n’existe pas dans votre entreprise")] });
    expect(plan.products).toEqual([]);
  });

  it("refuses a malformed ID, a changed reference, three decimals, an unknown family and a duplicate", () => {
    const plan = planCatalogueSheets({
      articles: [
        article(2, { ...TUBE_AS_EXPORTED, id: "pas-un-id" }),
        article(3, { ...TUBE_AS_EXPORTED, reference: "DEMO-TUBE-21" }),
        article(4, { reference: "DEMO-X", designation: "X", unit: "u", reference_price: "1,905" }),
        article(5, { reference: "DEMO-Y", designation: "Y", unit: "u", family: "Inconnue" }),
        article(6, { reference: "demo-x", designation: "X bis", unit: "u" }),
      ],
    }, snapshot(), newId);
    const errors = plan.sheets[0].rows.map((line) => [line.row, line.errors.join(" | ")]);
    expect(errors).toEqual([
      [2, expect.stringContaining("n’est pas un identifiant MergeOne")],
      [3, expect.stringContaining("La référence d’un article existant ne se modifie pas")],
      [4, expect.stringContaining("deux décimales au plus")],
      [5, expect.stringContaining("Famille inconnue : « Inconnue »")],
      [6, expect.stringContaining("figure déjà ligne 4")],
    ]);
    expect(plan.sheets[0].counts.errors).toBe(5);
  });

  it("refuses a unit change on an article with a validated reference price or with packagings", () => {
    const plan = planCatalogueSheets({
      articles: [
        article(2, { ...TUBE_AS_EXPORTED, unit: "m" }),
        article(3, { id: ID.coude, reference: "DEMO-COUDE", designation: "Coude démo", unit: "pce", archived: "non" }),
      ],
    }, snapshot({ products: [product(), product({ id: ID.coude, reference: "DEMO-COUDE", designation: "Coude démo", unit: "u",
      supply_type_id: null, material: null, dimensions: null, unit_price_cents: 0, reference_price_validated: false, has_packagings: true })] }), newId);
    expect(plan.sheets[0].rows.map((line) => line.errors[0])).toEqual([
      expect.stringContaining("prix de référence validé"),
      expect.stringContaining("conditionnements"),
    ]);
  });

  it("refuses a change to an article another member added when the shared base is closed", () => {
    const plan = planCatalogueSheets({ articles: [article(2, { ...TUBE_AS_EXPORTED, designation: "Autre" })] },
      snapshot({ products: [product({ can_edit: false })] }), newId);
    expect(plan.sheets[0].rows[0].errors).toEqual([expect.stringContaining("ajouté par un autre membre")]);
    expect(plan.products).toEqual([]);
  });
});

describe("planCatalogueSheets: tariffs", () => {
  it("leaves a tariff exported unchanged alone and changes its price in exact cents", () => {
    expect(planCatalogueSheets({ tariffs: [tariff(2, PRICE_AS_EXPORTED)] }, snapshot(), newId).sheets[0].counts)
      .toEqual({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    const plan = planCatalogueSheets({ tariffs: [tariff(2, { ...PRICE_AS_EXPORTED, unit_price: "1,82", notes: "remise" })] }, snapshot(), newId);
    expect(plan.sheets[0].rows[0].changes).toEqual([
      { field: "Prix unitaire HT", before: "1,75 €", after: "1,82 €" },
      { field: "Commentaire", before: "", after: "remise" },
    ]);
    expect(plan.price_updates).toEqual([expect.objectContaining({
      id: ID.price, expected_updated_at: "2026-12-01T10:00:00Z", unit_price_cents: 182, notes: "remise",
    })]);
  });

  it("reimports a tariff of an article without reference by its ID, and requires the reference for a new tariff", () => {
    const withoutReference = snapshot({ products: [product({ reference: null })] });
    const exported = { ...PRICE_AS_EXPORTED, product_reference: "" };
    const unchanged = planCatalogueSheets({ tariffs: [tariff(2, exported)] }, withoutReference, newId);
    expect(unchanged.sheets[0].counts).toEqual({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    const changed = planCatalogueSheets({ tariffs: [tariff(2, { ...exported, unit_price: "1,82" })] }, withoutReference, newId);
    expect(changed.price_updates).toEqual([expect.objectContaining({ id: ID.price, unit_price_cents: 182 })]);
    const created = planCatalogueSheets({ tariffs: [tariff(2, { ...exported, id: null })] }, withoutReference, newId);
    expect(created.sheets[0].rows[0]).toMatchObject({ status: "error", errors: [expect.stringContaining("est obligatoire")] });
  });

  it("reimports a tariff named by its ID when another supplier bears the same name, and refuses the name for a new one", () => {
    const homonyms = snapshot({ suppliers: [
      { id: ID.supplier, name: "Comptoir Démo", is_active: true },
      { id: "0b000000-0000-4000-8000-000000000009", name: "Comptoir démo", is_active: true },
    ] });
    expect(planCatalogueSheets({ tariffs: [tariff(2, PRICE_AS_EXPORTED)] }, homonyms, newId).sheets[0].counts)
      .toEqual({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    const created = planCatalogueSheets({ tariffs: [tariff(2, { ...PRICE_AS_EXPORTED, id: null, valid_from: "2026-12-01" })] }, homonyms, newId);
    expect(created.sheets[0].rows[0].errors).toContain("Plusieurs fournisseurs s’appellent « Comptoir Démo ».");
  });

  it("reimports an article whose family shares its name with another, and refuses that name for a new article", () => {
    const homonyms = snapshot({ families: [
      { id: ID.family, name: "Démo Tube" }, { id: "0f000000-0000-4000-8000-000000000009", name: "démo tube" },
    ] });
    expect(planCatalogueSheets({ articles: [article(2, TUBE_AS_EXPORTED)] }, homonyms, newId).sheets[0].counts)
      .toEqual({ created: 0, updated: 0, unchanged: 1, errors: 0 });
    const other = planCatalogueSheets({ articles: [article(2, { ...TUBE_AS_EXPORTED, id: null, reference: "DEMO-NEUF" })] }, homonyms, newId);
    expect(other.sheets[0].rows[0].errors).toContain("Plusieurs familles s’appellent « Démo Tube ».");
  });

  it("refuses to price a metre with the saved conversion of a six-metre bar", () => {
    const converted = price({ unit: "barre", unit_price_cents: 6000, estimate_units_per_purchase_unit: 6 });
    const row = { ...PRICE_AS_EXPORTED, unit: "ml", unit_price: 10 };
    const plan = planCatalogueSheets({ tariffs: [tariff(2, row)] }, snapshot({ prices: [converted] }), newId);
    expect(plan.sheets[0].rows[0]).toMatchObject({ status: "error", label: expect.stringContaining("DEMO-TUBE-20"),
      errors: [expect.stringMatching(/conversion.*barre/i)] });
    expect(plan.price_updates).toEqual([]);
    const sameUnit = planCatalogueSheets({ tariffs: [tariff(2, { ...row, unit: "barre", unit_price: 54 })] },
      snapshot({ prices: [converted] }), newId);
    expect(sameUnit.price_updates[0]).toMatchObject({ unit: "barre", unit_price_cents: 5400 });
    const direct = planCatalogueSheets({ tariffs: [tariff(2, row)] }, snapshot({ prices: [price({ unit: "barre" })] }), newId);
    expect(direct.price_updates[0]).toMatchObject({ unit: "ml", unit_price_cents: 1000 });
  });

  it("requires a stored qualification for a zero tariff and preserves it when editing another field", () => {
    const zero = { ...PRICE_AS_EXPORTED, unit_price: 0, notes: "Remise" };
    const plan = (prices: PlanPrice[], unitPrice = 0) => planCatalogueSheets({
      tariffs: [tariff(2, { ...zero, id: null, unit_price: unitPrice })],
    }, snapshot({ prices }), newId);
    for (const kind of ["included", "free"]) {
      const existing = price({ unit_price_cents: 0, zero_price_kind: kind });
      expect(plan([existing]).price_updates[0]).toMatchObject({ notes: "Remise", unit_price_cents: 0 });
      expect(plan([existing], 10).sheets[0].counts.errors).toBe(1);
    }
    expect(plan([]).sheets[0].counts.errors).toBe(1);
    expect(plan([price()]).sheets[0].counts.errors).toBe(1);
    expect(plan([price({ unit_price_cents: 0 })]).sheets[0].counts.errors).toBe(1);
  });

  it("matches a tariff without ID by supplier + article reference + start date", () => {
    const plan = planCatalogueSheets({
      tariffs: [tariff(2, { ...PRICE_AS_EXPORTED, id: null, supplier: "comptoir démo", unit_price: 1.8, min_quantity: 10 })],
    }, snapshot(), newId);
    expect(plan.price_creates).toEqual([]);
    expect(plan.price_updates).toEqual([expect.objectContaining({ id: ID.price, unit_price_cents: 180, min_quantity: 10 })]);
  });

  it("resolves shared start dates by the original currency and quantity and refuses ambiguity", () => {
    const second = price({ id: "0d000000-0000-4000-8000-000000000002", currency: "USD", min_quantity: 10 });
    const row = { ...PRICE_AS_EXPORTED, id: null, currency: "USD", min_quantity: 10, unit_price: 2 };
    const plan = planCatalogueSheets({
      tariffs: [tariff(2, row), tariff(3, { ...row, currency: "EUR" })],
    }, snapshot({ prices: [price(), second] }), newId);
    expect(plan.price_updates.map((update) => update.id)).toEqual([second.id]);
    expect(plan.price_creates).toEqual([]);
    expect(plan.sheets[0].counts.errors).toBe(1);
    expect(plan.sheets[0].rows.find((line) => line.row === 3)?.errors[0]).toContain("Plusieurs tarifs");
  });

  it("creates a tariff for another start date and for an article created by the same file", () => {
    const plan = planCatalogueSheets({
      articles: [article(2, { reference: "DEMO-NEW", designation: "Nouveau", unit: "u" })],
      tariffs: [
        tariff(2, { ...PRICE_AS_EXPORTED, id: null, valid_from: "01/12/2026", valid_to: null }),
        tariff(3, { supplier: "Comptoir Démo", product_reference: "DEMO-NEW", unit_price: "4,2", unit: "u", supplier_sku: "CD-NEW" }),
      ],
    }, snapshot(), () => "0f000000-0000-4000-8000-0000000000bb");
    expect(plan.sheets[1].counts).toEqual({ created: 2, updated: 0, unchanged: 0, errors: 0 });
    expect(plan.price_creates).toEqual([
      expect.objectContaining({ product_id: ID.tube, valid_from: "2026-12-01", valid_to: "2027-06-01", unit_price_cents: 175 }),
      expect.objectContaining({ product_id: "0f000000-0000-4000-8000-0000000000bb", valid_from: "2026-12-09",
        valid_to: "2027-06-09", unit_price_cents: 420, currency: "EUR", min_quantity: 1, supplier_sku: "CD-NEW" }),
    ]);
  });

  it("refuses validity dates outside the single rule", () => {
    const plan = planCatalogueSheets({
      tariffs: [
        tariff(2, { ...PRICE_AS_EXPORTED, valid_to: "2027-05-02" }),
        tariff(3, { ...PRICE_AS_EXPORTED, id: null, valid_from: "2026-12-01", valid_to: "2026-11-30" }),
      ],
    }, snapshot(), newId);
    expect(plan.sheets[0].rows.map((line) => line.errors)).toEqual([[PRICE_VALIDITY_ERROR], [PRICE_VALIDITY_ERROR]]);
  });

  it("refuses an unknown tariff ID, an unknown supplier or article, a changed supplier reference", () => {
    const plan = planCatalogueSheets({
      tariffs: [
        tariff(2, { ...PRICE_AS_EXPORTED, id: ID.otherCompany }),
        tariff(3, { ...PRICE_AS_EXPORTED, id: null, supplier: "Inconnu" }),
        tariff(4, { ...PRICE_AS_EXPORTED, id: null, product_reference: "DEMO-ABSENT" }),
        tariff(5, { ...PRICE_AS_EXPORTED, supplier_sku: "CD-AUTRE" }),
      ],
    }, snapshot(), newId);
    expect(plan.sheets[0].rows.map((line) => line.errors.join(" | "))).toEqual([
      expect.stringContaining("n’existe pas dans votre entreprise"),
      expect.stringContaining("Fournisseur inconnu"),
      expect.stringContaining("Article inconnu"),
      expect.stringContaining("La référence fournisseur d’un tarif existant ne se modifie pas"),
    ]);
    expect(plan.price_creates).toEqual([]);
    expect(plan.price_updates).toEqual([]);
  });

  it("refuses a new tariff for an archived supplier and a tariff whose article line is in error", () => {
    const plan = planCatalogueSheets({
      articles: [article(2, { reference: "DEMO-BAD", designation: "Mauvais", unit: "u", reference_price: "abc" })],
      tariffs: [
        tariff(2, { ...PRICE_AS_EXPORTED, id: null, supplier: "Ancien Négoce", supplier_sku: null }),
        tariff(3, { supplier: "Comptoir Démo", product_reference: "DEMO-BAD", unit_price: 1, unit: "u" }),
      ],
    }, snapshot(), newId);
    expect(plan.sheets[1].rows.map((line) => line.errors[0])).toEqual([
      expect.stringContaining("est archivé"),
      expect.stringContaining("en erreur dans l’onglet Articles"),
    ]);
  });

  it("refuses two lines of the file for the same tariff", () => {
    const plan = planCatalogueSheets({
      tariffs: [
        tariff(2, { ...PRICE_AS_EXPORTED, id: null, valid_from: "2026-12-01", valid_to: null }),
        tariff(3, { ...PRICE_AS_EXPORTED, id: null, valid_from: "2026-12-01", valid_to: null, unit_price: 2 }),
      ],
    }, snapshot(), newId);
    expect(plan.sheets[0].rows[1]).toMatchObject({ status: "error", errors: [expect.stringContaining("(ligne 2)")] });
  });
});

describe("catalogueSheetsLookups", () => {
  it("lists the IDs and references the server must load, normalised", () => {
    expect(catalogueSheetsLookups({
      articles: [article(2, TUBE_AS_EXPORTED), article(3, { reference: "Demo-New" })],
      tariffs: [tariff(2, { ...PRICE_AS_EXPORTED, id: ID.price.toUpperCase(), product_reference: "DEMO-COUDE" })],
    })).toEqual({ productIds: [ID.tube], references: ["demo-tube-20", "demo-new", "demo-coude"], priceIds: [ID.price] });
  });
});
