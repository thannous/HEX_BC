import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CostingWorkbookPurchasesReport } from "@/lib/catalogue/costing-workbook-purchases-contract";

vi.mock("@/lib/catalogue/costing-workbook-companion-file", () => ({
  readWorkbookCompanionSheets: vi.fn(),
}));

import { readWorkbookCompanionSheets } from "@/lib/catalogue/costing-workbook-companion-file";

import { WorkbookPurchasesPanel } from "./WorkbookPurchasesPanel";

/**
 * The dated prices beside the articles of the costing workbook:
 *  1. a workbook without « Achats » nor « Fournisseurs » shows nothing more;
 *  2. the comparison writes nothing, says what is rounded and what is not imported, and why;
 *  3. an unknown supplier is created from the screen, then the comparison runs again;
 *  4. the import sends the comparison's token and the file's name, and says what was written.
 */

const PURCHASES = [["ID (nous)", "Fournisseur", "Prix unitaire", "Date du prix"], ["TUB.F.20", "Tubes Fictifs", 4.31, 46277]];

const REPORT: CostingWorkbookPurchasesReport = {
  confirmed: false, preview_token: "a".repeat(64), to_import: 1, imported: 0, already_registered: 2, duplicates: 0, missing_headers: [],
  proposed: [{
    sheet: "Achats", row: 2, slot: "current", product_id: "p1", article_reference: "TUB.F.20", designation: "Tube fictif DN20",
    matched_by: "workbook_code", supplier_id: "s1", supplier_name: "Tubes Fictifs", supplier_sku: "TF-20", unit_price_cents: 1235,
    rounded_from: 12.345, unit: "ml", article_unit: null, valid_from: "2026-09-12", document: "Devis D-2",
  }],
  not_imported: [{
    sheet: "Achats", row: 3, slot: "current", reason: "supplier_not_found", article_reference: "TUB.F.20",
    supplier_label: "Négoce Ailleurs", supplier_sku: null, value: null,
  }, ...[4, 5, 6].map((row) => ({
    sheet: "Achats" as const, row, slot: "current" as const, reason: "not_a_supplier" as const, article_reference: "TUB.F.20",
    supplier_label: "1", supplier_sku: null, value: null,
  }))],
  suppliers_to_resolve: [{ label: "Négoce Ailleurs", prices: 1, reason: "supplier_not_found", candidates: [] }],
  not_suppliers: [{ label: "1", prices: 3 }],
};

const file = new File(["fictif"], "bible-fictive.xlsm");
const requests: Array<{ url: string; body: Record<string, unknown> }> = [];

beforeEach(() => {
  requests.length = 0;
  vi.stubGlobal("fetch", vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    requests.push({ url, body });
    if (url === "/api/suppliers") return Response.json({ ok: true, data: { item: { id: "s2", name: "Négoce Ailleurs" } } });
    const answer = body.confirm ? { ...REPORT, confirmed: true, preview_token: null, imported: 1 } : REPORT;
    return Response.json({ ok: true, data: answer });
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(readWorkbookCompanionSheets).mockReset();
});

describe("WorkbookPurchasesPanel", () => {
  it("shows nothing for a workbook without dated prices (1)", async () => {
    vi.mocked(readWorkbookCompanionSheets).mockResolvedValue({ sheets: new Map(), date1904: false });
    const { container } = render(<WorkbookPurchasesPanel file={file} fileName="bible-fictive.xlsm" />);
    await waitFor(() => expect(readWorkbookCompanionSheets).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("compares, creates a missing supplier, then imports what the comparison proposed (2, 3, 4)", async () => {
    vi.mocked(readWorkbookCompanionSheets).mockResolvedValue({ sheets: new Map([["Achats", PURCHASES]]), date1904: false });
    const user = userEvent.setup({ delay: null });
    render(<WorkbookPurchasesPanel file={file} fileName="bible-fictive.xlsm" />);

    await user.click(await screen.findByRole("button", { name: "Comparer les prix au catalogue" }));

    expect(await screen.findByText("1 prix à importer")).toBeInTheDocument();
    expect(requests[0]).toMatchObject({ url: "/api/catalogue/workbook-import/supplier-prices", body: { purchases: PURCHASES, confirm: false, source_name: "bible-fictive.xlsm" } });
    expect(screen.getByText("1 prix arrondi au centime")).toBeInTheDocument();
    expect(screen.getByText("Ce libellé ne désigne pas un fournisseur · 3")).toBeInTheDocument();
    expect(screen.getByText("Fournisseur inconnu du catalogue · 1")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Créer le fournisseur Négoce Ailleurs" }));
    await waitFor(() => expect(requests.map(({ url }) => url)).toEqual([
      "/api/catalogue/workbook-import/supplier-prices", "/api/suppliers", "/api/catalogue/workbook-import/supplier-prices",
    ]));

    // Disabled until the second comparison is answered.
    const importPrices = await screen.findByRole("button", { name: "Importer 1 prix" });
    await waitFor(() => expect(importPrices).toBeEnabled());
    await user.click(importPrices);

    expect(await screen.findByText("1 prix fournisseur enregistré, avec sa date et son document.")).toBeInTheDocument();
    expect(requests.at(-1)?.body).toMatchObject({ confirm: true, preview_token: "a".repeat(64), source_name: "bible-fictive.xlsm" });
  });
});
