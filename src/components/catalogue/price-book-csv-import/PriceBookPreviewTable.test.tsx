import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PriceBookPreviewTable } from "@/components/catalogue/price-book-csv-import/PriceBookPreviewTable";
import { PriceBookRejectedRowsTable } from "@/components/catalogue/price-book-csv-import/PriceBookRejectedRowsTable";
import { validatePriceBookRows, type PriceBookLookups } from "@/lib/catalogue/csv-import";

const LOOKUPS: PriceBookLookups = {
  suppliers: [{ id: "11111111-1111-4111-8111-111111111111", name: "Négoce Atlas" }],
  products: [{ id: "33333333-3333-4333-8333-333333333333", reference: "TUB-1", designation: "Tube acier" }],
};

/** The text of a cell, its spaces made plain (a currency is written with a narrow no-break space). */
const plain = (element: HTMLElement) => (element.textContent ?? "").replace(/\s/g, " ");

describe("PriceBookPreviewTable", () => {
  it("writes each price with its unit and says where a unit the row does not give comes from", async () => {
    const validation = await validatePriceBookRows(
      [
        { fournisseur: "Négoce Atlas", ref: "TUB-1", libelle: "Tube acier (ml)", unite: "u", prix: "24,00" },
        { fournisseur: "Négoce Atlas", ref: "TUB-1", libelle: "Tube acier (m²)", unite: "", prix: "25,00" },
      ],
      { fournisseur: "supplier_name", ref: "product_reference", libelle: "product_designation", unite: "unit", prix: "unit_price" },
      { lookups: LOOKUPS },
    );
    render(<PriceBookPreviewTable validation={validation} />);
    const rows = within(screen.getByRole("table")).getAllByRole("row").slice(1);
    const prices = rows.map((row) => plain(within(row).getAllByRole("cell")[3]!));
    expect(prices).toEqual([
      // The unit cell wins: never 24 €/ml for a price in « u ».
      "24,00 €/u",
      "25,00 €/m²Unité lue dans la désignation",
    ]);
  });

  it("shows the price the validation read, never the file's text read a second time", async () => {
    const validation = await validatePriceBookRows(
      [{ fournisseur: "Négoce Atlas", ref: "TUB-1", prix: "24,000", devise: "USD" }],
      { fournisseur: "supplier_name", ref: "product_reference", prix: "unit_price", devise: "currency" },
      { lookups: LOOKUPS },
    );
    expect(validation.acceptedItems.map((item) => item.unit_price_cents)).toEqual([2400]);
    render(<PriceBookPreviewTable validation={validation} />);
    const row = within(screen.getByRole("table")).getAllByRole("row")[1]!;
    const price = plain(within(row).getAllByRole("cell")[3]!);
    // Never « $24,000.00/u »: the file's « 24,000 » is 24 dollars to the validation.
    expect(price).toBe("$24.00/uUnité absente : « u » retenue");
  });

  it("says the « u » a row without any unit is written with", async () => {
    const validation = await validatePriceBookRows(
      [{ fournisseur: "Négoce Atlas", ref: "TUB-1", prix: "12,50" }],
      { fournisseur: "supplier_name", ref: "product_reference", prix: "unit_price" },
      { lookups: LOOKUPS },
    );
    render(<PriceBookPreviewTable validation={validation} />);
    const row = within(screen.getByRole("table")).getAllByRole("row")[1]!;
    expect(plain(within(row).getAllByRole("cell")[3]!)).toBe("12,50 €/uUnité absente : « u » retenue");
  });

  it("explains a refused line once, among the lines to correct, and an ignored one on its own row", async () => {
    const validation = await validatePriceBookRows(
      [
        { fournisseur: "Négoce Inconnu", ref: "TUB-1", prix: "12,50" },
        { fournisseur: "Négoce Atlas", ref: "TUB-1", prix: "douze" },
        { fournisseur: "Négoce Atlas", ref: "TUB-1", prix: "24,00" },
        { fournisseur: "Négoce Atlas", ref: "TUB-1", prix: "24,00" },
      ],
      { fournisseur: "supplier_name", ref: "product_reference", prix: "unit_price" },
      { lookups: LOOKUPS },
    );
    render(<><PriceBookPreviewTable validation={validation} /><PriceBookRejectedRowsTable validation={validation} /></>);
    const [preview, rejected] = screen.getAllByRole("table").map((table) => within(table));
    const [unknown, , , ignored] = preview.getAllByRole("row").slice(1);
    expect(unknown).toHaveTextContent("À corriger");
    expect(unknown).not.toHaveTextContent(/Fournisseur inconnu/);
    expect(ignored).toHaveTextContent(/Doublon détecté/);

    const [supplier, price] = rejected.getAllByRole("row").slice(1);
    expect(supplier).toHaveTextContent(/Fournisseur inconnu/);
    expect(supplier).not.toHaveTextContent(/créer le fournisseur manquant/);
    // Only when it says how: the reason alone would leave the accepted writing unknown.
    expect(price).toHaveTextContent(/Saisir un prix/);
  });
});
