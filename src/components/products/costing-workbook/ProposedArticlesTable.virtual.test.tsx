import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { inspectCostingWorkbookColumns, readCostingWorkbookRows } from "@/lib/catalogue/costing-workbook";
import type { CostingWorkbookRows } from "@/lib/catalogue/costing-workbook-file";

import { ProposedArticlesTable, type ProposedArticle } from "./ProposedArticlesTable";
import { WorkbookEditorProvider } from "./shared";
import { useWorkbookPreviewColumns } from "./WorkbookPreviewColumns";

/**
 * The proposed articles with « Tout afficher » on a large sheet (lot 5), through the real virtualizer. jsdom has no
 * layout: the region and the rows are given a height, and a scroll is a scrollTop written then a scroll event.
 * Failure modes, written before the fix of review round 1:
 *  1. A screen reader is not told how many rows the table holds, nor where each mounted row sits.
 *  2. A cell being corrected (its draft not yet sent) unmounts when the office scrolls away, or opens another
 *     cell far away: the draft is lost without a word.
 *  3. The preview removes a row above an open editor: the rows shift, the pin follows an index and keeps the
 *     neighbour mounted instead; the editor unmounts and the focus falls to the page.
 *  4. Enter in a cell whose next row is not mounted leaves the focus nowhere.
 *  5. The header scrolls away with the rows.
 */

const HEADERS = ["ID", "Caractéristique", "Unité", "PR. FO", "Type_ligne"];
const ROW = 37;
const REGION = 600;
const COUNT = 2000;

function sheet(count: number): CostingWorkbookRows {
  return [HEADERS, ...Array.from({ length: count }, (_, index) => [`FIC-${index + 2}`, `Article fictif ${index + 2}`, "u", 10, "Art"])] as CostingWorkbookRows;
}

const ROWS = sheet(COUNT);
const ARTICLES: ProposedArticle[] = readCostingWorkbookRows(ROWS).articles.map((article) => ({ row: article.row, article, findings: [] }));
const INSPECTION = inspectCostingWorkbookColumns(ROWS);
const COLUMN_OF = new Map(INSPECTION.found.map(({ column, index }) => [column, index]));
const PREFERENCES = { visibility: new Map<string, boolean>(), order: [] as string[] };

const setEditorDirty = vi.fn();
const applyEdits = vi.fn();

function Table({ shown }: Readonly<{ shown: readonly ProposedArticle[] }>) {
  const columns = useWorkbookPreviewColumns(ROWS, INSPECTION, PREFERENCES, () => {});
  return (
    <WorkbookEditorProvider value={{ rows: ROWS, busy: false, waiting: false, revision: 0, isCurrentRevision: () => true, setEditorDirty, applyEdits }}>
      <ProposedArticlesTable
        shown={shown} total={shown.length} start={0} rows={ROWS} columns={columns} column={(name) => COLUMN_OF.get(name)}
        typeOfArticle={() => undefined} proposedAll={shown} categoryOptions={{ material: [], unit: [], supplyType: [] }}
        categoryFilters={{}} onCategory={() => {}} onColumnsChange={() => {}} editorDirty={false} locked={false}
        excluded={new Set()} onExcludedChange={() => {}} selectable={false} onExcludeRow={() => {}}
      />
    </WorkbookEditorProvider>
  );
}

function region() {
  return screen.getByRole("region", { name: "Articles proposés" });
}

function scrollTo(top: number) {
  act(() => {
    region().scrollTop = top;
    region().dispatchEvent(new Event("scroll"));
  });
}

const mounted = () => screen.getAllByRole("row").filter((row) => row.hasAttribute("data-row"));
const designation = (row: number) => `B${row}`;

async function openEditor(row: number, text: string) {
  fireEvent.click(screen.getByRole("button", { name: `Corriger la cellule ${designation(row)}` }));
  const input = await screen.findByLabelText(`Nouvelle valeur de la cellule ${designation(row)}`);
  fireEvent.change(input, { target: { value: text } });
  return input as HTMLInputElement;
}

