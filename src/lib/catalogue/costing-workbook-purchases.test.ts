import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  readWorkbookPurchasePrices,
  workbookDateOnly,
  workbookNonSupplierLabel,
  workbookPriceCents,
} from "@/lib/catalogue/costing-workbook-purchases";

/**
 * Failure modes guarded here (dated supplier prices of the costing workbook):
 *  1. a date is read one day early or late depending on the machine's time zone (the template reader's bug in
 *     Europe/Paris);
 *  2. a price finer than a cent is stored as a float, truncated, or rounded without saying so;
 *  3. a former price is lost, or read without its own date and document;
 *  4. a price the workbook sets aside (« Rapprochement non retenu ») is imported, or silently dropped;
 *  5. a price without a date is imported as today's;
 *  6. a label that names no supplier (« 1 », « Estimation interne ») is taken for a supplier.
 */

const PURCHASE_HEADER = [
  "ID (nous)", "Fournisseur", "Désignation", "Réf.", "Prix unitaire", "Unité de prix", "Conditionnement", "Qté par cond.",
  "Prix du cond.", "Date du prix", "Document", "Ancien prix 1", "Date ancien prix 1", "Document ancien prix 1",
  "Ancien prix 2", "Date ancien prix 2", "Document ancien prix 2", "Observations", "Report en base",
];

function purchase(values: Partial<Record<string, string | number | null>>) {
  return PURCHASE_HEADER.map((header) => values[header] ?? null);
}

// 46277 is 2026-09-12 in Excel’s 1900 system; 46110 is 2026-03-29, the night clocks go forward in Paris.
const SEPT_12 = 46277;
const MARCH_29 = 46110;

describe("workbookDateOnly", () => {
  const zone = process.env.TZ;
  beforeAll(() => { process.env.TZ = "Europe/Paris"; });
  afterAll(() => { process.env.TZ = zone; });

  it("reads the day an Excel serial shows whatever the machine's time zone (1)", () => {
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(-60);
    expect(workbookDateOnly(SEPT_12)).toBe("2026-09-12");
    expect(workbookDateOnly(MARCH_29)).toBe("2026-03-29");
    // The time of day a serial may carry is not a day.
    expect(workbookDateOnly(SEPT_12 + 0.99)).toBe("2026-09-12");
    expect(workbookDateOnly(SEPT_12 - 1462, { date1904: true })).toBe("2026-09-12");
  });

  it("reads a written date, and nothing else", () => {
    expect(workbookDateOnly("12/09/2026")).toBe("2026-09-12");
    expect(workbookDateOnly("2026-09-12")).toBe("2026-09-12");
    expect(workbookDateOnly("31/02/2026")).toBeNull();
    expect(workbookDateOnly("septembre")).toBeNull();
    expect(workbookDateOnly(null)).toBeNull();
  });
});

describe("workbookPriceCents", () => {
  it("keeps whole cents and rounds a finer price half up, saying from what (2)", () => {
    expect(workbookPriceCents(3.82)).toEqual({ cents: 382, rounded_from: null });
    expect(workbookPriceCents(19.099999999999998)).toEqual({ cents: 1910, rounded_from: null });
    expect(workbookPriceCents(1.005)).toEqual({ cents: 101, rounded_from: 1.005 });
    expect(workbookPriceCents(0.0349)).toEqual({ cents: 3, rounded_from: 0.0349 });
    expect(workbookPriceCents("2,50 €")).toEqual({ cents: 250, rounded_from: null });
    expect(workbookPriceCents("sur devis")).toBeNull();
    expect(workbookPriceCents(-1)).toBeNull();
  });
});

