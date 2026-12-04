import { describe, expect, it } from "vitest";

import { readSupplierPdfWorkbook } from "./supplier-pdf-preview";

describe("Tarifs PDF", () => {
  const file = {
    file_name: "Tarifs fictifs.pdf", supplier_name: "Fournisseur fictif", zones: [{
      page: 4, box: { x: 0.1, y: 0.2, width: 0.8, height: 0.5 }, method: "ocr" as const,
      headers: ["Référence", "Désignation", "Unité", "Prix HT", "Devise", "Date tarif"],
      rows: [
        ["V-201", "Vanne d’isolement", "u", "12,50", "EUR", "25/11/2026"],
        ["M-142", "Montage fictif", "u", "95,00", "CHF", "25/11/2026"],
        ["J-22", "Joint fictif", "u", "2,00 USD", "EUR", "25/11/2026"],
      ],
    }],
  };

  it("conserve l’unité, le montant, la date et la source d’un prix relu", () => {
    const [row] = readSupplierPdfWorkbook(file, "2026-12-04").rows;
    expect(row).toMatchObject({
      sheet: "Page 4 · zone 1", supplier_reference: "V-201", currency: "EUR", price_unit_code: "u", price_date: "2026-11-25",
      price: { amount_cents: 1250, unit_decimal: "12.50" }, document: { text: "Tarifs fictifs.pdf, page 4" }, fragile: true, issues: [],
    });
  });

  it("lit la devise collée au montant et relève les symboles incompatibles avec une devise saisie", () => {
    const [zone] = file.zones;
    const inZone = (heading: string, value: string, currency?: string) => readSupplierPdfWorkbook({ ...file, currency,
      zones: [{ ...zone, headers: zone.headers.map((header, index) => index === 3 ? heading : header),
        rows: [["V-201", "Vanne", "u", value, "", "25/11/2026"]] }],
    }, "2026-12-04").rows[0];
    expect(inZone("Prix HT", "12,50EUR")).toMatchObject({ currency: "EUR", price: { amount_cents: 1250 }, issues: [] });
    expect(inZone("Prix HT (£)", "1,25", "EUR")).toMatchObject({ currency: "GBP", price: null, issues: ["currency_conflict"] });
    expect(inZone("Prix HT ($)", "1,25", "EUR")).toMatchObject({ price: null, issues: ["currency_conflict"] });
  });

  it("garde les prix en devise et les devises contradictoires pour contrôle sans les convertir en euros", () => {
    const [, chf, conflict] = readSupplierPdfWorkbook(file, "2026-12-04").rows;
    expect(chf).toMatchObject({ currency: "CHF", price_text: "95,00", price: null, issues: ["unsupported_currency"] });
    expect(conflict).toMatchObject({ price_text: "2,00 USD", price: null, issues: ["currency_conflict"] });
  });
});
