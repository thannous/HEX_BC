import { costingWorkbookHeaderName } from "@/lib/catalogue/costing-workbook";
import { COSTING_WORKBOOK_MAX_ROWS } from "@/lib/catalogue/costing-workbook-contract";
import {
  COSTING_WORKBOOK_MAX_CELLS, COSTING_WORKBOOK_MAX_TEXT, CostingWorkbookFileError, errorText, type CostingWorkbookRows,
} from "@/lib/catalogue/costing-workbook-file";
import { workbookNumericReferenceText } from "@/lib/spreadsheet-number-format";

/**
 * The other sheets of the costing workbook the import reads beside « All_data » (prices of « Achats » and
 * « Fournisseurs », kits of « Kits » and « Kits_Lignes »), in the browser. Each sheet is sent with the columns its
 * reader reads only, found by their headers in its first ten rows, and with its rows where the spreadsheet numbers
 * them (a row above the header row is sent empty): the server names a row as the office sees it.
 *
 * Cells are sent as SheetJS reads them raw: a date is its Excel serial, which the server turns into a day with UTC
 * arithmetic. `date1904` says when the workbook counts from 1904. An error cell (#N/A) or a formula saved without its
 * value is sent as its text, as on « All_data », so that the reader reports it instead of reading a blank: a price or
 * an hour « #N/A » never becomes 0. A sheet longer than the import's limit is refused, never cut: a kit cut at the
 * limit would be imported incomplete.
 */

type Cell = CostingWorkbookRows[number][number];
/** `codes`: the headers whose numbers are codes, sent as the cell shows them (« 000042 »), never as 42. */
export type WorkbookCompanionSpec = { sheet: string; headers: readonly string[]; codes?: readonly string[] };
export type WorkbookCompanionSheets = {
  /** By the sheet's name in the spec, the rows read; a sheet the file does not have is absent. */
  sheets: Map<string, CostingWorkbookRows>;
  date1904: boolean;
};

const HEADER_ROWS = 10;

function cellOf(value: unknown): Cell {
  if (typeof value === "string") return value.slice(0, COSTING_WORKBOOK_MAX_TEXT);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  return null;
}

/** The sheet by its name, capitals and spaces aside: Excel takes « ACHATS » for « Achats ». */
function findSheet(names: readonly string[], wanted: string): string | null {
  const key = wanted.trim().toLocaleLowerCase("fr-FR");
  return names.find((name) => name.trim().toLocaleLowerCase("fr-FR") === key) ?? null;
}

/** The rows of a sheet with only the wanted columns, in the spec's order; the sheet's own header row is kept. */
export function projectWorkbookColumns(
  rows: readonly (readonly unknown[])[],
  headers: readonly string[],
  codes: { headers: readonly string[]; rows: readonly (readonly unknown[])[] } | null = null,
): CostingWorkbookRows {
  const wanted = headers.map(costingWorkbookHeaderName);
  let headerIndex = -1;
  let best = 0;
  for (let index = 0; index < Math.min(rows.length, HEADER_ROWS); index += 1) {
    const found = new Set(rows[index].map(costingWorkbookHeaderName));
    const count = wanted.filter((name) => found.has(name)).length;
    if (count > best) {
      best = count;
      headerIndex = index;
    }
  }
  if (headerIndex < 0) return [];
  const header = rows[headerIndex].map(costingWorkbookHeaderName);
  const positions = wanted.map((name) => header.indexOf(name)).filter((position) => position >= 0).slice(0, COSTING_WORKBOOK_MAX_CELLS);
  const codeNames = new Set((codes?.headers ?? []).map(costingWorkbookHeaderName));
  return rows.slice(0, COSTING_WORKBOOK_MAX_ROWS).map((cells, index) => {
    if (index < headerIndex) return [];
    const projected = positions.map((position) =>
      cellOf(index > headerIndex && codeNames.has(header[position]) ? codes?.rows[index]?.[position] ?? cells[position] : cells[position]));
    let length = projected.length;
    while (length > 0 && projected[length - 1] === null) length -= 1;
    projected.length = length;
    return projected;
  });
}

export async function readWorkbookCompanionSheets(
  input: ArrayBuffer,
  specs: readonly WorkbookCompanionSpec[],
): Promise<WorkbookCompanionSheets> {
  const xlsx = await import("xlsx");
  const bytes = new Uint8Array(input);
  const names = xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames;
  const found = specs.flatMap((spec) => {
    const name = findSheet(names, spec.sheet);
    return name ? [{ ...spec, name }] : [];
  });
  const sheets = new Map<string, CostingWorkbookRows>();
  if (found.length === 0) return { sheets, date1904: false };
  // Stubs keep the formulas saved without their value, which SheetJS drops otherwise.
  const book = xlsx.read(bytes, { type: "array", sheets: found.map(({ name }) => name), sheetStubs: true });
  // The number formats say which codes are padded with zeros. Read apart: with them, SheetJS gives a date cell as a
  // Date, not its serial.
  const withCodes = found.filter(({ codes }) => codes?.length).map(({ name }) => name);
  const formats = withCodes.length > 0 ? xlsx.read(bytes, { type: "array", sheets: withCodes, cellNF: true }) : null;
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  for (const { sheet, name, headers, codes } of found) {
    const worksheet = book.Sheets[name];
    const reference = typeof worksheet?.["!ref"] === "string" ? worksheet["!ref"] : null;
    if (!worksheet || !reference) continue;
    // From A1 whatever the sheet's extent says, so that a row's index plus one is the row the spreadsheet shows.
    const rows = xlsx.utils.sheet_to_json<unknown[]>(worksheet, {
      header: 1, raw: true, defval: null, blankrows: true, range: { s: { r: 0, c: 0 }, e: xlsx.utils.decode_range(reference).e },
    });
    // The codes as the cells show them, the zeros of a « 000000 » format kept (as « All_data » reads them).
    const codeRows: unknown[][] = [];
    const formatted = codes?.length ? formats?.Sheets[name] : undefined;
    for (const address of Object.keys(formatted ?? {})) {
      const cell = formatted?.[address];
      if (address.startsWith("!") || cell?.t !== "n" || typeof cell.v !== "number" || typeof cell.z !== "string") continue;
      const value = cell.v;
      const code = workbookNumericReferenceText(value, cell.z, (format) => String(xlsx.SSF.format(format, value, { date1904 })),
        typeof cell.w === "string" ? cell.w : undefined);
      if (code === String(value)) continue;
      const { r, c } = xlsx.utils.decode_cell(address);
      (codeRows[r] ??= [])[c] = code;
    }
    for (const address of Object.keys(worksheet)) {
      if (address.startsWith("!")) continue;
      const text = errorText(worksheet[address]);
      if (text === null) continue;
      const { r, c } = xlsx.utils.decode_cell(address);
      if (!rows[r]) continue;
      while (rows[r].length < c) rows[r].push(null);
      rows[r][c] = text;
    }
    let lastRow = rows.length - 1;
    while (lastRow >= 0 && rows[lastRow].every((value) => value === null || value === "")) lastRow -= 1;
    if (lastRow + 1 > COSTING_WORKBOOK_MAX_ROWS) {
      throw new CostingWorkbookFileError(
        `L’onglet « ${name} » compte ${(lastRow + 1).toLocaleString("fr-FR")} lignes : l’import en accepte ${COSTING_WORKBOOK_MAX_ROWS.toLocaleString("fr-FR")} au plus.`,
      );
    }
    sheets.set(sheet, projectWorkbookColumns(rows, headers, codes?.length ? { headers: codes, rows: codeRows } : null));
  }
  return { sheets, date1904 };
}
