import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CostingWorkbookFormatError, readCostingWorkbookRows } from "@/lib/catalogue/costing-workbook";
import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";

import { CostingWorkbookImport } from "./CostingWorkbookImport";
import { previewAnswered } from "./costing-workbook/preview-answered.test-utils";

/**
 * Failure modes of importing an ordinary list of articles from the import screen, written before the code. The
 * files, articles and families are invented; the network is the only stub.
 *  1. A list with the usual headers needs a click before its preview, or the screen does not say which headers
 *     it took for which column; the columns taken this way are not sent to the server, or are listed as
 *     corrections of the office (a journal to export, a question before leaving).
 *  2. A workbook of several sheets shows one with no way to read another; a hidden sheet is offered; changing
 *     sheet keeps the preview of the first, or loses corrections without asking.
 *  3. A column taken at load cannot be given back; a column cannot be pointed at a header once every header is
 *     read, or when only optional columns are missing.
 *  4. A sheet with no usual header is refused with the costing workbook's column codes, or names « All_data ».
 *  5. A list's families cannot be matched to the company's; its drafts without material, which cannot be
 *     validated, are shown ready.
 *  6. (review) A column named by its own header and by a usual one (« ID » and « Réf ») is read without a word, or
 *     a price is read beside another price-like header; the office is not told which headers compete.
 *  7. (review) A password-protected workbook is refused without saying why.
 *  8. (review) After a change of file the office cancels, « Onglet lu » reads the cancelled file; « Reprendre les
 *     corrections » on the same list chosen again drops corrections that still hold.
 */

type Cell = string | number | null;
const TYPE_PLUMBING = "a0000000-0000-4000-8000-000000000001";

function listFile(name: string, sheets: Record<string, Cell[][]>, hidden: readonly string[] = []) {
  const book = XLSX.utils.book_new();
  for (const [sheetName, rows] of Object.entries(sheets)) XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(rows), sheetName);
  book.Workbook = { Sheets: Object.keys(sheets).map((sheetName) => ({ Hidden: hidden.includes(sheetName) ? 1 : 0 })) };
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], name);
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

const TARIF: Cell[][] = [
  ["Référence", "Désignation", "Unité", "Prix HT"],
  ["RAC-001", "Raccord laiton 15/21", "u", 4.2],
  ["TUB-020", "Tube cuivre écroui 20x22", "ml", "12,50 €"],
  ["VAN-100", "Vanne à sphère DN100", "U", "1 234,50 €"],
];
const tarif = () => listFile("tarif-fictif.xlsx", { Tarif: TARIF });

const TRADE_HEADERS = ["Code", "Libellé", "Famille", "U", "PU HT"];
const trades = () => listFile("tarifs-par-metier.xlsx", {
  Notes: [["Tarifs fictifs 2026"], ["Prix hors taxes"]],
  Plomberie: [["Tarif plomberie"], [], TRADE_HEADERS, ["PL-01", "Mitigeur lavabo", "Plomberie", "u", "89,90 €"], ["PL-03", "Tube PER 16", "Tubes", "ml", "1 045,00 €"]],
  CVC: [["Tarif CVC"], [], TRADE_HEADERS, ["CV-01", "Bouche d’extraction", "CVC", "u", "24,00 €"]],
  Archive: [["Référence", "Désignation", "Unité", "Prix HT", "Fournisseur", "Réf. fournisseur"], ["OLD-1", "Article retiré", "u", 1, "Ancien", "A-1"]],
}, ["Archive"]);

function respond(status: number, body: unknown) {
  return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
}

type Body = { rows: Cell[][]; confirm: boolean; [key: string]: unknown };
const sent: Body[] = [];
/** The server's part: the rows are read by the same reader; a sheet it refuses is refused, any other previewed. */
let answer = (body: Body) => {
  let articles: number[];
  try {
    articles = readCostingWorkbookRows(body.rows).articles.map(({ row }) => row);
  } catch (failure) {
    if (!(failure instanceof CostingWorkbookFormatError)) throw failure;
    return respond(422, { ok: false, error: { code: "COSTING_WORKBOOK_FORMAT", message: failure.message } });
  }
  const report: CostingWorkbookImportReport = {
    confirmed: body.confirm, articles: articles.length, new_articles: articles.length, already_in_catalogue: 0,
    proposed_articles: articles.map((row) => ({ row, without_supply_type: true })),
    supply_types: [{ id: TYPE_PLUMBING, code: "plomberie", name: "Plomberie sanitaire" }],
    catalogue_differences: [], without_supply_type: articles.length, supplier_references_not_imported: 0,
    issues: [], issue_count: 0, sections: 0,
  };
  return respond(200, { ok: true, data: report });
};
const fetchMock = vi.fn<typeof fetch>((input, init) => {
  if (String(input) !== "/api/catalogue/workbook-import" || init?.method !== "POST") return respond(200, { ok: true, data: { items: [] } });
  const body = JSON.parse(String(init.body)) as Body;
  sent.push(body);
  return answer(body);
});
const defaultAnswer = answer;

