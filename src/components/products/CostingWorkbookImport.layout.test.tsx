import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as XLSX from "xlsx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AssistantDockContext } from "@/components/assistant/dock-context";
import type { CostingWorkbookImportReport } from "@/lib/catalogue/costing-workbook-contract";

vi.mock("@/lib/auth/user-context", () => ({
  useOptionalUserContext: () => ({ profile: { id: "20000000-0000-4000-8000-000000000001", tenant_role: "admin" } }),
}));

import { CostingWorkbookImport } from "./CostingWorkbookImport";
import { previewAnswered } from "./costing-workbook/preview-answered.test-utils";

/**
 * Lot 4b: the import screen holds together on a laptop. Written before the code; rows are invented, the network is
 * the only stub.
 *  1. Excluded rows vanish: the office cannot see which rows the import leaves out, nor take one back without
 *     taking all of them; leaving one row out takes an AI request.
 *  2. After one row is taken back or left out by hand, the counts say otherwise than the rows sent: « N lignes
 *     écartées », « dont N masquées ou filtrées dans Excel ».
 *  3. With the dashboard assistant on, nothing on the page leads to the analysis of the rows.
 *  4. An in-app link drops the office's corrections and exclusions without a word; or it asks when there is only
 *     what the file itself did (rows hidden in Excel).
 *  5. The recent imports sit under the whole preview before any file is chosen.
 *  6. The title still names the costing workbook only.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const ROWS = [
  ["ID", "Caractéristique", "Matériau", "Unité", "PR. FO", "Type_ligne"],
  ["TUBE-20", "Tube", "Inox 304L soudé", "ml", 12.5, "Art"],
  ["TUBE-25", "Tube", "Inox 304L soudé", "ml", 14, "Art"],
  ["COUDE-25", "Coude", "Inox 304L soudé", "u", 9, "Art"],
  ["COUDE-32", "Coude", "Inox 304L soudé", "u", 11, "Art"],
];
const TITLE = "Importer des articles depuis Excel";
const LEAVE = "Quitter l’import ?";

function report(rows: readonly number[]): CostingWorkbookImportReport {
  return {
    confirmed: false, review_tenant_id: TENANT, articles: rows.length, new_articles: rows.length,
    proposed_articles: rows.map((row) => ({ row, without_supply_type: false })),
    supply_types: [{ id: "a0000000-0000-4000-8000-000000000001", code: "tube", name: "Tube" }],
    catalogue_differences: [], already_in_catalogue: 0, without_supply_type: 0, supplier_references_not_imported: 0,
    issues: [], issue_count: 0, sections: 0,
  };
}

/** Sheet rows 3 and 5 are hidden in Excel (by hand, by a filter or in a collapsed group). */
function workbook(hidden: readonly number[] = [3, 5]) {
  const book = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet(ROWS);
  sheet["!rows"] = ROWS.map((_, index) => (hidden.includes(index + 1) ? { hidden: true } : {}));
  XLSX.utils.book_append_sheet(book, sheet, "All_data");
  const bytes = XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  const file = new File([bytes], "bible-fictive.xlsx");
  Object.defineProperty(file, "arrayBuffer", { value: () => Promise.resolve(bytes) });
  return file;
}

const respond = (status: number, body: unknown) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));

const IMPORT = "/api/catalogue/workbook-import";
const sent: Array<{ rows: unknown[][]; confirm: boolean }> = [];

/** The rows the server would preview: every row the screen sends with a reference. */
function previewOf(rows: unknown[][]) {
  return report(rows.flatMap((cells, index) => (index > 0 && Array.isArray(cells) && cells[0] ? [index + 1] : [])));
}

const importPage = () => screen.getByRole("region", { name: TITLE });
const fileInput = () => screen.getByLabelText("Fichier Excel") as HTMLInputElement;
const lastSent = () => sent.at(-1)?.rows;

