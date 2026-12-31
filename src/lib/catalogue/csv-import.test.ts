import { describe, expect, it } from "vitest";

import {
  priceBookSourceCell,
  suggestPriceBookColumnMapping,
  UNIT_CONFLICT_MESSAGE,
  validatePriceBookRows,
  type CsvImportRow,
  type PriceBookColumnMapping,
  type PriceBookLookups,
} from "@/lib/catalogue/csv-import";
import { PRICE_CORRECTIONS_COLUMNS } from "@/lib/imports/price-corrections-header";

const SUPPLIER_ID_1 = "11111111-1111-4111-8111-111111111111";
const SUPPLIER_ID_2 = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID_1 = "33333333-3333-4333-8333-333333333333";
const PRODUCT_ID_2 = "44444444-4444-4444-8444-444444444444";

const TEST_LOOKUPS: PriceBookLookups = {
  suppliers: [
    { id: SUPPLIER_ID_1, name: "CEDEO" },
    { id: SUPPLIER_ID_2, name: "ARCUS" },
  ],
  products: [
    { id: PRODUCT_ID_1, reference: "TUBE-INOX-28", designation: "Tube inox 28mm" },
    { id: PRODUCT_ID_2, reference: "CABLE-3G1.5", designation: "Cable 3G 1.5mm" },
  ],
};

describe("price book csv import mapping suggestions", () => {
  it("maps legacy supplier_id/product_id headers to new target fields", () => {
    const sourceColumns = ["supplier_id", "product_id", "unit_price"];
    const mapping = suggestPriceBookColumnMapping(sourceColumns);

    expect(mapping).toEqual({
      supplier_id: "supplier_name",
      product_id: "product_reference",
      unit_price: "unit_price",
    });
  });

  it("maps each column of the corrections file to its own field, and no other header holding « unit » to the unit", () => {
    expect(suggestPriceBookColumnMapping([...PRICE_CORRECTIONS_COLUMNS])).toEqual({
      raw_supplier: "supplier_name", raw_reference: "product_reference", raw_designation: "product_designation",
      raw_price: "unit_price", raw_unit: "unit", raw_currency: "currency",
    });
    // The file exported before the reference, the unit and the currency had their columns.
    expect(suggestPriceBookColumnMapping(
      ["line_number", "error_code", "error_message", "raw_supplier", "raw_product", "raw_price", "suggested_fix"],
    )).toEqual({ raw_supplier: "supplier_name", raw_product: "product_designation", raw_price: "unit_price" });
    for (const header of ["unit", "raw_units", "raw_unit_2", "raw_unit_price", "raw unit count", "raw"]) {
      expect(Object.values(suggestPriceBookColumnMapping([header])), header).not.toContain("unit");
    }
  });
});

