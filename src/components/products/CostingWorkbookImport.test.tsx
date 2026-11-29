import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";

import { CostingWorkbookImport } from "./CostingWorkbookImport";

/**
 * Failure modes, written before the code (TI-690, lot 1: the office imports its costing workbook into
 * catalogue drafts from the catalogue page). The workbook rows are invented; the network is the only stub.
 *  1. Something is written before the office has seen what the import will do: the first request after
 *     choosing a file and its preview columns is not a preview (`confirm: false`), or the preview's counts are not said in words.
 *  2. Confirming sends `confirm: true` more than once, or other rows than the previewed ones; the import can be
 *     started again while a request is running.
 *  3. With nothing new to import, the import button stays enabled (an empty import that says « terminé »).
 *  4. A file without the « All_data » sheet is refused, or the screen does not name the sheet it read instead.
 *  5. A refusal (422 format, 403 rights) or a network failure is lost, shown outside the page, or clears the
 *     chosen file so that the office must choose it again to retry.
 *  6. Returning to the import page shows the previous file, preview or result; an answer that arrives after the
 *     page was left fills the new one.
 *  7. After the import the catalogue list is not refreshed, or there is no way to reach the drafts.
 *  8. (added with the route's contract, after the first version of the workflow) An import that stopped half-way
 *     (COSTING_WORKBOOK_IMPORT_INCOMPLETE) keeps offering the stale preview's count, does not refresh the list
 *     although drafts were created, or gives no way to import what is left.
 *  9. (found by review) A refusal that carries a sentence of the server (a 409 « un article vient d’être
 *     ajouté », a 500 that says what failed) is replaced by a generic « erreur 409 »; after a 409 on the
 *     confirmation, the stale preview is still offered instead of a new one.
 * 10. (audit) Rows hidden or filtered out in Excel are previewed and imported like the others, without a word; or
 *     they are left out with no way to bring them back; or the screen treats them as exclusions the office made
 *     (a question before changing file). (review) A hidden title or header row counts as left out; a hidden row the
 *     office excludes itself after reinstating is still taken for the file's doing.
 * 11. (audit) A column the reader needs sits past the 60th: the screen only says it is missing. (review) The warning
 *     stays after the office has pointed that column to another header.
 */

const SHEET_ROWS = [
  ["ID", "Caractéristique", "Matériau", "Type_ligne"],
  ["Tub.X4so.20", "Tube", "Inox 304L soudé", "Art"],
];

function report(overrides: Partial<CostingWorkbookImportReport> = {}): CostingWorkbookImportReport {
  return {
    confirmed: false,
    articles: 2621,
    new_articles: 1842,
    already_in_catalogue: 779,
    without_supply_type: 31,
    supplier_references_not_imported: 613,
    issues: [
      { row: 7, reference: "Rob.V.15", message: "Unité absente : « u » retenue." },
      { row: 9, reference: null, message: "Ligne sans référence (colonne ID) : ignorée." },
    ],
    issue_count: 57,
    sections: 40,
    ...overrides,
  };
}

