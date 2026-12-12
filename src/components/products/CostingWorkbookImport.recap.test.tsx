import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";

const PROFILE_ID = "20000000-0000-4000-8000-000000000001";
const role = vi.hoisted(() => ({ current: "admin" as "admin" | "engineer" | "viewer" | "director" }));
vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ profile: { id: "20000000-0000-4000-8000-000000000001", tenant_role: role.current } }),
}));

import { CostingWorkbookImport } from "./CostingWorkbookImport";

/**
 * Lot 4a: the office knows what will be imported before it presses the button. Written before the code; the
 * workbook rows are invented, the network is the only stub.
 *  1. Thousands of drafts are created on one click, with nothing said of what is left to examine, set aside or
 *     corrected, or of the duplicates never searched.
 *  2. A filter or a search hides rows that the import still creates, and nothing says so.
 *  3. The columns dialog reads like an import choice, comes back with every workbook, and closing it leaves an
 *     empty page or drops a header mapping.
 *  4. A member who may not import reads the file and chooses its columns before being refused.
 *  5. A member who cannot validate is offered articles « prêts à valider ».
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const PREFERENCES_KEY = `mergeone:workbook-preview-columns:v1:${PROFILE_ID}`;
const HEADERS = ["ID", "Caractéristique", "Matériau", "Dimension", "Unité", "PR. FO", "Type FO", "Type_ligne"];
const SHEET_ROWS = [
  HEADERS,
  ["TUBE-20", "Tube", "Inox 304L soudé", "DN20", "ml", 12.5, "I4L", "Art"],
  ["COUDE-25", "Coude", "Inox 304L soudé", "DN25", "u", 14, "I4L", "Art"],
];
const CLOSING = "Les articles déjà au catalogue ne sont pas modifiés. Vous pourrez annuler cet import depuis « Imports récents ».";

function report(overrides: Partial<CostingWorkbookImportReport> = {}): CostingWorkbookImportReport {
  return {
    confirmed: false, review_tenant_id: TENANT, articles: 2, new_articles: 2,
    proposed_articles: [{ row: 2, without_supply_type: false }, { row: 3, without_supply_type: false }],
    supply_types: [{ id: "a0000000-0000-4000-8000-000000000001", code: "tube", name: "Tube" }],
    catalogue_differences: [], already_in_catalogue: 0, without_supply_type: 0, supplier_references_not_imported: 0,
    issues: [], issue_count: 0, sections: 0,
    ...overrides,
  };
}

function workbook(rows: unknown[][] = SHEET_ROWS) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), "All_data");
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], "tarif-fictif.xlsx");
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

const respond = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
const success = (data: unknown) => respond(200, { ok: true, data });

const IMPORT = "/api/catalogue/workbook-import";
const sent: Array<Record<string, unknown>> = [];
let answers: Array<() => Promise<Response>> = [];

const importPage = () => screen.getByRole("region", { name: "Importer des articles depuis Excel" });
const fileInput = () => screen.getByLabelText("Fichier Excel") as HTMLInputElement;

function renderImport() {
  const props = { catalogueHref: "/dashboard/products", draftsHref: "/dashboard/products?catalogue_status=draft", onImported: vi.fn() };
  const view = render(<CostingWorkbookImport {...props} />);
  return { ...props, rerender: (visible: boolean) => view.rerender(<CostingWorkbookImport {...props} visible={visible} />) };
}

async function preview(user: ReturnType<typeof userEvent.setup>) {
  await user.upload(fileInput(), workbook());
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
  return within(await within(importPage()).findByRole("region", { name: "Aperçu de l’import" }));
}

async function openRecap(user: ReturnType<typeof userEvent.setup>, label = "Importer 2 articles en brouillon") {
  await user.click(screen.getByRole("button", { name: label }));
  return within(await screen.findByRole("alertdialog", { name: `${label} ?` }));
}

const recapLines = (recap: ReturnType<typeof within>) =>
  within(recap.getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent);

describe("CostingWorkbookImport, what will be imported", () => {
  beforeEach(() => {
    sent.length = 0;
    answers = [];
    role.current = "admin";
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      const url = String(input);
      if (url === `${IMPORT}/suggestions`) {
        return success({
          defaultProvider: "chatgpt_plan",
          providers: {
            chatgpt_plan: { available: false, message: "Forfait indisponible.", models: [], preferences: null },
            personal_api_key: { available: false, message: "Clé indisponible.", models: [], preferences: null },
            decisions: { available: false, message: "Decisions indisponible." },
          },
        });
      }
      if (url !== IMPORT) throw new Error(`Unexpected request to ${url}.`);
      sent.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      const next = answers.shift();
      if (!next) throw new Error("Unexpected import request.");
      return next();
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says before the import only what applies, and imports from the recap's button (1)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report()), () => success({ ...report(), confirmed: true, review_tenant_id: undefined })];
    renderImport();
    const page = await preview(user);

    // Before any search, the duplicates are said not searched, not « 0 ».
    const duplicatesView = page.getByRole("button", { name: "Doublons possibles" });
    expect(duplicatesView).toHaveTextContent("Doublons possiblesnon cherchés");

    const recap = await openRecap(user);
    expect(recapLines(recap)).toEqual(["Doublons possibles : non cherchés"]);
    expect(recap.queryByText(/Les filtres de l’aperçu/)).not.toBeInTheDocument();
    expect(recap.getByText(CLOSING)).toBeVisible();

    // « Revenir à l'aperçu » sends nothing.
    await user.click(recap.getByRole("button", { name: "Revenir à l’aperçu" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(sent.map((body) => body.confirm)).toEqual([false]);

    const again = await openRecap(user);
    await user.click(again.getByRole("button", { name: "Importer 2 articles en brouillon" }));
    expect(await within(importPage()).findByText("Import terminé : 2 brouillons créés.")).toBeInTheDocument();
    expect(sent).toEqual([
      { rows: SHEET_ROWS, confirm: false, layout: "costing" },
      { rows: SHEET_ROWS, confirm: true, layout: "costing", expected_tenant_id: TENANT, source_name: "tarif-fictif.xlsx" },
    ]);
  });

  it("counts the articles to examine and those without family from the preview the import confirms (1)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report({
      without_supply_type: 1,
      proposed_articles: [{ row: 2, without_supply_type: false }, { row: 3, without_supply_type: true }],
    }))];
    renderImport();
    await preview(user);

    const recap = await openRecap(user);
    expect(recapLines(recap)).toEqual(["1 à examiner", "1 sans famille", "Doublons possibles : non cherchés"]);
  });

  it("says that a filter changes the table only, in the table and in the recap (2)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report()), () => success({ ...report(), confirmed: true, review_tenant_id: undefined })];
    renderImport();
    const page = await preview(user);
    const notice = "« Importer 2 articles en brouillon » importe tous les articles proposés, filtres ou non. "
      + "Pour en laisser de côté, écartez leurs lignes.";

    expect(page.queryByText(/articles proposés, filtres ou non/)).not.toBeInTheDocument();
    expect(page.getByRole("button", { name: "Importer et valider les 2 articles affichés" })).toBeVisible();

    const search = page.getByRole("searchbox", { name: "Rechercher un article proposé" });
    await user.type(search, "COUDE");
    expect(page.getByText(`1 article affiché sur 2. ${notice}`)).toBeVisible();
    // The admin's validation says it takes the rows shown, which a filter narrows.
    expect(page.getByRole("button", { name: "Importer et valider l’article affiché" })).toBeVisible();

    const recap = await openRecap(user);
    expect(recap.getByText("Les filtres de l’aperçu ne changent pas l’import : les 2 articles proposés sont importés.")).toBeVisible();
    await user.click(recap.getByRole("button", { name: "Importer 2 articles en brouillon" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    // Every proposed article, whatever the table shows: no selection is sent with the main import.
    expect(sent[1]).toEqual({ rows: SHEET_ROWS, confirm: true, layout: "costing", expected_tenant_id: TENANT, source_name: "tarif-fictif.xlsx" });
  });

  it("drops the filter sentence when the search is cleared (2)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report())];
    renderImport();
    const page = await preview(user);

    const search = page.getByRole("searchbox", { name: "Rechercher un article proposé" });
    await user.type(search, "TUBE");
    expect(page.getByText(/^1 article affiché sur 2\./)).toBeVisible();
    await user.clear(search);
    expect(page.queryByText(/affichés? sur 2\./)).not.toBeInTheDocument();

    const recap = await openRecap(user);
    expect(recap.queryByText(/Les filtres de l’aperçu/)).not.toBeInTheDocument();
  });

  it("opens the columns dialog on a first workbook only, as a display choice (3)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report())];
    renderImport();
    await user.upload(fileInput(), workbook());

    const dialog = within(await screen.findByRole("dialog", { name: "Colonnes à afficher" }));
    expect(dialog.getByText(/Les cases ci-dessous règlent uniquement l’affichage/)).toBeVisible();
    const sample = within(dialog.getByRole("table", { name: /Colonnes reconnues pour l’import/ }));
    expect(sample.getByRole("cell", { name: "TUBE-20" })).toBeVisible();
    expect(sample.getByRole("cell", { name: "12.5" })).toBeVisible();
    expect(sent).toEqual([]);
    // No spinner says the screen works while it waits for the office.
    expect(within(importPage()).queryByText(/Choix des colonnes/)).not.toBeInTheDocument();
  });

  it("goes straight to the preview with a saved display, and keeps the columns button (3)", async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ visibility: [["designation", false]], order: [] }));
    answers = [() => success(report())];
    renderImport();
    await user.upload(fileInput(), workbook());

    const page = within(await within(importPage()).findByRole("region", { name: "Aperçu de l’import" }));
    expect(screen.queryByRole("dialog", { name: "Colonnes à afficher" })).not.toBeInTheDocument();
    expect(page.getByRole("button", { name: "Colonnes à afficher" })).toBeVisible();
    expect(sent).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "costing" }]);
  });

  it("shows the preview of the file when the columns dialog is closed without a choice, and does not ask again (3)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report()), () => success(report())];
    renderImport();
    await user.upload(fileInput(), workbook());

    const dialog = within(await screen.findByRole("dialog", { name: "Colonnes à afficher" }));
    await user.click(dialog.getByRole("button", { name: "Garder l’affichage par défaut" }));

    const page = within(await within(importPage()).findByRole("region", { name: "Aperçu de l’import" }));
    expect(page.getByRole("table", { name: "Articles proposés en brouillon" })).toBeVisible();
    expect(screen.getByText("tarif-fictif.xlsx · 3 lignes lues dans l’onglet « All_data »")).toBeVisible();
    // The default display is kept, and saved: the dialog is offered once, not with every workbook.
    expect(window.localStorage.getItem(PREFERENCES_KEY)).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "Changer de fichier Excel" }));
    await user.upload(fileInput(), workbook());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(screen.queryByRole("dialog", { name: "Colonnes à afficher" })).not.toBeInTheDocument();
  });

  it("saves the default display when the columns dialog is closed with Escape (3)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report())];
    renderImport();
    await user.upload(fileInput(), workbook());
    await screen.findByRole("dialog", { name: "Colonnes à afficher" });

    await user.keyboard("{Escape}");

    expect(await screen.findByRole("table", { name: "Articles proposés en brouillon" })).toBeVisible();
    expect(window.localStorage.getItem(PREFERENCES_KEY)).not.toBeNull();
  });

  it("closes the recap when the page is hidden, and does not reopen it on return (1)", async () => {
    const user = userEvent.setup();
    answers = [() => success(report())];
    const { rerender } = renderImport();
    await preview(user);
    await openRecap(user);

    rerender(false);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    rerender(true);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("keeps a header mapping when the columns dialog is closed without a choice (3)", async () => {
    const user = userEvent.setup();
    const renamed = [["Réf", ...HEADERS.slice(1)], ...SHEET_ROWS.slice(1)];
    answers = [
      () => respond(422, { ok: false, error: { code: "COSTING_WORKBOOK_FORMAT", message: "Ce fichier n’a pas les colonnes du classeur de chiffrage : ID manquantes." } }),
      () => success(report()),
    ];
    renderImport();
    await user.upload(fileInput(), workbook(renamed));
    await user.selectOptions(await screen.findByLabelText("En-tête du classeur à lire comme ID"), "A · Réf");

    await user.click(within(await screen.findByRole("dialog", { name: "Colonnes à afficher" }))
      .getByRole("button", { name: "Garder l’affichage par défaut" }));

    expect(await screen.findByRole("table", { name: "Articles proposés en brouillon" })).toBeVisible();
    expect((sent[1].rows as unknown[][])[0][0]).toBe("ID");
    await user.click(within(screen.getByRole("region", { name: "Corrections appliquées à l’aperçu" })).getByRole("button", { name: "Voir" }));
    expect(screen.getByRole("list", { name: "Corrections" })).toHaveTextContent("A1 : Réf → ID");
  });

  it.each(["viewer", "director"] as const)("says up front that a %s may not import, before any file is read (4)", (tenantRole) => {
    role.current = tenantRole;
    renderImport();

    expect(within(importPage()).getByText("Seuls les administrateurs et les ingénieurs peuvent importer un classeur d’articles.")).toBeVisible();
    // The invitation to choose a file is not said to whom the import is refused.
    expect(within(importPage()).queryByText(/^Choisissez votre classeur d’articles/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Choisir un fichier Excel" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Fichier Excel")).not.toBeInTheDocument();
  });

  it("describes the page and lets an engineer import (4)", () => {
    role.current = "engineer";
    renderImport();

    expect(within(importPage()).getByText(
      "Choisissez votre classeur d’articles (.xlsx ou .xlsm, 20 Mo au plus). L’import crée des articles en brouillon ; "
      + "les articles déjà au catalogue ne sont pas modifiés. Les références fournisseur se reprennent ensuite, dans le second onglet.",
    )).toBeVisible();
    expect(within(importPage()).queryByText(/Seuls les administrateurs/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Choisir un fichier Excel" })).toBeEnabled();
  });

  it("offers a member who cannot validate the articles « sans remarque », and no validation (5)", async () => {
    const user = userEvent.setup();
    role.current = "engineer";
    answers = [() => success(report())];
    renderImport();
    const page = await preview(user);

    expect(page.getByRole("button", { name: "Sans remarque · 2" })).toBeVisible();
    expect(page.getByRole("combobox", { name: "Code famille du classeur" }))
      .toHaveTextContent("I4L · 2 · 2 sans remarque · 0 à examiner");
    expect(page.getByRole("combobox", { name: "Code famille du classeur" })).not.toHaveTextContent(/prêts/);
    expect(page.queryByRole("button", { name: /Prêts à valider/ })).not.toBeInTheDocument();
    expect(page.queryByRole("button", { name: /Importer et valider/ })).not.toBeInTheDocument();
  });
});
