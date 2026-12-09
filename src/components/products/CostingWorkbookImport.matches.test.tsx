import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CostingWorkbookImportReport,
  CostingWorkbookSupplierReferenceReport,
} from "@/lib/catalogue/costing-workbook-contract";

import { CostingWorkbookImport } from "./CostingWorkbookImport";

/**
 * Failure modes of the rows the catalogue recognised by the code an article was imported under (lot 9), written
 * with the screen. The workbook, its articles and the company's are invented; the network is the only stub.
 *  1. A row that counts « déjà au catalogue » because an article renamed since was imported under its code says
 *     nothing: the office cannot tell which article it falls on, nor open it to forget the code.
 *  2. A row recognised by its reference is said to be recognised by a code, or the counts change.
 *  3. A supplier reference proposed on an article found by that code does not say so.
 */

const RENAMED = "90000000-0000-4000-8000-000000000012";
const SHEET_ROWS = [
  ["ID", "Caractéristique", "Matériau", "Unité", "PR. FO", "Type FO", "F1_nom", "F1_ref", "Type_ligne"],
  ["A-12", "Tube cuivre 12", "Cuivre", "ml", 4.2, "CUI", "Comptoir Fictif", "CF-12", "Art"],
  ["PLB-0099", "Raccord cuivre 12", "Cuivre", "u", 1.1, "CUI", null, null, "Art"],
  ["TUB-20", "Tube cuivre 20", "Cuivre", "ml", 6, "CUI", null, null, "Art"],
];

const ARTICLES: CostingWorkbookImportReport = {
  confirmed: false,
  articles: 3,
  new_articles: 1,
  proposed_articles: [{ row: 4, without_supply_type: true }],
  supply_types: [],
  catalogue_differences: [{ row: 2, product_id: RENAMED, unit_price_cents: 390, unit: "ml", is_active: true }],
  catalogue_matches: [
    { row: 2, product_id: RENAMED, matched_by: "imported_code", reference: "PLB-0012", designation: "Tube cuivre 12" },
  ],
  already_in_catalogue: 2,
  without_supply_type: 1,
  supplier_references_not_imported: 0,
  issues: [],
  issue_count: 0,
  sections: 0,
};

const SUPPLIERS: CostingWorkbookSupplierReferenceReport = {
  confirmed: false,
  to_import: 1,
  imported: 0,
  already_registered: 0,
  duplicates: 0,
  preview_token: "b".repeat(64),
  proposed: [{
    row: 2, slot: 1, article_reference: "PLB-0012", supplier_name: "Comptoir Fictif", product_id: RENAMED,
    matched_by: "imported_code", designation: "Tube cuivre 12",
  }],
  for_decision: [],
};

const LINE = "Reconnu par son code d’import « A-12 » : article";
// The link opens the article in a new tab, and says so.
const ARTICLE_LINK = "« PLB-0012 — Tube cuivre 12 » (nouvel onglet)";
const articleHref = `/dashboard/products?product_id=${RENAMED}`;

function costingWorkbook(rows: unknown[][] = SHEET_ROWS) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "All_data");
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], "classeur-fictif.xlsx");
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

const respond = (body: unknown) =>
  Promise.resolve(new Response(JSON.stringify({ ok: true, data: body }), { status: 200, headers: { "content-type": "application/json" } }));

