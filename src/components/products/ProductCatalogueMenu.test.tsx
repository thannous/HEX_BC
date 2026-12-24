import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProductCatalogueMenu } from "@/components/products/ProductCatalogueMenu";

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
        onTemplateImport={vi.fn()}
        onCsvImport={vi.fn()}
        workbookImportHref="/dashboard/products/import-workbook"
        exportUrl="/api/catalogue/mergeone-workbook?scope=articles&q=tube"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Plus · Actions du catalogue" }));
    const menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Importer produits et tarifs" })).toBeInTheDocument();
    expect(menu.queryByRole("menuitem", { name: "Télécharger le modèle" })).not.toBeInTheDocument();
    await user.click(menu.getByRole("menuitem", { name: "Exporter vers Excel" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/catalogue/mergeone-workbook?scope=articles&q=tube", { credentials: "same-origin" });
  });
});