describe("readWorkbookPurchasePrices", () => {
  it("reads the current and former prices of a row, each with its date and document (3)", () => {
    const reading = readWorkbookPurchasePrices({
      purchases: [
        PURCHASE_HEADER,
        purchase({
          "ID (nous)": "TUB.FICT.20", "Fournisseur": "Tubes Fictifs", "Désignation": "Tube fictif DN20", "Réf.": "TF-20",
          "Prix unitaire": 4.31, "Unité de prix": "m", "Date du prix": SEPT_12, "Document": "Devis D-2",
          "Ancien prix 1": 3.6, "Date ancien prix 1": MARCH_29, "Document ancien prix 1": "Devis D-1",
        }),
      ],
    });
    expect(reading.skipped).toEqual([]);
    expect(reading.prices.map(({ slot, unit_price_cents, valid_from, document, unit_label, unit_code, supplier_sku }) =>
      ({ slot, unit_price_cents, valid_from, document, unit_label, unit_code, supplier_sku }))).toEqual([
      { slot: "current", unit_price_cents: 431, valid_from: "2026-09-12", document: "Devis D-2", unit_label: "m", unit_code: "ml", supplier_sku: "TF-20" },
      { slot: "former_1", unit_price_cents: 360, valid_from: "2026-03-29", document: "Devis D-1", unit_label: "m", unit_code: "ml", supplier_sku: "TF-20" },
    ]);
    expect(reading.prices[0]).toMatchObject({ sheet: "Achats", row: 2, article_reference: "TUB.FICT.20", supplier_label: "Tubes Fictifs" });
  });

  it("lists the prices it cannot import with their reason, and those the workbook sets aside (4, 5)", () => {
    const reading = readWorkbookPurchasePrices({
      purchases: [
        PURCHASE_HEADER,
        purchase({ "ID (nous)": "A.1", "Fournisseur": "Tubes Fictifs", "Prix unitaire": 2, "Date du prix": null }),
        purchase({ "ID (nous)": "A.2", "Fournisseur": "Tubes Fictifs", "Prix unitaire": 0.004, "Date du prix": SEPT_12 }),
        purchase({ "ID (nous)": "A.3", "Fournisseur": "Tubes Fictifs", "Prix unitaire": 5, "Date du prix": SEPT_12,
          "Ancien prix 1": 4, "Date ancien prix 1": MARCH_29,
          "Report en base": "Rapprochement non retenu : la réf. est liée à 2 ID" }),
        purchase({ "ID (nous)": "A.4", "Fournisseur": "Tubes Fictifs", "Prix unitaire": "#N/A", "Date du prix": SEPT_12 }),
        // A row without any price says nothing.
        purchase({ "ID (nous)": "A.5", "Fournisseur": "Tubes Fictifs" }),
      ],
    });
    expect(reading.prices).toEqual([]);
    expect(reading.skipped.map(({ row, slot, reason, value }) => [row, slot, reason, value])).toEqual([
      [2, "current", "date_missing", null],
      [3, "current", "price_below_cent", "0.004"],
      [4, "current", "not_retained_by_workbook", "Rapprochement non retenu : la réf. est liée à 2 ID"],
      [4, "former_1", "not_retained_by_workbook", "Rapprochement non retenu : la réf. est liée à 2 ID"],
      [5, "current", "price_unreadable", "#N/A"],
    ]);
  });

  it("reads the recorded and previous prices of the suppliers sheet, below its title, in euros only", () => {
    const header = ["Fournisseur", "ID (nous)", "Référence fournisseur", "Désignation", "Unité", "Prix relevé (€/unité)",
      "Date relevé", "Prix précédent (€/unité)", "Date prix précédent", "Devise", "Source / devis", "URL"];
    const reading = readWorkbookPurchasePrices({
      supplierPrices: [
        ["Tableau des fournisseurs"],
        header,
        ["Robinets Fictifs", "VAN.FICT.15", "RF-15", "Vanne fictive DN15", "U", 12.5, "12/09/2026", 11.9, MARCH_29, "EUR", "Relevé site", "https://example.test/rf-15"],
        ["Robinets Fictifs", "VAN.FICT.20", "RF-20", "Vanne fictive DN20", "U", 14, SEPT_12, null, null, "USD", null, null],
        ["Robinets Fictifs", "VAN.FICT.25", "RF-25", "Vanne fictive DN25", "U", null, null, null, null, null, null, null],
      ],
    });
    expect(reading.prices.map(({ row, slot, unit_price_cents, valid_from, product_url, document }) =>
      [row, slot, unit_price_cents, valid_from, product_url, document])).toEqual([
      [3, "recorded", 1250, "2026-09-12", "https://example.test/rf-15", "Relevé site"],
      [3, "previous", 1190, "2026-03-29", "https://example.test/rf-15", "Relevé site"],
    ]);
    expect(reading.skipped.map(({ row, reason }) => [row, reason])).toEqual([[4, "currency_not_euro"]]);
  });

  it("says when a sheet lacks the headers it is read by", () => {
    const reading = readWorkbookPurchasePrices({ purchases: [["Article", "Prix"], ["A", 1]] });
    expect(reading.missing_headers).toEqual([{ sheet: "Achats", headers: ["Fournisseur", "Prix unitaire", "Date du prix"] }]);
  });
});

describe("workbookNonSupplierLabel", () => {
  it("tells a supplier from a slot number, an internal estimate or a named quote (6)", () => {
    for (const label of ["1", "2", "Estimation interne", "Devis Isolants", "Commande Chevilles", "Modèle régression", ""]) {
      expect(workbookNonSupplierLabel(label), label).toBe(true);
    }
    for (const label of ["Tubes Fictifs", "Robinets du Nord", "DEVISA Distribution"]) {
      expect(workbookNonSupplierLabel(label), label).toBe(false);
    }
  });
});