function workbookFile(name: string, sheets: Record<string, unknown[][]>, prepare?: (sheet: XLSX.WorkSheet) => void) {
  const book = XLSX.utils.book_new();
  for (const [sheetName, rows] of Object.entries(sheets)) {
    const sheet = XLSX.utils.aoa_to_sheet(rows);
    if (sheetName === "All_data") prepare?.(sheet);
    XLSX.utils.book_append_sheet(book, sheet, sheetName);
  }
  const bytes = XLSX.write(book, { bookType: name.endsWith(".xlsm") ? "xlsm" : "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

const costingWorkbook = () => workbookFile("bible-chiffrage.xlsm", { Sommaire: [["Bible"]], All_data: SHEET_ROWS });

function respond(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}
const success = (data: CostingWorkbookImportReport) => respond(200, { ok: true, data });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

// The accessible name keeps the narrow no-break space that French puts between thousands.
const IMPORT_1842 = `Importer ${(1842).toLocaleString("fr-FR")} articles en brouillon`;

const fetchMock = vi.fn<typeof fetch>();
function sentBodies() {
  return fetchMock.mock.calls.map(([url, init]) => {
    expect(url).toBe("/api/catalogue/workbook-import");
    expect(init?.method).toBe("POST");
    return JSON.parse(String(init?.body)) as { rows: unknown[][]; confirm: boolean };
  });
}

function renderImport() {
  const props = {
    catalogueHref: "/dashboard/products?size=100",
    draftsHref: "/dashboard/products?catalogue_status=draft&size=100",
    onImported: vi.fn(),
    onImportRecorded: vi.fn(),
  };
  const view = render(<CostingWorkbookImport {...props} />);
  return { ...view, props };
}

async function showWorkbookPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
}

const fileInput = () => screen.getByLabelText("Fichier Excel") as HTMLInputElement;
const importPage = () => screen.getByRole("region", { name: "Importer des articles depuis Excel" });


/** The main import opens its recap: it is sent from the recap's button, which bears the same words. */
async function confirmImport(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole("button", { name }));
  const recap = await screen.findByRole("alertdialog");
  await user.click(within(recap).getByRole("button", { name }));
}
describe("CostingWorkbookImport", () => {
  beforeEach(() => {
    // No saved display of the preview: each workbook opens the columns dialog first.
    window.localStorage.clear();
    fetchMock.mockReset();
    const fetchImport: typeof fetch = (input, init) => input === "/api/catalogue/workbook-import/suggestions" && init?.method === "GET"
      ? respond(200, { ok: true, data: {
        defaultProvider: "chatgpt_plan",
        providers: {
          chatgpt_plan: { available: false, message: "Forfait indisponible.", models: [], preferences: null },
          personal_api_key: { available: false, message: "Clé indisponible.", models: [], preferences: null },
          decisions: { available: false, message: "Decisions indisponible." },
        },
      } })
      : fetchMock(input, init);
    vi.stubGlobal("fetch", fetchImport);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("previews the import before any write and says its counts in words (1)", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementationOnce(() => success(report()));
    renderImport();

    await user.upload(fileInput(), costingWorkbook());
    expect(await screen.findByRole("dialog", { name: "Colonnes à afficher" })).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    await showWorkbookPreview(user);

    const preview = await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(sentBodies()).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "costing" }]);
    for (const sentence of [
      "1 842 nouveaux articles en brouillon",
      "779 déjà au catalogue (inchangés)",
      "31 sans famille",
      "613 références fournisseur à traiter séparément.",
    ]) {
      expect(within(preview).getByText(sentence)).toBeInTheDocument();
    }
    await user.click(within(preview).getByRole("button", { name: "Remarques sur le classeur" }));
    for (const sentence of [
      "57 remarques sur le classeur",
      "Ligne 7 · Rob.V.15 : Unité absente : « u » retenue.",
      "Ligne 9 : Ligne sans référence (colonne ID) : ignorée.",
      "Les 2 premières sur 57.",
    ]) {
      expect(within(preview).getByText(sentence)).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: IMPORT_1842 })).toBeEnabled();
  });

  it("confirms once with confirm: true and the previewed rows, then refreshes the list and offers the drafts (2, 7)", async () => {
    const user = userEvent.setup();
    const confirmation = deferred<Response>();
    fetchMock
      .mockImplementationOnce(() => success(report()))
      .mockImplementationOnce(() => confirmation.promise);
    const { props } = renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);
    const importButton = await screen.findByRole("button", { name: IMPORT_1842 });
    await user.click(importButton);
    // Nothing is sent before the recap is confirmed; the recap's button sends it once, then is gone.
    expect(sentBodies()).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "costing" }]);
    const recap = await screen.findByRole("alertdialog", { name: `${IMPORT_1842} ?` });
    await user.click(within(recap).getByRole("button", { name: IMPORT_1842 }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    await user.click(importButton);

    expect(within(importPage()).getByText("Création des brouillons…")).toBeInTheDocument();
    expect(importButton).toBeDisabled();
    expect(fileInput()).toBeDisabled();
    expect(screen.getByRole("button", { name: "Changer de fichier Excel" })).toBeDisabled();
    // The file's name travels with the confirmation only: the import is recorded under it.
    expect(sentBodies()).toEqual([
      { rows: SHEET_ROWS, confirm: false, layout: "costing" },
      { rows: SHEET_ROWS, confirm: true, layout: "costing", source_name: "bible-chiffrage.xlsm" },
    ]);
    expect(props.onImported).not.toHaveBeenCalled();

    await act(async () => {
      confirmation.resolve(new Response(JSON.stringify({ ok: true, data: report({ confirmed: true }) }), { status: 200 }));
    });

    expect(await within(importPage()).findByText("Import terminé : 1 842 brouillons créés.")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(props.onImported).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: IMPORT_1842 })).not.toBeInTheDocument();

    expect(screen.getByRole("link", { name: "Voir les brouillons" })).toHaveAttribute("href", props.draftsHref);
  });

  it("keeps the import button disabled when nothing is new, and says so (3)", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementationOnce(() => success(report({
      new_articles: 0, already_in_catalogue: 2621, without_supply_type: 0, supplier_references_not_imported: 0,
      issues: [], issue_count: 0,
    })));
    renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);

    expect(await within(importPage()).findByText("Aucun nouvel article en brouillon")).toBeInTheDocument();
    expect(within(importPage()).getByText("2 621 déjà au catalogue (inchangés)")).toBeInTheDocument();
    expect(within(importPage()).queryByText(/pas reprises? : elles? le sera/)).not.toBeInTheDocument();
    const importButton = screen.getByRole("button", { name: "Importer 0 article en brouillon" });
    expect(importButton).toBeDisabled();
    await user.click(importButton);
    expect(sentBodies()).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "costing" }]);
  });

  it("reads the only sheet of a workbook without the All_data sheet, and names the sheet it read (4)", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() => success(report()));
    renderImport();

    await user.upload(fileInput(), workbookFile("autre-classeur.xlsx", { Feuil1: SHEET_ROWS }));
    await showWorkbookPreview(user);

    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(within(importPage()).getByText("autre-classeur.xlsx · 2 lignes lues dans l’onglet « Feuil1 »")).toBeVisible();
    expect(sentBodies()).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "list" }]);
    // One sheet to read: no other is offered.
    expect(within(importPage()).queryByLabelText("Onglet lu")).not.toBeInTheDocument();
  });

  it.each([
    [422, { ok: false, error: { code: "COSTING_WORKBOOK_FORMAT", message: "Ce fichier n’a pas les colonnes du classeur de chiffrage (onglet « All_data ») : Type_ligne manquantes." } },
      "Ce fichier n’a pas les colonnes du classeur de chiffrage (onglet « All_data ») : Type_ligne manquantes."],
    [403, { ok: false, error: { code: "FORBIDDEN", message: "La gestion du catalogue est réservée aux administrateurs." } },
      "La gestion du catalogue est réservée aux administrateurs."],
    [403, { ok: false }, "L’import du classeur est réservé aux administrateurs et aux ingénieurs."],
    [500, { ok: false, error: { code: "INTERNAL_ERROR", message: "Impossible de lire les articles du catalogue." } },
      "Impossible de lire les articles du catalogue."],
    [500, { ok: false }, "L’import n’a pas abouti. Réessayez dans un instant."],
    // The schema's « Payload invalide. » says nothing to the office: the dialog's own sentence instead.
    [400, { ok: false, error: { code: "VALIDATION_ERROR", message: "Payload invalide." } },
      "Le serveur a refusé le contenu de l’onglet « All_data »."],
  ])("shows the %i refusal's sentence on the import page and keeps the chosen file (5, 9)", async (status, body, sentence) => {
    const user = userEvent.setup();
    fetchMock.mockImplementationOnce(() => respond(status, body));
    renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);

    expect(await within(importPage()).findByRole("alert")).toHaveTextContent(sentence);
    expect(fileInput().files?.[0]?.name).toBe("bible-chiffrage.xlsm");
  });

  it("says when the server did not answer, and retries with the same file without choosing it again (5)", async () => {
    const user = userEvent.setup();
    fetchMock
      .mockImplementationOnce(() => Promise.reject(new TypeError("Failed to fetch")))
      .mockImplementationOnce(() => success(report()));
    renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);
    expect(await within(importPage()).findByRole("alert")).toHaveTextContent(
      "Le serveur n’a pas répondu. Vérifiez la connexion, puis réessayez.",
    );

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));

    expect(await within(importPage()).findByText("1 842 nouveaux articles en brouillon")).toBeInTheDocument();
    expect(within(importPage()).queryByRole("alert")).not.toBeInTheDocument();
    expect(sentBodies()).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "costing" }, { rows: SHEET_ROWS, confirm: false, layout: "costing" }]);
  });

  it("keeps the preview and the import button after a refused confirmation (5)", async () => {
    const user = userEvent.setup();
    fetchMock
      .mockImplementationOnce(() => success(report()))
      .mockImplementationOnce(() => respond(403, { ok: false, error: { message: "La gestion du catalogue est réservée aux administrateurs." } }));
    const { props } = renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);
    await confirmImport(user, IMPORT_1842);

    expect(await within(importPage()).findByRole("alert")).toHaveTextContent("La gestion du catalogue est réservée aux administrateurs.");
    expect(within(importPage()).getByText("1 842 nouveaux articles en brouillon")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: IMPORT_1842 })).toBeEnabled();
    expect(props.onImported).not.toHaveBeenCalled();
  });

  it("after an import stopped half-way, refreshes the list, drops the stale preview and previews what is left (8)", async () => {
    const user = userEvent.setup();
    const stopped = "L’import s’est arrêté : 500 brouillons créés sur 1 842, avec 120 références fournisseurs. "
      + "Relancez l’import du même classeur : il ne crée que les articles qui manquent encore au catalogue.";
    fetchMock
      .mockImplementationOnce(() => success(report()))
      .mockImplementationOnce(() => respond(500, {
        ok: false,
        error: { code: "COSTING_WORKBOOK_IMPORT_INCOMPLETE", message: stopped, details: { report: report({ confirmed: true, new_articles: 500 }) } },
      }))
      .mockImplementationOnce(() => success(report({ new_articles: 1342, already_in_catalogue: 1279 })));
    const { props } = renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);
    await confirmImport(user, IMPORT_1842);

    expect(await within(importPage()).findByRole("alert")).toHaveTextContent(stopped);
    expect(props.onImported).toHaveBeenCalledTimes(1);
    expect(props.onImportRecorded).toHaveBeenCalledTimes(1);
    expect(within(importPage()).queryByText("1 842 nouveaux articles en brouillon")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: IMPORT_1842 })).not.toBeInTheDocument();

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));

    expect(await within(importPage()).findByText("1 342 nouveaux articles en brouillon")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: `Importer ${(1342).toLocaleString("fr-FR")} articles en brouillon` })).toBeEnabled();
    expect(sentBodies().map((body) => body.confirm)).toEqual([false, true, false]);
  });

  it("after a 409 on the confirmation, shows the server's sentence and previews again instead of the stale preview (9)", async () => {
    const user = userEvent.setup();
    const conflict = "Un article de ce classeur vient d’être ajouté au catalogue : relancez l’import pour reprendre les articles qui manquent.";
    fetchMock
      .mockImplementationOnce(() => success(report()))
      .mockImplementationOnce(() => respond(409, { ok: false, error: { code: "CONFLICT", message: conflict } }))
      .mockImplementationOnce(() => success(report({ new_articles: 1841, already_in_catalogue: 780 })));
    const { props } = renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);
    await confirmImport(user, IMPORT_1842);

    expect(await within(importPage()).findByRole("alert")).toHaveTextContent(conflict);
    expect(within(importPage()).queryByText(/erreur 409/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: IMPORT_1842 })).not.toBeInTheDocument();
    expect(props.onImported).toHaveBeenCalledTimes(1);

    await user.click(within(importPage()).getByRole("button", { name: "Actualiser l’aperçu" }));
    expect(await screen.findByRole("button", { name: `Importer ${(1841).toLocaleString("fr-FR")} articles en brouillon` })).toBeEnabled();
    expect(sentBodies().map((body) => body.confirm)).toEqual([false, true, false]);
  });

  it("starts clean when reopened and ignores a late preview after leaving (6)", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementationOnce(() => success(report()));
    const { rerender, props } = renderImport();

    await user.upload(fileInput(), costingWorkbook());
    await showWorkbookPreview(user);
    expect(await within(importPage()).findByText("1 842 nouveaux articles en brouillon")).toBeInTheDocument();

    rerender(<></>);
    rerender(<CostingWorkbookImport {...props} />);
    expect(within(importPage()).queryByText("1 842 nouveaux articles en brouillon")).not.toBeInTheDocument();
    expect(fileInput().value).toBe("");

    const late = deferred<Response>();
    fetchMock.mockImplementationOnce(() => late.promise);
    await user.upload(fileInput(), costingWorkbook());
    // The display chosen for the first workbook is kept: the next one goes straight to its preview.
    expect(await within(importPage()).findByText("Comparaison avec le catalogue…")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Colonnes à afficher" })).not.toBeInTheDocument();
    rerender(<></>);
    rerender(<CostingWorkbookImport {...props} />);
    await act(async () => {
      late.resolve(new Response(JSON.stringify({ ok: true, data: report() }), { status: 200 }));
    });
    expect(within(importPage()).queryByText("1 842 nouveaux articles en brouillon")).not.toBeInTheDocument();
    expect(within(importPage()).queryByText("Comparaison avec le catalogue…")).not.toBeInTheDocument();
  });

  it("leaves the rows hidden in Excel out of the import, says so, and reinstates them on request (10)", async () => {
    const user = userEvent.setup();
    const rows = [
      ...SHEET_ROWS,
      ["Tub.X4so.25", "Tube", "Inox 304L soudé", "Art"],
      ["Tub.X4so.32", "Tube", "Inox 304L soudé", "Art"],
      ["Tub.X4so.40", "Tube", "Inox 304L soudé", "Art"],
    ];
    // Sheet rows 3 and 5 are hidden: by hand, by a filter or in a collapsed group, Excel marks the row the same way.
    const hidden = () => workbookFile("bible-chiffrage.xlsx", { All_data: rows }, (sheet) => {
      sheet["!rows"] = [{}, {}, { hidden: true }, {}, { hidden: true }];
    });
    fetchMock.mockImplementation(() => success(report()));
    renderImport();

    await user.upload(fileInput(), hidden());
    await showWorkbookPreview(user);
    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(sentBodies()).toEqual([{ rows: [rows[0], rows[1], [], rows[3], []], confirm: false, layout: "costing" }]);
    expect(within(importPage()).getByText("2 lignes écartées de l’import")).toBeInTheDocument();
    expect(within(importPage()).getByText(
      "2 lignes sont masquées ou filtrées dans Excel : elles restent écartées de l’import tant que vous ne les réintégrez pas.",
    )).toBeInTheDocument();
    // The recap before the import says how many of the rows set aside the file hid itself.
    await user.click(screen.getByRole("button", { name: IMPORT_1842 }));
    const recap = within(await screen.findByRole("alertdialog", { name: `${IMPORT_1842} ?` }));
    expect(within(recap.getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent))
      .toContain("2 lignes écartées, dont 2 masquées ou filtrées dans Excel");
    await user.click(recap.getByRole("button", { name: "Revenir à l’aperçu" }));
    await vi.waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    // The file's own exclusions are not the office's work: another file is read without a question (and, its
    // display chosen, without the columns dialog).
    await user.upload(fileInput(), hidden());
    expect(screen.queryByRole("alertdialog", { name: "Changer de classeur ?" })).not.toBeInTheDocument();
    await vi.waitFor(() => expect(sentBodies()).toHaveLength(2));
    expect(sentBodies().at(-1)).toEqual({ rows: [rows[0], rows[1], [], rows[3], []], confirm: false, layout: "costing" });

    await user.click(screen.getByRole("button", { name: "Réintégrer les lignes écartées" }));
    await vi.waitFor(() => expect(sentBodies().at(-1)).toEqual({ rows, confirm: false, layout: "costing" }));
    expect(within(importPage()).queryByText(/masquées ou filtrées dans Excel/)).not.toBeInTheDocument();
    expect(within(importPage()).queryByText(/écartées de l’import/)).not.toBeInTheDocument();
  });

  it("counts a hidden row the office excludes itself as its own, and never a hidden title or header row (10)", async () => {
    const user = userEvent.setup();
    const rows = [
      ["Bible de chiffrage fictive"],
      ["ID", "Caractéristique", "Matériau", "Type_ligne", "Fiabilité (/10)"],
      ["Tub.X4so.20", "Tube", "Inox 304L soudé", "Art", 8],
      ["Tub.X4so.25", "Tube", "Inox 304L soudé", "Art", 0],
      ["Tub.X4so.32", "Tube", "Inox 304L soudé", "Art", 7],
    ];
    // The title row, the header row and sheet row 4 are hidden in Excel.
    const hidden = () => workbookFile("bible-chiffrage.xlsx", { All_data: rows }, (sheet) => {
      sheet["!rows"] = [{ hidden: true }, { hidden: true }, {}, { hidden: true }];
    });
    fetchMock.mockImplementation(() => success(report()));
    renderImport();

    await user.upload(fileInput(), hidden());
    await showWorkbookPreview(user);
    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(sentBodies()).toEqual([{ rows: [rows[0], rows[1], rows[2], [], rows[4]], confirm: false, layout: "costing" }]);
    expect(within(importPage()).getByText("1 ligne écartée de l’import")).toBeInTheDocument();
    const sentence = "1 ligne est masquée ou filtrée dans Excel : elle reste écartée de l’import tant que vous ne la réintégrez pas.";
    expect(within(importPage()).getByText(sentence)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Réintégrer les lignes écartées" }));
    await vi.waitFor(() => expect(sentBodies().at(-1)).toEqual({ rows, confirm: false, layout: "costing" }));

    // The office now leaves that same row out itself, by its reliability at zero.
    await user.type(screen.getByRole("textbox", { name: "Quelles lignes souhaitez-vous écarter de l’import ?" }), "Fiabilité à zéro");
    await user.click(screen.getByRole("button", { name: "Analyser 3 lignes" }));
    const selection = within(await screen.findByRole("dialog", { name: "Lignes dont la fiabilité Excel est à zéro" }));
    await user.click(selection.getByRole("checkbox"));
    await user.click(selection.getByRole("button", { name: "Écarter 1 ligne de l’import" }));
    await vi.waitFor(() => expect(sentBodies().at(-1)).toEqual({ rows: [rows[0], rows[1], rows[2], [], rows[4]], confirm: false, layout: "costing" }));
    expect(within(importPage()).getByText("1 ligne écartée de l’import")).toBeInTheDocument();
    expect(within(importPage()).queryByText(sentence)).not.toBeInTheDocument();

    // Its own exclusion would be lost with the file: the screen asks first.
    await user.upload(fileInput(), hidden());
    expect(await screen.findByRole("alertdialog", { name: "Changer de classeur ?" })).toBeVisible();
  });

  it("stops saying the reader misses a far column once the office has pointed it to another header (11)", async () => {
    const user = userEvent.setup();
    // The costing workbook's sheet without its « Type_ligne » header: never read as a list, nothing sent until pointed.
    const refusal = "L’onglet « All_data » a la forme du classeur de chiffrage, mais sa colonne « Type_ligne » n’a pas été reconnue. "
      + "Indiquez-la dans « Colonnes du classeur ».";
    fetchMock.mockImplementation(() => success(report()));
    renderImport();

    // « Type_ligne » sits in BJ; the same values are in a column « Type » the reader does not know.
    const renamed = [["ID", "Caractéristique", "Matériau", "Type"], SHEET_ROWS[1]];
    await user.upload(fileInput(), workbookFile("bible-chiffrage.xlsx", { All_data: renamed }, (sheet) => {
      sheet[XLSX.utils.encode_cell({ r: 0, c: 61 })] = { t: "s", v: "Type_ligne" };
      sheet[XLSX.utils.encode_cell({ r: 1, c: 61 })] = { t: "s", v: "Art" };
      sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1, c: 61 } });
    }));
    const message = "1 colonne est au-delà de la 60ᵉ colonne (BH) et n’est pas lue : BJ · Type_ligne. "
      + "Pour la lire, déplacez-la avant la colonne BI dans Excel, puis choisissez à nouveau le fichier.";
    const warning = () => within(importPage()).getByText(message).closest("[data-slot='alert']");
    expect(await screen.findByText(refusal)).toBeVisible();
    expect(warning()).not.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText("En-tête du classeur à lire comme Type_ligne"), "D · Type");
    await showWorkbookPreview(user);
    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(sentBodies().at(-1)?.rows[0]).toEqual(["ID", "Caractéristique", "Matériau", "Type_ligne"]);
    // Still a column the import does not read, no longer one it misses: said under the file's name, not as a warning.
    expect(warning()).toBeNull();
  });

  it.each(["Type ligne", "Type"])("waits for « Type_ligne » when the costing workbook's header reads « %s » (11)", async (header) => {
    const user = userEvent.setup();
    fetchMock.mockImplementation(() => success(report()));
    renderImport();
    const rows = [["ID", "Matériau", "Caractéristique", "Unité", "PR. FO", "Type FO", header], ["Tub.1", "Inox 304L", "Tube", "ml", 12.5, "I4L", "Art"]];
    await user.upload(fileInput(), workbookFile("bible-chiffrage.xlsx", { All_data: rows }));

    expect(await within(importPage()).findByText(/a la forme du classeur de chiffrage, mais sa colonne « Type_ligne »/)).toBeVisible();
    expect(fetchMock).not.toHaveBeenCalled();
    // Nothing taken for another column at load on that sheet.
    expect(within(importPage()).queryByText(/Colonnes? reconnues? :/)).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("En-tête du classeur à lire comme Type_ligne"), `G · ${header}`);
    await showWorkbookPreview(user);
    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(sentBodies()).toEqual([{ rows: [[...rows[0].slice(0, 6), "Type_ligne"], rows[1]], confirm: false, layout: "costing" }]);
  });

  it("stops saying the reader misses a far column once the office has pointed it to another header (11, reference)", async () => {
    const user = userEvent.setup();
    const refusal = "Aucune colonne de référence n’a été reconnue dans l’onglet « All_data ». Indiquez-la dans « Colonnes du classeur ».";
    fetchMock
      .mockImplementationOnce(() => respond(422, { ok: false, error: { code: "COSTING_WORKBOOK_FORMAT", message: "Refus du serveur." } }))
      .mockImplementation(() => success(report()));
    renderImport();

    // « ID » sits in BJ; the same values are in a column « N° pièce » the reader does not know.
    const renamed = [["N° pièce", "Caractéristique", "Matériau", "Type_ligne"], SHEET_ROWS[1]];
    await user.upload(fileInput(), workbookFile("bible-chiffrage.xlsx", { All_data: renamed }, (sheet) => {
      sheet[XLSX.utils.encode_cell({ r: 0, c: 61 })] = { t: "s", v: "ID" };
      sheet[XLSX.utils.encode_cell({ r: 1, c: 61 })] = { t: "s", v: "Tub.X4so.20" };
      sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1, c: 61 } });
    }));
    const message = "1 colonne est au-delà de la 60ᵉ colonne (BH) et n’est pas lue : BJ · ID. "
      + "Pour la lire, déplacez-la avant la colonne BI dans Excel, puis choisissez à nouveau le fichier.";
    const warning = () => within(importPage()).getByText(message).closest("[data-slot='alert']");
    expect(await screen.findByText(refusal)).toBeVisible();
    expect(warning()).not.toBeNull();

    await user.selectOptions(screen.getByLabelText("En-tête du classeur à lire comme ID"), "A · N° pièce");
    await showWorkbookPreview(user);
    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });
    expect(sentBodies().at(-1)?.rows[0]).toEqual(["ID", "Caractéristique", "Matériau", "Type_ligne"]);
    // Still a column the import does not read, no longer one it misses: said under the file's name, not as a warning.
    expect(warning()).toBeNull();
  });

  it("says where a column the reader needs is when it sits past the 60th column (11)", async () => {
    const user = userEvent.setup();
    fetchMock.mockImplementationOnce(() => success(report()));
    renderImport();

    await user.upload(fileInput(), workbookFile("bible-chiffrage.xlsx", { All_data: SHEET_ROWS }, (sheet) => {
      sheet[XLSX.utils.encode_cell({ r: 0, c: 61 })] = { t: "s", v: "PR. FO" };
      sheet[XLSX.utils.encode_cell({ r: 1, c: 61 })] = { t: "n", v: 12.5 };
      sheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 1, c: 61 } });
    }));
    await showWorkbookPreview(user);
    await within(importPage()).findByRole("region", { name: "Aperçu de l’import" });

    expect(within(importPage()).getByText(
      "1 colonne est au-delà de la 60ᵉ colonne (BH) et n’est pas lue : BJ · PR. FO. "
        + "Pour la lire, déplacez-la avant la colonne BI dans Excel, puis choisissez à nouveau le fichier.",
    )).toBeInTheDocument();
    expect(sentBodies()).toEqual([{ rows: SHEET_ROWS, confirm: false, layout: "costing" }]);
  });
});