describe("price book csv import validation with lookups", () => {
  it("resolves supplier names and product references to UUIDs", async () => {
    const rows: CsvImportRow[] = [
      { fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "12,50", devise: "" },
      { fournisseur: "ARCUS", ref: "CABLE-3G1.5", prix: "7.2", devise: "usd" },
    ];

    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name",
      ref: "product_reference",
      prix: "unit_price",
      devise: "currency",
    };

    const result = await validatePriceBookRows(rows, mapping, {
      lookups: TEST_LOOKUPS,
    });

    expect(result.totalRows).toBe(2);
    expect(result.acceptedRows).toBe(2);
    expect(result.rejectedRowsCount).toBe(0);
    expect(result.ignoredRowsCount).toBe(0);
    expect(result.acceptedItems[0]).toMatchObject({
      supplier_id: SUPPLIER_ID_1,
      product_id: PRODUCT_ID_1,
      unit_price_cents: 1250,
      currency: "EUR",
    });
    expect(result.acceptedItems[1]).toMatchObject({
      supplier_id: SUPPLIER_ID_2,
      product_id: PRODUCT_ID_2,
      unit_price_cents: 720,
      currency: "USD",
    });
    expect(result.previewRows[0]?.status).toBe("valid");
    expect(result.previewRows[1]?.status).toBe("valid");
  });

  it("resolves products by designation when no reference mapped", async () => {
    const rows: CsvImportRow[] = [
      { fournisseur: "CEDEO", produit: "Tube inox 28mm", prix: "10,00" },
    ];

    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name",
      produit: "product_designation",
      prix: "unit_price",
    };

    const result = await validatePriceBookRows(rows, mapping, {
      lookups: TEST_LOOKUPS,
    });

    expect(result.acceptedRows).toBe(1);
    expect(result.acceptedItems[0]).toMatchObject({
      supplier_id: SUPPLIER_ID_1,
      product_id: PRODUCT_ID_1,
    });
  });

  it("resolves case-insensitively with trim", async () => {
    const rows: CsvImportRow[] = [
      { fournisseur: "  cedeo  ", ref: " tube-inox-28 ", prix: "10,00" },
    ];

    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name",
      ref: "product_reference",
      prix: "unit_price",
    };

    const result = await validatePriceBookRows(rows, mapping, {
      lookups: TEST_LOOKUPS,
    });

    expect(result.acceptedRows).toBe(1);
    expect(result.acceptedItems[0]?.supplier_id).toBe(SUPPLIER_ID_1);
  });

  it("rejects ambiguous supplier when multiple match", async () => {
    const ambiguousLookups: PriceBookLookups = {
      suppliers: [
        { id: SUPPLIER_ID_1, name: "DuplicateSupplier" },
        { id: SUPPLIER_ID_2, name: "DuplicateSupplier" },
      ],
      products: TEST_LOOKUPS.products,
    };

    const rows: CsvImportRow[] = [
      { fournisseur: "DuplicateSupplier", ref: "TUBE-INOX-28", prix: "10,00" },
    ];

    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name",
      ref: "product_reference",
      prix: "unit_price",
    };

    const result = await validatePriceBookRows(rows, mapping, {
      lookups: ambiguousLookups,
    });

    expect(result.rejectedRowsCount).toBe(1);
    expect(result.rejectedRows[0]?.reason).toContain("Fournisseur ambigu");
  });

  it("rejects a row past the headings for that alone, unless the member maps a column after the last heading", async () => {
    const rows: CsvImportRow[] = [{ fournisseur: "CEDEO", ref: "INCONNU", prix: "10", col_4: "12.50" }];
    const mapping: PriceBookColumnMapping = { fournisseur: "supplier_name", ref: "product_reference", prix: "unit_price" };
    const options = { lookups: TEST_LOOKUPS, rowLineNumbers: [7], pastHeadings: { lines: [7], firstColumn: 4 } };

    const refused = await validatePriceBookRows(rows, mapping, options);
    expect(refused.rejectedRows.map((row) => [row.lineNumber, row.errorCode])).toEqual([[7, "ROW_PAST_HEADINGS"]]);

    const mapped = await validatePriceBookRows([{ ...rows[0]!, ref: "TUBE-INOX-28" }],
      { fournisseur: "supplier_name", ref: "product_reference", col_4: "unit_price" }, options);
    expect(mapped.acceptedItems.map((row) => row.unit_price_cents)).toEqual([1250]);

    // Fournisseur,Référence,,Conditionnement,Prix unitaire: the third column, once mapped, says nothing of what follows the table.
    const middle = await validatePriceBookRows([{ fournisseur: "CEDEO", ref: "TUBE-INOX-28", col_3: "Tube 1/2", cond: 'cuivre"', prix: "10", col_6: "12.50" }],
      { ...mapping, col_3: "product_designation" }, { ...options, pastHeadings: { lines: [7], firstColumn: 6 } });
    expect(middle.rejectedRows.map((row) => row.errorCode)).toEqual(["ROW_PAST_HEADINGS"]);
  });

  it("uses provided source line numbers when available", async () => {
    const rows: CsvImportRow[] = [
      { fournisseur: "", ref: "TUBE-INOX-28", prix: "10,00" },
      { fournisseur: "CEDEO", ref: "", prix: "11,00" },
      { fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "-1,20" },
    ];

    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name",
      ref: "product_reference",
      prix: "unit_price",
    };

    const result = await validatePriceBookRows(rows, mapping, {
      rowLineNumbers: [2, 5, 9],
      autoFillSingleSupplier: false,
      lookups: TEST_LOOKUPS,
    });

    expect(result.acceptedRows).toBe(0);
    expect(result.rejectedRowsCount).toBe(3);
    expect(result.rejectedRows[0]?.lineNumber).toBe(2);
    expect(result.rejectedRows[1]?.lineNumber).toBe(5);
    expect(result.rejectedRows[2]?.lineNumber).toBe(9);
    expect(result.previewRows[0]?.lineNumber).toBe(2);
    expect(result.previewRows[1]?.lineNumber).toBe(5);
    expect(result.previewRows[2]?.lineNumber).toBe(9);
  });

  it("does not overcount progress when duplicate candidates are ignored", async () => {
    const rows: CsvImportRow[] = [
      { fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "10,00" },
      { fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "10,00" },
    ];

    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name",
      ref: "product_reference",
      prix: "unit_price",
    };

    const progressEvents: Array<{ processed: number; total: number; percentage: number }> = [];

    const result = await validatePriceBookRows(rows, mapping, {
      chunkSize: 1,
      lookups: TEST_LOOKUPS,
      onProgress: (progress) => {
        progressEvents.push(progress);
      },
    });

    expect(result.totalRows).toBe(2);
    expect(result.acceptedRows).toBe(1);
    expect(result.ignoredRowsCount).toBe(1);
    expect(result.ignoredRows[0]?.errorCode).toBe("DUPLICATE_CANDIDATE");
    expect(progressEvents.length).toBeGreaterThan(0);
    expect(progressEvents.every((event) => event.processed <= event.total)).toBe(true);
    expect(Math.max(...progressEvents.map((event) => event.processed))).toBe(2);
    expect(progressEvents[progressEvents.length - 1]).toMatchObject({
      processed: 2,
      total: 2,
      percentage: 100,
    });
  });

  it("normalizes mm_bdc alternatives and ignores rows without supplier price", async () => {
    const rows: CsvImportRow[] = [
      {
        ID: "TUBE-INOX-28",
        Materiau: "Tube inox",
        Dimension: "DN15",
        Caracteristique: "Soude",
        F1_nom: "CEDEO",
        F1_prix: "12,50",
        F2_nom: "ARCUS",
        F2_prix: "12,20",
      },
      {
        ID: "CABLE-3G1.5",
        Materiau: "Cable",
        Dimension: "3G1.5",
        Caracteristique: "Cuivre",
        F1_nom: "",
        F1_prix: "",
      },
    ];

    const result = await validatePriceBookRows(
      rows,
      {
        F1_nom: "supplier_name",
        ID: "product_reference",
        F1_prix: "unit_price",
      },
      {
        profile: "mm_bdc",
        lookups: TEST_LOOKUPS,
      }
    );

    expect(result.acceptedRows).toBe(2);
    expect(result.rejectedRowsCount).toBe(0);
    expect(result.ignoredRowsCount).toBe(1);
    expect(result.ignoredRows[0]?.errorCode).toBe("NO_SUPPLIER_PRICE");
  });

  // Sub-lot 2.2/2.9 (D4-16, C-09): the base de chiffrage carries its unit in « Unite »; it was
  // written as null, then defaulted to « u » in SQL, so a tube priced per metre became a unit.
  it("keeps the mm_bdc unit column on every supplier alternative", async () => {
    // Known articles and suppliers of TEST_LOOKUPS, so that every row is accepted.
    const rows: CsvImportRow[] = [
      { ID: "TUBE-INOX-28", Materiau: "Tube inox", Dimension: "DN15", Unite: "ml",
        F1_nom: "CEDEO", F1_prix: "12,50", F2_nom: "ARCUS", F2_prix: "12,20" },
      { ID: "CABLE-3G1.5", Materiau: "Cable", Dimension: "3G1.5", Unite: "U", F1_nom: "CEDEO", F1_prix: "1,10" },
      { ID: "CABLE-3G1.5", Materiau: "Cable", Dimension: "3G1.5", Unite: "", F1_nom: "ARCUS", F1_prix: "1,15" },
    ];

    const result = await validatePriceBookRows(
      rows,
      { F1_nom: "supplier_name", ID: "product_reference", F1_prix: "unit_price" },
      { profile: "mm_bdc", lookups: TEST_LOOKUPS }
    );

    expect(result.rejectedRowsCount).toBe(0);
    expect(result.acceptedItems.map((item) => item.unit)).toEqual(["ml", "ml", "U", null]);
  });

  // The rule of the costing workbook import (unitFromDesignationEnd): without a unit, the one the designation ends with.
  it("keeps on the offer the unit a designation ends with when the row gives none", async () => {
    const mmBdc = await validatePriceBookRows(
      [
        { ID: "TUBE-INOX-28", Materiau: "Inox", Caracteristique: "Tube soudé (ml)", Precision: "28x1,5", Unite: "",
          F1_nom: "CEDEO", F1_prix: "12,50" },
        // The row's unit wins; a size is never a unit.
        { ID: "TUBE-INOX-28", Caracteristique: "Tube soudé (ml)", Unite: "U", F1_nom: "ARCUS", F1_prix: "12,20" },
        { ID: "CABLE-3G1.5", Caracteristique: "Câble 3G (1.5 mm)", F1_nom: "CEDEO", F1_prix: "1,10" },
      ],
      { F1_nom: "supplier_name", ID: "product_reference", F1_prix: "unit_price" },
      { profile: "mm_bdc", lookups: TEST_LOOKUPS },
    );
    expect(mmBdc.rejectedRowsCount).toBe(0);
    expect(mmBdc.acceptedItems.map((item) => item.unit)).toEqual(["ml", "U", null]);

    const generic = await validatePriceBookRows(
      [
        { fournisseur: "CEDEO", ref: "TUBE-INOX-28", libelle: "Tube inox 28 /ml", prix: "10,00" },
        { fournisseur: "ARCUS", ref: "CABLE-3G1.5", libelle: "Câble 3G 1.5 mm", prix: "1,00" },
      ],
      { fournisseur: "supplier_name", ref: "product_reference", libelle: "product_designation", prix: "unit_price" },
      { lookups: TEST_LOOKUPS },
    );
    expect(generic.rejectedRowsCount).toBe(0);
    expect(generic.acceptedItems.map((item) => item.unit)).toEqual(["ml", null]);
  });

  it("lets a filled unit column always win over the designation, in a generic file", async () => {
    const mapping: PriceBookColumnMapping = {
      fournisseur: "supplier_name", ref: "product_reference", libelle: "product_designation", unite: "unit", prix: "unit_price",
    };
    const result = await validatePriceBookRows(
      [
        { fournisseur: "CEDEO", ref: "TUBE-INOX-28", libelle: "Tube acier (ml)", unite: "u", prix: "24,00" },
        { fournisseur: "ARCUS", ref: "TUBE-INOX-28", libelle: "Tube acier (ml)", unite: "", prix: "24,00" },
      ],
      mapping,
      { lookups: TEST_LOOKUPS },
    );
    expect(result.acceptedItems.map((item) => item.unit)).toEqual(["u", "ml"]);
    expect(result.previewRows.map((row) => [row.metadata?.unit, row.metadata?.unitFromDesignation])).toEqual([["u", false], ["ml", true]]);
  });

  it("reads no flow, no male thread, but a unit glued after a word, in both formats", async () => {
    const designations = ["Circulateur 25 m³ / h", "Coude fileté mâle (M)", "Plinthe/ml"];
    const mmBdc = await validatePriceBookRows(
      designations.map((designation, index) => ({
        ID: "TUBE-INOX-28", Caracteristique: designation, F1_nom: "CEDEO", F1_prix: `1${index},00`,
      })),
      { F1_nom: "supplier_name", ID: "product_reference", F1_prix: "unit_price" },
      { profile: "mm_bdc", lookups: TEST_LOOKUPS },
    );
    expect(mmBdc.acceptedItems.map((item) => item.unit)).toEqual([null, null, "ml"]);
    const generic = await validatePriceBookRows(
      designations.map((designation, index) => ({ fournisseur: "CEDEO", ref: "TUBE-INOX-28", libelle: designation, prix: `1${index},00` })),
      { fournisseur: "supplier_name", ref: "product_reference", libelle: "product_designation", prix: "unit_price" },
      { lookups: TEST_LOOKUPS },
    );
    expect(generic.acceptedItems.map((item) => item.unit)).toEqual([null, null, "ml"]);
  });

  it("proposes the unit column for a whole unit header only, and keeps « Prix par unité » a price", () => {
    for (const header of ["Unité", "Unités", "U", "UOM", "Unité de prix", "Unité d’achat", "unite"]) {
      expect(suggestPriceBookColumnMapping(["Fournisseur", "Référence", header, "Prix"])[header], header).toBe("unit");
    }
    for (const header of ["Nombre d’unités par carton", "Unitaire", "Unit price"]) {
      expect(suggestPriceBookColumnMapping(["Fournisseur", "Référence", header])[header], header).not.toBe("unit");
    }
    expect(suggestPriceBookColumnMapping(["Fournisseur", "Référence", "Prix par unité"])).toMatchObject({ "Prix par unité": "unit_price" });
  });

  it("shows in the preview the price the validation read, in cents", async () => {
    const result = await validatePriceBookRows(
      [{ fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "24,000", devise: "USD" }],
      { fournisseur: "supplier_name", ref: "product_reference", prix: "unit_price", devise: "currency" },
      { lookups: TEST_LOOKUPS },
    );
    expect(result.acceptedItems.map((item) => item.unit_price_cents)).toEqual([2400]);
    expect(result.previewRows[0]?.unitPriceCents).toBe(2400);
  });

  it("reads the unit in the file's designation, never in the name of the article it was resolved to", async () => {
    const mapping: PriceBookColumnMapping = { fournisseur: "supplier_name", libelle: "product_designation", prix: "unit_price" };
    const lookups: PriceBookLookups = { ...TEST_LOOKUPS, products: [{ id: PRODUCT_ID_1, reference: null, designation: "Tube acier (ml)" }] };
    // As applyAutomaticResolutions leaves the row: the catalogue's name over the column, the file's designation kept.
    const result = await validatePriceBookRows(
      [{ fournisseur: "CEDEO", libelle: "Tube acier (ml)", prix: "24,00", [priceBookSourceCell("libelle")]: "Tube acier galva" }],
      mapping,
      { lookups },
    );
    expect(result.acceptedItems.map((item) => [item.product_id, item.unit])).toEqual([[PRODUCT_ID_1, null]]);
  });

  it("names in the rows to fix the article of the mapped column as the file has it, whatever a resolution wrote there", async () => {
    // As applyAutomaticResolutions leaves the rows, « NF-1 » and « NF-2 » resolved to the same article.
    const row = (reference: string, unite: string) => ({ fournisseur: "CEDEO", ref_fournisseur: "TUBE-INOX-28",
      [priceBookSourceCell("ref_fournisseur")]: reference, ref_interne: "INT-7", unite, prix: "24,00" });
    const rows = [row("NF-1", "u"), row("NF-2", "ml")];
    const read = async (column: string) => (await validatePriceBookRows(rows,
      { fournisseur: "supplier_name", [column]: "product_reference", unite: "unit", prix: "unit_price" }, { lookups: TEST_LOOKUPS }))
      .rejectedRows.map((rejected) => [rejected.errorCode, rejected.rawReference]);
    expect(await read("ref_fournisseur")).toEqual([["UNIT_CONFLICT", "NF-1"], ["UNIT_CONFLICT", "NF-2"]]);
    expect(await read("ref_interne")).toEqual([["PRODUCT_UNKNOWN", "INT-7"], ["PRODUCT_UNKNOWN", "INT-7"]]);
  });

  it.each([false, true])("keeps the unit conflict even when one row passes the headings (shifted first: %s)", async (first) => {
    const offer = { fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "10,00", unite: "ml", col_5: "" };
    const shifted = { ...offer, unite: "kg", col_5: "la bonne" };
    const result = await validatePriceBookRows(
      [...(first ? [shifted, offer] : [offer, shifted]), { ...offer, prix: "12,00" }],
      { fournisseur: "supplier_name", ref: "product_reference", unite: "unit", prix: "unit_price" },
      { lookups: TEST_LOOKUPS, rowLineNumbers: [2, 3, 4], pastHeadings: { lines: [first ? 2 : 3], firstColumn: 5 } },
    );
    expect(result.acceptedItems.map(item => item.unit_price_cents)).toEqual([1200]);
    expect(result.rejectedRows.map(row => row.errorCode).sort()).toEqual(["ROW_PAST_HEADINGS", "UNIT_CONFLICT"]);
    expect(result.previewRows.map(row => row.status)).toEqual(["invalid", "invalid", "valid"]);
  });

  it("holds back the same offer at two units, and says so on each, instead of keeping the first as a duplicate", async () => {
    const mapping: PriceBookColumnMapping = { fournisseur: "supplier_name", ref: "product_reference", unite: "unit", prix: "unit_price" };
    const result = await validatePriceBookRows(
      [
        { fournisseur: "CEDEO", ref: "TUBE-INOX-28", unite: "u", prix: "24,00" },
        { fournisseur: "CEDEO", ref: "TUBE-INOX-28", unite: "ml", prix: "24,00" },
        // The same unit written otherwise is a duplicate, as before.
        { fournisseur: "CEDEO", ref: "CABLE-3G1.5", unite: "m", prix: "1,00" },
        { fournisseur: "CEDEO", ref: "CABLE-3G1.5", unite: "ML", prix: "1,00" },
        // Another article, another price: untouched.
        { fournisseur: "ARCUS", ref: "TUBE-INOX-28", unite: "u", prix: "24,00" },
      ],
      mapping,
      { lookups: TEST_LOOKUPS },
    );
    expect(result.acceptedItems.map((item) => [item.supplier_id, item.product_id, item.unit])).toEqual([
      [SUPPLIER_ID_1, PRODUCT_ID_2, "m"],
      [SUPPLIER_ID_2, PRODUCT_ID_1, "u"],
    ]);
    expect(result.rejectedRows.map((row) => [row.lineNumber, row.errorCode, row.reason])).toEqual([
      [2, "UNIT_CONFLICT", UNIT_CONFLICT_MESSAGE],
      [3, "UNIT_CONFLICT", UNIT_CONFLICT_MESSAGE],
    ]);
    expect(UNIT_CONFLICT_MESSAGE).toBe("Même article à deux unités : choisissez l’offre à garder.");
    expect(result.ignoredRows.map((row) => row.errorCode)).toEqual(["DUPLICATE_CANDIDATE"]);
    expect(result.previewRows.slice(0, 2).map((row) => [row.status, row.reason])).toEqual([
      ["invalid", UNIT_CONFLICT_MESSAGE],
      ["invalid", UNIT_CONFLICT_MESSAGE],
    ]);
  });

  it("parses mm_bdc rows when headers are lowercase variants", async () => {
    const rows: CsvImportRow[] = [
      {
        id: "TUBE-INOX-28",
        materiau: "Tube inox",
        dimension: "DN15",
        caracteristique: "Soude",
        f1_nom: "CEDEO",
        f1_prix: "12,50",
        devise: "EUR",
      },
    ];

    const result = await validatePriceBookRows(
      rows,
      {
        f1_nom: "supplier_name",
        id: "product_reference",
        f1_prix: "unit_price",
      },
      {
        profile: "mm_bdc",
        lookups: TEST_LOOKUPS,
      }
    );

    expect(result.acceptedRows).toBe(1);
    expect(result.rejectedRowsCount).toBe(0);
    expect(result.ignoredRowsCount).toBe(0);
    expect(result.acceptedItems[0]).toMatchObject({
      supplier_id: SUPPLIER_ID_1,
      product_id: PRODUCT_ID_1,
      unit_price_cents: 1250,
      currency: "EUR",
    });
  });

  it("autofills supplier when one supplier is uniquely identifiable", async () => {
    const rows: CsvImportRow[] = [
      {
        ID: "TUBE-INOX-28",
        F1_nom: "CEDEO",
        F1_prix: "10,00",
      },
      {
        ID: "CABLE-3G1.5",
        F1_nom: "",
        F1_prix: "8,00",
      },
    ];

    const result = await validatePriceBookRows(
      rows,
      {
        F1_nom: "supplier_name",
        ID: "product_reference",
        F1_prix: "unit_price",
      },
      {
        profile: "mm_bdc",
        lookups: TEST_LOOKUPS,
      }
    );

    expect(result.acceptedRows).toBe(2);
    expect(result.autofilledSupplierCount).toBe(1);
  });

  it("surfaces exact Zod validation error when lookup contains a non-UUID identifier", async () => {
    const invalidUuidLookups: PriceBookLookups = {
      suppliers: [{ id: "not-a-uuid", name: "CEDEO" }],
      products: TEST_LOOKUPS.products,
    };

    const result = await validatePriceBookRows(
      [{ fournisseur: "CEDEO", ref: "TUBE-INOX-28", prix: "10,00" }],
      { fournisseur: "supplier_name", ref: "product_reference", prix: "unit_price" },
      { lookups: invalidUuidLookups }
    );

    expect(result.acceptedRows).toBe(0);
    expect(result.rejectedRowsCount).toBe(1);
    expect(result.rejectedRows[0]?.errorCode).toBe("ZOD_VALIDATION_ERROR");
    expect(result.rejectedRows[0]?.reason).toContain("UUID existant");
  });
});
