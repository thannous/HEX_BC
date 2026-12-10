import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/products/ProductPriceTemplateImport", () => ({
  ProductPriceTemplateImport: ({ title }: { title: string }) => <div role="dialog" aria-label={title} />,
}));
vi.mock("@/components/products/ImportHistoryDialog", () => ({
  ImportHistoryDialog: () => <div role="dialog" aria-label="Historique des imports" />,
}));

import { AssemblyLibraryActionsMenu } from "@/components/catalogue/AssemblyLibraryActionsMenu";

/** The ouvrage library's « … » menu: the list to Excel, the empty workbook, and the import and its history. */
describe("AssemblyLibraryActionsMenu", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("exports the kits of the searched list, and opens the import that reads the MergeOne workbook", async () => {
    const user = userEvent.setup({ delay: null });
    const fetchMock = vi.fn(async () => new Response(new Blob(["xlsx"]), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AssemblyLibraryActionsMenu search=" kit démo " />);

    await user.click(screen.getByRole("button", { name: "Ouvrir les actions des ouvrages" }));
    let menu = within(await screen.findByRole("menu"));
    expect(menu.getByRole("menuitem", { name: "Télécharger le modèle vide" })).toBeInTheDocument();
    await user.click(menu.getByRole("menuitem", { name: "Exporter vers Excel" }));
    expect(fetchMock).toHaveBeenCalledWith("/api/catalogue/mergeone-workbook?scope=kits&search=kit+d%C3%A9mo", { credentials: "same-origin" });

    await user.click(screen.getByRole("button", { name: "Ouvrir les actions des ouvrages" }));
    menu = within(await screen.findByRole("menu"));
    await user.click(menu.getByRole("menuitem", { name: "Importer depuis Excel" }));
    expect(await screen.findByRole("dialog", { name: "Importer des ouvrages depuis Excel" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Ouvrir les actions des ouvrages" }));
    menu = within(await screen.findByRole("menu"));
    await user.click(menu.getByRole("menuitem", { name: "Historique des imports" }));
    expect(await screen.findByRole("dialog", { name: "Historique des imports" })).toBeInTheDocument();
  });
});