beforeEach(() => {
  setEditorDirty.mockClear();
  applyEdits.mockClear();
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(REGION);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderTable(shown: readonly ProposedArticle[] = ARTICLES) {
  const view = render(<Table shown={shown} />);
  // jsdom has no scrollTo: the virtualizer's own scroll lands on scrollTop, then a scroll event, as a browser.
  Object.defineProperty(region(), "scrollTo", {
    configurable: true,
    value: ({ top }: ScrollToOptions) => {
      if (typeof top !== "number") return;
      region().scrollTop = top;
      region().dispatchEvent(new Event("scroll"));
    },
  });
  return view;
}

describe("ProposedArticlesTable above 100 rows", () => {
  it("tells the size of the table and the place of each mounted row, under a sticky header (1, 5)", () => {
    renderTable();
    const table = screen.getByRole("table", { name: "Articles proposés en brouillon" });
    expect(table).toHaveAttribute("aria-rowcount", String(COUNT + 1));
    expect(within(table).getAllByRole("row")[0]).toHaveAttribute("aria-rowindex", "1");
    expect(mounted().length).toBeLessThan(60);
    expect(mounted()[0]).toHaveAttribute("aria-rowindex", "2");

    scrollTo(ROW * 1000);
    const positions = mounted().map((row) => Number(row.getAttribute("aria-rowindex")));
    expect(positions[0]).toBeGreaterThan(900);
    expect(positions).toEqual([...positions].sort((left, right) => left - right));
    // The header cells stay on top of the scrolled rows, with their bottom line.
    expect(table.className).toContain("[&_thead_th]:sticky");
    expect(table.className).toContain("[&_thead_th]:top-0");
    expect(within(table).getAllByRole("columnheader").every((header) => header.getAttribute("scope") === "col")).toBe(true);
    expect(region()).toHaveAttribute("tabindex", "0");
  });

  it("keeps every cell being corrected mounted with its draft while the office works far from it (2)", async () => {
    renderTable();
    const first = await openEditor(11, "Brouillon de la ligne 11");

    scrollTo(ROW * 290);
    const second = await openEditor(301, "Brouillon de la ligne 301");
    expect(first.isConnected).toBe(true);

    scrollTo(ROW * 1500);
    expect(first.isConnected).toBe(true);
    expect(second.isConnected).toBe(true);
    expect(first).toHaveValue("Brouillon de la ligne 11");
    expect(second).toHaveValue("Brouillon de la ligne 301");
    // Both are still dirty for the screen: nothing was dropped silently.
    expect(setEditorDirty.mock.calls.filter(([, dirty]) => dirty === false)).toEqual([]);
    expect(applyEdits).not.toHaveBeenCalled();
  });

  it("keeps the open editor, not its neighbour, when the preview removes a row above it (3)", async () => {
    const { rerender } = renderTable();
    scrollTo(ROW * 1995);
    const input = await openEditor(2000, "Brouillon de la ligne 2000");
    act(() => input.focus());
    scrollTo(0);
    expect(input.isConnected).toBe(true);

    // The answer of a correction made on row 11 drops it from the articles to create: every row after it moves up.
    rerender(<Table shown={ARTICLES.filter(({ row }) => row !== 11)} />);
    expect(input.isConnected).toBe(true);
    expect(input).toHaveValue("Brouillon de la ligne 2000");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByLabelText(`Nouvelle valeur de la cellule ${designation(2001)}`)).not.toBeInTheDocument();
  });

  it("scrolls the next row in and focuses its cell when Enter is pressed on a row far from the window (4)", async () => {
    renderTable();
    const input = await openEditor(2, "Corrigée");
    scrollTo(ROW * 1500);
    expect(input.isConnected).toBe(true);
    expect(screen.queryByRole("button", { name: `Corriger la cellule ${designation(3)}` })).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(applyEdits).toHaveBeenCalledWith([{ row: 2, column: 1, value: "Corrigée" }]);
    await waitFor(() => expect(screen.getByRole("button", { name: `Corriger la cellule ${designation(3)}` })).toHaveFocus());
  });
});