function renderImport(dock?: Partial<React.ContextType<typeof AssistantDockContext>>) {
  const props = { catalogueHref: "/dashboard/products", draftsHref: "/dashboard/products?catalogue_status=draft", onImported: vi.fn() };
  const page = (
    <>
      {/* A plain link stands for any link of the shell: the guard reads the click itself, before Next's Link. */}
      {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
      <nav><a href="/dashboard/suppliers">Fournisseurs</a></nav>
      <CostingWorkbookImport {...props} recentImports={(placement) => <section aria-label="Imports récents">{`Liste des imports (${placement})`}</section>} />
    </>
  );
  return render(dock ? <AssistantDockContext.Provider value={{
    register: () => () => undefined, workbookControls: null, workbookActive: false,
    setShellTarget: () => undefined, setStatusTarget: () => undefined, setWorkspacePlace: () => undefined, setWorkspaceEntry: () => undefined, setWorkbookStatus: () => undefined, openWorkbook: () => undefined, ...dock,
  }}>{page}</AssistantDockContext.Provider> : page);
}

async function preview(user: ReturnType<typeof userEvent.setup>, file = workbook()) {
  await user.upload(fileInput(), file);
  await user.click(await screen.findByRole("button", { name: "Afficher l’aperçu" }));
  return within(await within(importPage()).findByRole("region", { name: "Aperçu de l’import" }));
}

async function recapLines(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(screen.getByRole("button", { name: label }));
  const recap = within(await screen.findByRole("alertdialog", { name: `${label} ?` }));
  const lines = within(recap.getByRole("list", { name: "Avant l’import" })).getAllByRole("listitem").map((item) => item.textContent);
  await user.click(recap.getByRole("button", { name: "Revenir à l’aperçu" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  return lines;
}

/** Whether the browser would ask before a reload, a close or another site. */
function unloadAsks() {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
}

/** Whether the link's own click went through, as the browser (or Next's Link) would follow it. */
function followLink() {
  const link = screen.getByRole("link", { name: "Fournisseurs" });
  const followed: boolean[] = [];
  link.addEventListener("click", (event) => {
    followed.push(!event.defaultPrevented);
    // jsdom does not navigate: the record is enough.
    event.preventDefault();
  });
  return { link, followed };
}

describe("CostingWorkbookImport, the screen on a laptop (lot 4b)", () => {
  beforeEach(() => {
    sent.length = 0;
    window.localStorage.clear();
    vi.stubGlobal("fetch", vi.fn<typeof fetch>((input, init) => {
      const url = String(input);
      if (url === `${IMPORT}/suggestions`) {
        return respond(200, { ok: true, data: {
          defaultProvider: "chatgpt_plan",
          providers: {
            chatgpt_plan: { available: false, message: "Forfait indisponible.", models: [], preferences: null },
            personal_api_key: { available: false, message: "Clé indisponible.", models: [], preferences: null },
            decisions: { available: false, message: "Decisions indisponible." },
          },
        } });
      }
      if (url !== IMPORT) throw new Error(`Unexpected request to ${url}.`);
      const body = JSON.parse(String(init?.body)) as { rows: unknown[][]; confirm: boolean };
      sent.push(body);
      return respond(200, { ok: true, data: previewOf(body.rows) });
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names what the page now imports (7)", () => {
    renderImport();
    expect(screen.getByRole("heading", { name: TITLE })).toBeVisible();
  });

  it("shows the recent imports under the file picker, short until a file is read, whole after (5)", async () => {
    const user = userEvent.setup();
    renderImport();
    const before = (first: HTMLElement, second: HTMLElement) =>
      Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByRole("button", { name: "Choisir un fichier Excel" }), screen.getByRole("region", { name: "Imports récents" }))).toBe(true);
    expect(screen.getByRole("region", { name: "Imports récents" })).toHaveTextContent("Liste des imports (first)");
    const table = await preview(user);
    expect(before(table.getByRole("table", { name: "Articles proposés en brouillon" }), screen.getByRole("region", { name: "Imports récents" }))).toBe(true);
    // Whole and outside the import's region once a file is read.
    expect(screen.getByRole("region", { name: "Imports récents" })).toHaveTextContent("Liste des imports (last)");
    expect(within(importPage()).queryByRole("region", { name: "Imports récents" })).not.toBeInTheDocument();
  });

  it("lists each excluded row, takes one back at a time, leaves one out by hand, and keeps every count true (1, 2)", async () => {
    const user = userEvent.setup();
    renderImport();
    const table = await preview(user);
    expect(lastSent()).toEqual([ROWS[0], ROWS[1], [], ROWS[3], []]);
    const page = within(importPage());
    expect(page.getByText("2 lignes écartées de l’import, dont 2 masquées ou filtrées dans Excel")).toBeInTheDocument();

    await user.click(page.getByRole("button", { name: "Voir les lignes écartées" }));
    const excluded = () => within(page.getByRole("table", { name: "Lignes écartées de l’import" }));
    expect(excluded().getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual([
      "3TUBE-25TubeMasquée dans ExcelRéintégrer",
      "5COUDE-32CoudeMasquée dans ExcelRéintégrer",
    ]);

    // One row back: the others stay left out, and the counts follow the rows sent.
    await user.click(excluded().getByRole("button", { name: "Réintégrer la ligne 3" }));
    await waitFor(() => expect(lastSent()).toEqual([ROWS[0], ROWS[1], ROWS[2], ROWS[3], []]));
    await previewAnswered();
    expect(page.getByText("1 ligne écartée de l’import, dont 1 masquée ou filtrée dans Excel")).toBeInTheDocument();
    expect(await recapLines(user, "Importer 3 articles en brouillon")).toContain("1 ligne écartée, dont 1 masquée ou filtrée dans Excel");

    // One row left out by hand, from its own line of the table.
    const coude = table.getByRole("row", { name: /COUDE-25/ });
    await user.click(within(coude).getByRole("button", { name: "Écarter cette ligne" }));
    await waitFor(() => expect(lastSent()).toEqual([ROWS[0], ROWS[1], ROWS[2], [], []]));
    await previewAnswered();
    expect(page.getByText("2 lignes écartées de l’import, dont 1 masquée ou filtrée dans Excel")).toBeInTheDocument();
    expect(excluded().getAllByRole("row").slice(1).map((row) => row.textContent)).toEqual([
      "4COUDE-25CoudeRéintégrer",
      "5COUDE-32CoudeMasquée dans ExcelRéintégrer",
    ]);
    expect(await recapLines(user, "Importer 2 articles en brouillon")).toContain("2 lignes écartées, dont 1 masquée ou filtrée dans Excel");

    // The hidden row taken back: only the office's own is left, with no word of Excel.
    await user.click(excluded().getByRole("button", { name: "Réintégrer la ligne 5" }));
    await waitFor(() => expect(lastSent()).toEqual([ROWS[0], ROWS[1], ROWS[2], [], ROWS[4]]));
    await previewAnswered();
    expect(page.queryByText(/masquées? ou filtrées? dans Excel/)).not.toBeInTheDocument();
    expect(await recapLines(user, "Importer 3 articles en brouillon")).toContain("1 ligne écartée");

    // All of them back at once, as before.
    await user.click(page.getByRole("button", { name: "Tout réintégrer" }));
    await waitFor(() => expect(lastSent()).toEqual(ROWS));
    expect(page.queryByText(/écartées? de l’import/)).not.toBeInTheDocument();
  });

  it("asks before an in-app link drops the office's own work, never for what the file did itself (4)", async () => {
    const user = userEvent.setup();
    renderImport();
    const table = await preview(user);
    const { link, followed } = followLink();

    // Only rows hidden in Excel: nothing of the office's is lost.
    await user.click(link);
    expect(followed).toEqual([true]);
    expect(screen.queryByRole("alertdialog", { name: LEAVE })).not.toBeInTheDocument();

    await user.click(within(table.getByRole("row", { name: /COUDE-25/ })).getByRole("button", { name: "Écarter cette ligne" }));
    await waitFor(() => expect(lastSent()).toEqual([ROWS[0], ROWS[1], [], [], []]));
    await user.click(link);
    expect(followed).toEqual([true, false]);
    const question = within(await screen.findByRole("alertdialog", { name: LEAVE }));
    expect(question.getByText("Les corrections, lignes écartées et familles choisies seront perdues. Exportez les corrections pour les garder."))
      .toBeVisible();
    await user.click(question.getByRole("button", { name: "Rester" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(followed).toEqual([true, false]);
    expect(within(importPage()).getByText("3 lignes écartées de l’import, dont 2 masquées ou filtrées dans Excel")).toBeInTheDocument();

    await user.click(link);
    await user.click(within(await screen.findByRole("alertdialog", { name: LEAVE })).getByRole("button", { name: "Quitter" }));
    expect(followed).toEqual([true, false, false, true]);
    // Left by « Quitter »: should Next fall back to a full navigation, the browser does not ask a second time.
    expect(unloadAsks()).toBe(false);
  });

  it("counts a row hidden in Excel and taken back as the office's work, before a link and before a reload (review)", async () => {
    const user = userEvent.setup();
    renderImport();
    await preview(user);
    const { link, followed } = followLink();
    // Only what the file did: nothing asks.
    expect(unloadAsks()).toBe(false);

    await user.click(within(importPage()).getByRole("button", { name: "Voir les lignes écartées" }));
    await user.click(within(importPage()).getByRole("button", { name: "Réintégrer la ligne 3" }));
    await waitFor(() => expect(lastSent()).toEqual([ROWS[0], ROWS[1], ROWS[2], ROWS[3], []]));
    // Lost on leaving, the row would be left out again on return.
    expect(unloadAsks()).toBe(true);
    await user.click(link);
    expect(followed).toEqual([false]);
    expect(await screen.findByRole("alertdialog", { name: LEAVE })).toBeVisible();
  });

  it("keeps the session without asking when the dashboard assistant holds the page, and leads to its analysis (3, 4)", async () => {
    const user = userEvent.setup();
    const openWorkbook = vi.fn();
    renderImport({ openWorkbook });
    const table = await preview(user);
    await user.click(within(table.getByRole("row", { name: /COUDE-25/ })).getByRole("button", { name: "Écarter cette ligne" }));
    await waitFor(() => expect(lastSent()).toEqual([ROWS[0], ROWS[1], [], [], []]));
    await previewAnswered();

    await user.click(within(importPage()).getByRole("button", { name: "Plus · Autres actions sur le classeur" }));
    await user.click(await screen.findByRole("menuitem", { name: "Écarter des lignes avec l’IA" }));
    expect(openWorkbook).toHaveBeenCalledTimes(1);

    // The shell keeps the page mounted while the office is elsewhere: leaving loses nothing.
    const { link, followed } = followLink();
    await user.click(link);
    expect(followed).toEqual([true]);
    expect(screen.queryByRole("alertdialog", { name: LEAVE })).not.toBeInTheDocument();
  });
});
