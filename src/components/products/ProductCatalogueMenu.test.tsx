import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductCatalogueMenu } from "@/components/products/ProductCatalogueMenu";

/**
 * Failure mode guarded here: the « État du catalogue » of the products page's « … » menu counts supplier tariffs
 * (covered, without tariff, to revalidate) instead of the articles and their reference price.
 */

describe("ProductCatalogueMenu, État du catalogue", () => {
  afterEach(cleanup);

  it("counts the active articles and those with and without a reference price, no tariff", async () => {
    const user = userEvent.setup({ delay: null });
    render(
      <ProductCatalogueMenu
        stats={{ active: 2484, covered: 1, withoutSupplierPrice: 2483, stale: 7, draft: 0, archived: 0, withReferencePrice: 408, withoutReferencePrice: 2076 }}
        onTemplateImport={vi.fn()}
        onCsvImport={vi.fn()}
        workbookImportHref="/dashboard/products/import-workbook"
        exportUrl="/api/catalogue/mergeone-workbook?scope=articles"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Ouvrir les actions du catalogue" }));
    const menu = within(await screen.findByRole("menu"));
    const terms = menu.getAllByRole("term").map((term) => term.textContent);
    const values = menu.getAllByRole("definition").map((value) => value.textContent?.replace(/\s/g, " "));
    expect(terms).toEqual(["Actifs", "Avec prix", "Sans prix"]);
    expect(values).toEqual(["2 484", "408", "2 076"]);
    expect(menu.queryByText(/Couverts|Sans tarif|À revalider/)).not.toBeInTheDocument();
  });
});

describe("ProductCatalogueMenu, Excel", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("exports the filtered list and downloads the empty workbook, instead of the static v3 template", async () => {
    const user = userEvent.setup({ delay: null });
    const fetchMock = vi.fn(async () => new Response(new Blob(["xlsx"]), {
      status: 200, headers: { "Content-Disposition": 'attachment; filename="mergeone-articles-2026-12-09.xlsx"' },
    }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ProductCatalogueMenu
        stats={{ active: 1, covered: 0, withoutSupplierPrice: 0, stale: 0, draft: 0, archived: 0, withReferencePrice: 0, withoutReferencePrice: 1 }}
        onTemplateImport={vi.fn()}
        onCsvImport={vi.fn()}
        workbookImportHref="/dashboard/products/import-workbook"
        exportUrl="/api/catalogue/mergeone-workbook?scope=articles&q=tube"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Ouvrir les actions du catalogue" }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Importer produits et tarifs" })).toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Télécharger le modèle" })).not.toBeInTheDocument();
    await user.click(menu.getByRole("menuitem", { name: "Exporter vers Excel" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/catalogue/mergeone-workbook?scope=articles&q=tube", { credentials: "same-origin" });
  });
});