describe("CostingWorkbookImport, rows recognised by an imported code", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input) => {
      const url = String(input);
      if (url.endsWith("/supplier-references")) return respond(SUPPLIERS);
      if (url.startsWith("/api/catalogue/supplier-aliases")) return respond({ items: [] });
      if (url.startsWith("/api/suppliers")) return respond({ items: [{ id: "s1", name: "Comptoir Fictif" }] });
      if (url.endsWith("/suggestions")) return respond({ providers: {} });
      return respond(ARTICLES);
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names the article a row falls on by its imported code, with a link to it, and keeps the counts (1, 2, 3)", async () => {
    const user = userEvent.setup();
    render(<CostingWorkbookImport catalogueHref="/dashboard/products" draftsHref="/dashboard/products?catalogue_status=draft" onImported={vi.fn()} />);

    await user.upload(screen.getByLabelText("Fichier Excel") as HTMLInputElement, costingWorkbook());
    await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
    const matches = await screen.findByRole("region", { name: "Articles reconnus par leur code d’import" });

    expect(screen.getByText("2 déjà au catalogue (inchangés)")).toBeVisible();
    expect(within(matches).getByText(
      "1 ligne déjà au catalogue l’est par le code d’import d’un article renommé depuis. Un administrateur peut oublier ce code depuis la fiche de l’article.",
    )).toBeVisible();
    // Only the row found by its imported code: the one found by its reference is only counted.
    expect(within(matches).getAllByRole("listitem")).toHaveLength(1);
    expect(within(matches).getByText(LINE, { exact: false })).toBeVisible();
    expect(within(matches).getByRole("link", { name: ARTICLE_LINK })).toHaveAttribute("href", articleHref);

    // The gap of that row says it too.
    await user.click(screen.getByRole("button", { name: /Écarts avec le catalogue/ }));
    const gaps = await screen.findByRole("table", { name: /diffère du classeur/ });
    expect(within(gaps).getByRole("link", { name: ARTICLE_LINK })).toHaveAttribute("href", articleHref);

    // Each price with the unit it is for.
    const gap = within(gaps).getAllByRole("row")[1]!;
    expect(within(gap).getAllByRole("cell").slice(2, 4).map((cell) => cell.textContent?.replace(/\s/g, " "))).toEqual(["4,20 €/ml", "3,90 €/ml"]);

    await user.click(screen.getByRole("tab", { name: "Références fournisseur" }));
    const proposed = await screen.findByRole("table", { name: "Références proposées à l’import" });
    expect(within(proposed).getByText(LINE, { exact: false })).toBeVisible();
    await waitFor(() => expect(within(proposed).getByRole("link", { name: ARTICLE_LINK })).toHaveAttribute("href", articleHref));
  });

  it("writes each gap's prices with their units, and says a unit read in the designation (never 4,20 €/ml for 3,90 €/u)", async () => {
    const rows = SHEET_ROWS.map((row, index) => (index === 1 ? ["A-12", "Tube cuivre 12 (ml)", "Cuivre", "", 4.2, "CUI", null, null, "Art"] : row));
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input) => {
      const url = String(input);
      if (url.endsWith("/supplier-references")) return respond({ ...SUPPLIERS, proposed: [], to_import: 0 });
      if (url.startsWith("/api/catalogue/supplier-aliases")) return respond({ items: [] });
      if (url.startsWith("/api/suppliers")) return respond({ items: [] });
      if (url.endsWith("/suggestions")) return respond({ providers: {} });
      return respond({
        ...ARTICLES, catalogue_matches: [],
        catalogue_differences: [{ row: 2, product_id: RENAMED, unit_price_cents: 390, unit: "u", is_active: true }],
      });
    }));
    const user = userEvent.setup();
    render(<CostingWorkbookImport catalogueHref="/dashboard/products" draftsHref="/dashboard/products?catalogue_status=draft" onImported={vi.fn()} />);
    await user.upload(screen.getByLabelText("Fichier Excel") as HTMLInputElement, costingWorkbook(rows));
    await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
    await user.click(await screen.findByRole("button", { name: /Écarts avec le catalogue/ }));
    const gaps = await screen.findByRole("table", { name: /diffère du classeur/ });
    const gap = within(gaps).getAllByRole("row")[1]!;
    expect(within(gap).getAllByRole("cell").slice(2, 4).map((cell) => cell.textContent?.replace(/\s/g, " ")))
      .toEqual(["4,20 €/mlUnité lue dans la désignation", "3,90 €/u"]);
  });
});