function renderImport() {
  return render(<CostingWorkbookImport catalogueHref="/dashboard/products" draftsHref="/dashboard/products?catalogue_status=draft" onImported={vi.fn()} />);
}
const fileInput = () => screen.getByLabelText("Fichier Excel") as HTMLInputElement;
const view = (name: string) => screen.getByRole("button", { name, pressed: false });
async function showWorkbookPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
}
const journal = () => screen.queryByRole("region", { name: "Corrections appliquées à l’aperçu" });

describe("CostingWorkbookImport, an ordinary list of articles", () => {
  beforeEach(() => {
    // The display chosen in one test would skip the columns dialog in the next.
    window.localStorage.clear();
    sent.length = 0;
    answer = defaultAnswer;
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("previews a list with the usual headers without a click, and says which headers it read as which column (1, 5)", async () => {
    const user = userEvent.setup();
    const beforeUnload = vi.fn((event: BeforeUnloadEvent) => event.defaultPrevented);
    renderImport();
    await user.upload(fileInput(), tarif());
    await showWorkbookPreview(user);

    const table = await screen.findByRole("table", { name: "Articles proposés en brouillon" });
    expect(screen.getByText("tarif-fictif.xlsx · 4 lignes lues dans l’onglet « Tarif »")).toBeVisible();
    expect(screen.getByText(
      "Colonnes reconnues : « Référence » → Référence, « Désignation » → Désignation, « Prix HT » → Prix. Modifiez-les dans « Colonnes du classeur ».",
    )).toBeVisible();
    // The server is sent the columns under their own names, with their cells: the price is the cell's.
    expect(sent).toEqual([{
      rows: [["ID", "Caractéristique", "Unité", "PR. FO"], ...TARIF.slice(1)],
      confirm: false, layout: "list",
    }]);
    expect(within(table).getByText("TUB-020")).toBeVisible();
    // No family in the file, and none invented. No material either: each draft says it is needed before validation.
    expect(within(table).getAllByText("sans famille")).toHaveLength(3);
    expect(within(table).getAllByText("matière à compléter")).toHaveLength(3);
    await user.click(screen.getByRole("button", { name: /^À examiner/ }));
    expect(screen.getByRole("button", { name: "Matière à compléter avant validation 3" })).toBeVisible();
    expect(screen.queryByText(/divers/i)).not.toBeInTheDocument();
    // The headers read at load are the file's doing: no journal of corrections, nothing to lose by leaving.
    expect(journal()).not.toBeInTheDocument();
    window.addEventListener("beforeunload", beforeUnload);
    window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
    window.removeEventListener("beforeunload", beforeUnload);
    expect(beforeUnload).toHaveReturnedWith(false);

    // The recap counts every draft to examine (no family, material to complete) and no correction.
    await user.click(screen.getByRole("button", { name: "Importer 3 articles en brouillon" }));
    const recap = await screen.findByRole("alertdialog", { name: "Importer 3 articles en brouillon ?" });
    expect(within(within(recap).getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent))
      .toEqual(["3 à examiner", "3 sans famille", "Doublons possibles : non cherchés"]);
    expect(sent).toHaveLength(1);
    await user.click(within(recap).getByRole("button", { name: "Importer 3 articles en brouillon" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ rows: sent[0].rows, confirm: true, layout: "list", source_name: "tarif-fictif.xlsx" });
  });

  it("reads the sheet it recognises best, offers the other visible sheets, and asks before a change loses corrections (2, 5)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), trades());
    await showWorkbookPreview(user);
    await screen.findByRole("table", { name: "Articles proposés en brouillon" });

    expect(screen.getByText("tarifs-par-metier.xlsx · 5 lignes lues dans l’onglet « Plomberie »")).toBeVisible();
    const sheets = screen.getByLabelText("Onglet lu") as HTMLSelectElement;
    expect(sheets).toHaveValue("Plomberie");
    expect([...sheets.options].map((option) => option.value)).toEqual(["Notes", "Plomberie", "CVC"]);
    expect(sent[0].rows[2]).toEqual(["ID", "Caractéristique", "Type FO", "Unité", "PR. FO"]);
    expect(sent[0].rows[4]).toEqual(["PL-03", "Tube PER 16", "Tubes", "ml", "1 045,00 €"]);

    // The file's families, as written, are matched to the company's by the office.
    await user.click(view("Familles"));
    const families = within(screen.getByRole("table", { name: "Familles proposées" }));
    expect(families.getByRole("columnheader", { name: "Famille lue dans le fichier" })).toBeVisible();
    expect(families.getByLabelText("Tubes")).toHaveDisplayValue("Aucune : à préciser sur chaque brouillon");
    await user.selectOptions(families.getByLabelText("Plomberie"), "Plomberie sanitaire");
    await waitFor(() => expect(sent).toHaveLength(2));
    await previewAnswered();
    expect(sent[1]).toMatchObject({ confirm: false, supply_type_families: [{ family_code: "Plomberie", supply_type_id: TYPE_PLUMBING }] });

    // Another sheet: a new preview of that sheet, and the families chosen for the first are not sent for it.
    await user.selectOptions(screen.getByLabelText("Onglet lu"), "CVC");
    const familyWarning = await screen.findByRole("alertdialog", { name: "Changer d’onglet ?" });
    expect(familyWarning).toHaveTextContent("les familles choisies");
    expect(sent).toHaveLength(2);
    await user.click(within(familyWarning).getByRole("button", { name: "Changer d’onglet" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]).toEqual({ rows: [["Tarif CVC"], [], ["ID", "Caractéristique", "Type FO", "Unité", "PR. FO"], ["CV-01", "Bouche d’extraction", "CVC", "u", "24,00 €"]], confirm: false, layout: "list" });
    expect(await screen.findByText("tarifs-par-metier.xlsx · 4 lignes lues dans l’onglet « CVC »")).toBeVisible();
    expect(screen.getByLabelText("Onglet lu")).toHaveValue("CVC");

    // A correction made on this sheet would be lost with it: the screen asks first.
    const table = await screen.findByRole("table", { name: "Articles proposés en brouillon" });
    await user.click(within(table).getByRole("button", { name: "Corriger la cellule D4" }));
    await user.type(screen.getByLabelText("Nouvelle valeur de la cellule D4"), "ml{Enter}");
    await waitFor(() => expect(sent).toHaveLength(4));
    await previewAnswered();
    expect(journal()).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Onglet lu"), "Plomberie");
    const question = await screen.findByRole("alertdialog", { name: "Changer d’onglet ?" });
    expect(sent).toHaveLength(4);
    expect(question).toHaveTextContent("Corrections et exclusions de lignes de cet onglet seront effacées, comme les familles choisies et les références écartées.");
    expect(within(question).queryByRole("button", { name: "Reprendre les corrections" })).not.toBeInTheDocument();
    await user.click(within(question).getByRole("button", { name: "Changer d’onglet" }));
    await waitFor(() => expect(sent).toHaveLength(5));
    expect(sent[4].rows[3]).toEqual(["PL-01", "Mitigeur lavabo", "Plomberie", "u", "89,90 €"]);
    expect(journal()).not.toBeInTheDocument();
  });

  it("gives back a column read at load, and points any column at any header of the sheet (3)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), tarif());
    await showWorkbookPreview(user);
    await screen.findByRole("table", { name: "Articles proposés en brouillon" });

    await user.click(view("Colonnes du classeur"));
    await user.click(screen.getByRole("button", { name: "Ne plus lire « Prix HT » comme Prix" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    await previewAnswered();
    // The header is the file's again, and its cells are no longer the server's to read.
    expect(sent[1].rows[0]).toEqual(["ID", "Caractéristique", "Unité", "Prix HT"]);
    expect(sent[1].rows[2]).toEqual(["TUB-020", "Tube cuivre écroui 20x22", "ml"]);
    expect(await screen.findByText(
      "Colonnes reconnues : « Référence » → Référence, « Désignation » → Désignation. Modifiez-les dans « Colonnes du classeur ».",
    )).toBeVisible();
    expect(journal()).not.toBeInTheDocument();

    // Only optional columns are missing: each can still be pointed at a header, one read as another column included.
    const price = await screen.findByLabelText("En-tête du classeur à lire comme Prix") as HTMLSelectElement;
    expect([...price.options].map((option) => option.text)).toEqual([
      "Lire une autre colonne…", "D · Prix HT", "A · Référence (lue comme Référence)", "B · Désignation (lue comme Désignation)", "C · Unité (lue comme Unité)",
    ]);
    await user.selectOptions(price, "D · Prix HT");
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2].rows).toEqual(sent[0].rows);
    expect(screen.getByLabelText("En-tête du classeur à lire comme Famille")).toBeVisible();
  });

  it("says in the office's words what a sheet without usual headers misses, and lets its columns be pointed (4)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), listFile("liste.xlsx", { "Tarif 2026": [["Article", "Nom", "Tarif"], ["X-1", "Tube", 3]] }));

    expect(await screen.findByText(
      "Aucune colonne de référence ni de désignation n’a été reconnue dans l’onglet « Tarif 2026 ». Indiquez-les dans « Colonnes du classeur ».",
    )).toBeVisible();
    expect(screen.queryByText(/All_data|lignes envoyées/)).not.toBeInTheDocument();
    // Each missing column says on its own line that the workbook cannot be read without it.
    const absent = within(screen.getByRole("list", { name: "Colonnes absentes du classeur" }));
    expect(absent.getAllByText("obligatoire")).toHaveLength(2);
    expect(absent.getAllByText("Sans cette colonne, le classeur ne peut pas être lu.")).toHaveLength(2);

    await user.selectOptions(screen.getByLabelText("En-tête du classeur à lire comme Référence"), "A · Article");
    expect(await screen.findByText(
      "Aucune colonne de désignation n’a été reconnue dans l’onglet « Tarif 2026 ». Indiquez-la dans « Colonnes du classeur ».",
    )).toBeVisible();
    await user.selectOptions(screen.getByLabelText("En-tête du classeur à lire comme Désignation"), "B · Nom");
    await showWorkbookPreview(user);
    await screen.findByRole("table", { name: "Articles proposés en brouillon" });
    expect(sent.at(-1)?.rows).toEqual([["ID", "Caractéristique", "Tarif"], ["X-1", "Tube"]]);
    // What the office pointed itself is its correction, listed and undoable as any other.
    expect(journal()).toBeInTheDocument();
  });

  it("names the sheet it read in a refusal of its content (4)", async () => {
    const user = userEvent.setup();
    answer = () => respond(400, { ok: false, error: { code: "VALIDATION_ERROR", message: "Payload invalide." } });
    renderImport();
    await user.upload(fileInput(), tarif());
    await showWorkbookPreview(user);
    expect(await screen.findByText("Le serveur a refusé le contenu de l’onglet « Tarif ».")).toBeVisible();
  });

  it("reads neither of two headers that could be the reference, says so, and reads the one the office points (6)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), listFile("liste.xlsx", { Tarif: [["ID", "Réf", "Libellé", "PU HT"], [101, "A", "Tube", 5]] }));

    expect(await screen.findByText(
      "Plusieurs en-têtes peuvent être la colonne « Référence » dans l’onglet « Tarif » : « ID », « Réf ». Indiquez le bon dans « Colonnes du classeur ».",
    )).toBeVisible();
    expect(screen.getByText("Colonnes reconnues : « Libellé » → Désignation, « PU HT » → Prix. Modifiez-les dans « Colonnes du classeur ».")).toBeVisible();
    const missing = within(screen.getByRole("list", { name: "Colonnes absentes du classeur" }));
    expect(missing.getByText("Plusieurs en-têtes peuvent l’être : « ID », « Réf ».")).toBeVisible();

    await user.selectOptions(missing.getByLabelText("En-tête du classeur à lire comme Référence"), "B · Réf");
    await showWorkbookPreview(user);
    const table = await screen.findByRole("table", { name: "Articles proposés en brouillon" });
    // « ID » is set aside: the reference is « Réf », and the server reads that column only.
    expect(sent.at(-1)?.rows).toEqual([["ID (non lue)", "ID", "Caractéristique", "PR. FO"], [null, "A", "Tube", 5]]);
    expect(within(table).getByText("A")).toBeVisible();
    expect(screen.queryByText(/Plusieurs en-têtes/)).not.toBeInTheDocument();
  });

  it("reads no price beside another price-like header, says which compete, and reads the one the office points (6)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), listFile("liste.xlsx", { Tarif: [["Réf", "Désignation", "Prix HT", "Prix net HT"], ["A", "Tube", 100, 70]] }));
    await showWorkbookPreview(user);
    await screen.findByRole("table", { name: "Articles proposés en brouillon" });

    const sentence = "Plusieurs en-têtes peuvent être la colonne « Prix » dans l’onglet « Tarif » : « Prix HT », « Prix net HT ». "
      + "Indiquez le bon dans « Colonnes du classeur ».";
    expect(screen.getByText(sentence)).toBeVisible();
    expect(screen.getByText("Colonnes reconnues : « Réf » → Référence, « Désignation » → Désignation. Modifiez-les dans « Colonnes du classeur ».")).toBeVisible();
    // No price is sent: neither column is read.
    expect(sent[0].rows).toEqual([["ID", "Caractéristique", "Prix HT", "Prix net HT"], ["A", "Tube"]]);

    await user.click(view("Colonnes du classeur"));
    await user.selectOptions(screen.getByLabelText("En-tête du classeur à lire comme Prix"), "D · Prix net HT");
    await waitFor(() => expect(sent).toHaveLength(2));
    // « Prix HT », a usual name of the price, is set aside so that it does not contest the office's choice.
    expect(sent[1].rows).toEqual([["ID", "Caractéristique", "Prix HT (non lue)", "PR. FO"], ["A", "Tube", null, 70]]);
    await waitFor(() => expect(screen.queryByText(sentence)).not.toBeInTheDocument());
  });

  it("says why a password-protected workbook is not read (7)", async () => {
    const user = userEvent.setup();
    const bytes = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]).buffer;
    const file = new File([bytes], "tarif-protege.xlsx");
    Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
    renderImport();
    await user.upload(fileInput(), file);
    expect(await screen.findByText(
      "Ce classeur est protégé par un mot de passe ou enregistré dans l’ancien format Excel (.xls). Enregistrez-le sans mot de passe au format .xlsx, puis choisissez-le de nouveau.",
    )).toBeVisible();
    expect(sent).toEqual([]);
  });

  it("keeps reading the sheets of the file on screen when a change of file is cancelled (8)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), trades());
    await showWorkbookPreview(user);
    const table = await screen.findByRole("table", { name: "Articles proposés en brouillon" });
    // A correction, so that changing file asks first.
    await user.click(within(table).getByRole("button", { name: "Corriger la cellule D4" }));
    await user.type(screen.getByLabelText("Nouvelle valeur de la cellule D4"), "ml{Enter}");
    await waitFor(() => expect(sent).toHaveLength(2));
    await previewAnswered();

    await user.upload(fileInput(), listFile("autre.xlsx", { Feuil1: [["Référence", "Désignation"], ["Z-1", "Autre"]], CVC: [["Référence", "Désignation"], ["Z-2", "Autre CVC"]] }));
    const question = await screen.findByRole("alertdialog", { name: "Changer de classeur ?" });
    await user.click(within(question).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());

    const sheets = screen.getByLabelText("Onglet lu") as HTMLSelectElement;
    expect([...sheets.options].map((option) => option.value)).toEqual(["Notes", "Plomberie", "CVC"]);
    await user.selectOptions(sheets, "CVC");
    await user.click(within(await screen.findByRole("alertdialog", { name: "Changer d’onglet ?" })).getByRole("button", { name: "Changer d’onglet" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    // The CVC sheet of the file on screen, not of the cancelled one.
    expect(sent[2].rows.at(-1)).toEqual(["CV-01", "Bouche d’extraction", "CVC", "u", "24,00 €"]);
    expect(await screen.findByText("tarifs-par-metier.xlsx · 4 lignes lues dans l’onglet « CVC »")).toBeVisible();
  });

  it("takes over every correction of a list chosen again, its headers read at load or pointed by hand (8)", async () => {
    const user = userEvent.setup();
    renderImport();
    await user.upload(fileInput(), tarif());
    await showWorkbookPreview(user);
    const table = await screen.findByRole("table", { name: "Articles proposés en brouillon" });
    await user.click(within(table).getByRole("button", { name: "Corriger la cellule D3" }));
    await user.clear(screen.getByLabelText("Nouvelle valeur de la cellule D3"));
    await user.type(screen.getByLabelText("Nouvelle valeur de la cellule D3"), "13,00{Enter}");
    await waitFor(() => expect(sent).toHaveLength(2));
    await previewAnswered();

    await user.upload(fileInput(), tarif());
    await user.click(within(await screen.findByRole("alertdialog", { name: "Changer de classeur ?" })).getByRole("button", { name: "Reprendre les corrections" }));
    expect(await screen.findByText("1 correction reprise, 0 écartées.")).toBeVisible();
    await waitFor(() => expect(sent).toHaveLength(3));
    await previewAnswered();
    expect(sent[2].rows[2]).toEqual(["TUB-020", "Tube cuivre écroui 20x22", "ml", "13,00"]);

    // A list whose reference and designation the office pointed itself.
    const pointed = () => listFile("liste.xlsx", { Tarif: [["Article", "Nom", "Prix HT"], ["X-1", "Tube", 3], ["X-2", "Coude", 4]] });
    await user.upload(fileInput(), pointed());
    await user.click(within(await screen.findByRole("alertdialog", { name: "Changer de classeur ?" })).getByRole("button", { name: "Abandonner les corrections" }));
    await user.selectOptions(await screen.findByLabelText("En-tête du classeur à lire comme Référence"), "A · Article");
    await user.selectOptions(await screen.findByLabelText("En-tête du classeur à lire comme Désignation"), "B · Nom");
    // A row of headers that gave neither reference nor designation was not taken for one at load: the price too.
    await user.click(await screen.findByRole("button", { name: "Colonnes du classeur", pressed: false }));
    await user.selectOptions(await screen.findByLabelText("En-tête du classeur à lire comme Prix"), "C · Prix HT");
    await user.click(await screen.findByRole("button", { name: "Articles proposés", pressed: false }));
    // The table of the new list, once its preview has replaced the earlier one.
    await user.click(await screen.findByRole("button", { name: "Corriger la cellule C2" }));
    await user.clear(screen.getByLabelText("Nouvelle valeur de la cellule C2"));
    await user.type(screen.getByLabelText("Nouvelle valeur de la cellule C2"), "3,50{Enter}");
    await waitFor(() => expect(sent.at(-1)?.rows[1]).toEqual(["X-1", "Tube", "3,50"]));
    await previewAnswered();

    const before = sent.length;
    await user.upload(fileInput(), pointed());
    await user.click(within(await screen.findByRole("alertdialog", { name: "Changer de classeur ?" })).getByRole("button", { name: "Reprendre les corrections" }));
    expect(await screen.findByText("4 corrections reprises, 0 écartées.")).toBeVisible();
    await waitFor(() => expect(sent.length).toBeGreaterThan(before));
    expect(sent.at(-1)?.rows.slice(0, 2)).toEqual([["ID", "Caractéristique", "PR. FO"], ["X-1", "Tube", "3,50"]]);
  });

  it.each([["Prix HT", "PA HT"], ["Prix HT", "Coût d’achat"], ["PU HT", "PV HT"]])(
    "reads no price from « %s » beside « %s », says which compete and that drafts would cost 0 € (review round 2)",
    async (price, rival) => {
      const user = userEvent.setup();
      renderImport();
      await user.upload(fileInput(), listFile("liste.xlsx", { Tarif: [["Référence", "Désignation", "Unité", price, rival], ["A", "Tube", "u", 100, 70]] }));
      await showWorkbookPreview(user);
      await screen.findByRole("table", { name: "Articles proposés en brouillon" });
      expect(screen.getByText(
        `Plusieurs en-têtes peuvent être la colonne « Prix » dans l’onglet « Tarif » : « ${price} », « ${rival} ». Indiquez le bon dans « Colonnes du classeur ».`,
      )).toBeVisible();
      expect(screen.getByText("Colonne « Prix » introuvable : tous les articles seraient importés sans prix (0 €).")).toBeVisible();
      expect(sent[0].rows[1]).toEqual(["A", "Tube", "u"]);
    },
  );
});
