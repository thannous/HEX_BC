/**
 * An imported item template file read in the browser: an .xlsx or .csv into a sheet of text cells, a .json into the
 * value it holds. Nothing is sent to the server. The file is untrusted: its size, its sheets, the rows and the columns
 * read are bounded before any cell is converted, whatever range it declares, so that a crafted file cannot exhaust a
 * tablet's tab.
 */
import { resolveSheetMatrixOrigin } from "@/lib/imports/sheet-matrix-origin";
import { selectDpgfSheetIndex } from "@/lib/imports/sheet-selection";

import { ITEM_TEMPLATE_LIMITS } from "./item-template-ids";
import { frenchText, say, type Translate } from "./item-template-messages";

export const ITEM_TEMPLATE_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Rows read in a sheet: a template's lines, a heading per family, and a window above the headings. */
export const ITEM_TEMPLATE_SHEET_ROWS = ITEM_TEMPLATE_LIMITS.lines + ITEM_TEMPLATE_LIMITS.families + 150;
export const ITEM_TEMPLATE_SHEET_COLUMNS = 60;
/**
 * Rows SheetJS parses in a sheet (`sheetRows`), counted from the sheet's first row whatever the table's offset: the
 * bound and one more, so that a cell just past the bound is seen.
 */
const PARSED_ROWS = ITEM_TEMPLATE_SHEET_ROWS + 1;
/** Sheets of a workbook offered: the first ones, the others named as left out. */
export const ITEM_TEMPLATE_SHEETS = 20;
/**
 * The sheet the Excel export writes its lines in: a workbook that holds one, not empty, is read from it first (the file
 * to fill adds « Exemple » and « Mode d’emploi » after it), whatever the other sheets' headings.
 */
export const ITEM_TEMPLATE_SHEET_NAME = "Gabarit";
/** The sheets the file to fill writes after « Gabarit »: never read by default, whatever they hold. */
export const ITEM_TEMPLATE_EXAMPLE_SHEET_NAME = "Exemple";
export const ITEM_TEMPLATE_GUIDE_SHEET_NAME = "Mode d’emploi";
const sheetKey = (name: string) => name.trim().toLocaleLowerCase("fr").replace(/[’‘`]/g, "'");
const RESERVED_SHEETS = new Set([ITEM_TEMPLATE_EXAMPLE_SHEET_NAME, ITEM_TEMPLATE_GUIDE_SHEET_NAME].map(sheetKey));
/** Whether a sheet is the file to fill's « Gabarit » sheet, whatever its case. */
export const isItemTemplateSheet = (name: string) => sheetKey(name) === sheetKey(ITEM_TEMPLATE_SHEET_NAME);
/** Rows of each sheet read to choose the one a template most likely holds. */
const SELECTION_ROWS = 30;

/** What the file picker offers: the iPad's picker needs the types as well as the extensions. */
export const ITEM_TEMPLATE_FILE_ACCEPT = [
  ".xlsx", ".csv", ".json",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "text/csv", "text/comma-separated-values",
  "application/json",
].join(",");

/**
 * A sheet as text cells, the spreadsheet row of its first matrix row (a used range may start below row 1), and whether
 * rows or columns beyond the bounds may have been left unread: then the read may be incomplete, and « Remplacer » would
 * retire lines the file holds but the reading never saw.
 */
export type ItemTemplateSheet = {
  name: string; matrix: string[][]; firstRow: number; truncatedRows: boolean; truncatedColumns: boolean;
  /** Excel can format a number as a string that is ambiguous outside its cell. Coordinates are relative to the matrix. */
  readNumber?: (row: number, column: number) => number | null;
};

/** Whether a sheet's read may have left out rows or columns (see ItemTemplateSheet). */
export const itemTemplateSheetIncomplete = (sheet: Pick<ItemTemplateSheet, "truncatedRows" | "truncatedColumns">) =>
  sheet.truncatedRows || sheet.truncatedColumns;
export type ItemTemplateFileContent =
  | {
    kind: "sheets";
    /** The sheets offered, by name; only the one read is converted to cells. */
    names: string[];
    /** Sheets of the workbook beyond those offered. */
    omitted: number;
    selected: number;
    sheet: ItemTemplateSheet;
    read: (index: number) => ItemTemplateSheet;
  }
  | { kind: "definition"; value: unknown };

const CANDIDATE_SEPARATORS = [";", ",", "\t"] as const;

/**
 * The separator of a CSV: among « ; », « , » and tab, the one found outside quotes in the most of its first 30 non-empty
 * records, then the most often; « ; » when none is. A record ends at a line break outside quotes: a quoted designation
 * on several lines, commas in it, stays one record and its commas never count.
 */
export function itemTemplateCsvSeparator(text: string) {
  const score = new Map(CANDIDATE_SEPARATORS.map((separator) => [separator, { lines: 0, total: 0 }]));
  let counts = new Map<string, number>();
  let quoted = false;
  let filled = false;
  let records = 0;
  const endRecord = () => {
    if (filled) {
      records += 1;
      for (const [separator, count] of counts) {
        const entry = score.get(separator as (typeof CANDIDATE_SEPARATORS)[number])!;
        entry.lines += 1;
        entry.total += count;
      }
    }
    counts = new Map();
    filled = false;
  };
  for (const character of text) {
    if (records >= 30) break;
    if (character === "\"") {
      quoted = !quoted;
      filled = true;
    } else if (!quoted && (character === "\n" || character === "\r")) {
      endRecord();
    } else {
      if (!quoted && score.has(character as never)) counts.set(character, (counts.get(character) ?? 0) + 1);
      if (!/\s/.test(character)) filled = true;
    }
  }
  endRecord();
  const [best] = [...score].sort(([, a], [, b]) => b.lines - a.lines || b.total - a.total);
  return best && best[1].lines > 0 ? best[0] : ";";
}

/**
 * The rows of a CSV as text cells, quotes and doubled quotes read, every cell kept as written (« 1/2 » is not a date,
 * « 0012 » keeps its zeros, « <tr> » is text): at most `maxRows` rows of `maxColumns` cells.
 */
export function parseItemTemplateCsv(text: string, separator: string, maxRows = ITEM_TEMPLATE_SHEET_ROWS,
  maxColumns = ITEM_TEMPLATE_SHEET_COLUMNS) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let quotedFrom = 0;
  let truncatedColumns = false;
  const endCell = () => {
    if (row.length < maxColumns) row.push(cell);
    else if (cell) truncatedColumns = true;
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (quoted) {
      if (character === "\"" && text[index + 1] === "\"") {
        cell += "\"";
        index += 1;
      } else if (character === "\"") {
        quoted = false;
      } else {
        cell += character;
      }
      continue;
    }
    if (character === "\"" && cell === "") {
      quoted = true;
      quotedFrom = rows.length + 1;
    } else if (character === separator) endCell();
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
      if (rows.length >= maxRows) {
        // Anything written after the bound may be a line: the read is then said incomplete.
        return { rows, truncatedRows: /[^\s;,\t"]/.test(text.slice(index + 1)), truncatedColumns };
      }
    } else cell += character;
  }
  // A quote left open runs to the end of the file: every record after it was swallowed into one cell.
  if (quoted) return { rows, truncatedRows: false, truncatedColumns, unclosedQuoteRow: quotedFrom };
  if (cell || row.length) endRow();
  return { rows, truncatedRows: false, truncatedColumns };
}

/** A CSV's text: UTF-8 (its BOM dropped), else Windows-1252, as a French Excel writes it. */
function decodedText(bytes: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^﻿/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function extension(name: string) {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
}

type Xlsx = typeof import("xlsx");

/**
 * The cells of a sheet within the bounds, whatever range it declares. Parsing stops at the row bound (`sheetRows`), so
 * the cells read cannot tell whether a line lies beyond it: the rows are judged by the extent the sheet declares
 * (`!fullref`, its `<dimension>`, kept by SheetJS before the cut) and said possibly cut whenever it goes past the bound,
 * even when that dimension is stale. Data safety first: a false note costs a click on « Ajouter », a missed one could
 * retire lines. The columns are judged by the cells read, which parsing does not cut.
 */
function sheetMatrix(xlsx: Xlsx, sheet: import("xlsx").WorkSheet, rows: number) {
  const range = xlsx.utils.decode_range(String(sheet["!ref"] ?? "A1"));
  const declared = xlsx.utils.decode_range(String(sheet["!fullref"] ?? sheet["!ref"] ?? "A1"));
  let lastRow = -1;
  let lastColumn = -1;
  const data = (sheet["!data"] ?? []) as Array<Array<import("xlsx").CellObject | undefined> | undefined>;
  data.forEach((cells, row) => cells?.forEach((cell, column) => {
    if (!cell || cell.v === undefined || cell.v === null || cell.v === "") return;
    lastRow = Math.max(lastRow, row);
    lastColumn = Math.max(lastColumn, column);
  }));
  // Parsing stops at an absolute row (`PARSED_ROWS`), not at the bound counted from where the table starts: a table whose
  // used range starts lower (headings on row 10) loses its last rows to that cut even when it holds fewer than the bound.
  const truncatedRows = lastRow >= range.s.r + rows || declared.e.r >= declared.s.r + rows || declared.e.r >= PARSED_ROWS;
  const truncatedColumns = lastColumn >= range.s.c + ITEM_TEMPLATE_SHEET_COLUMNS;
  range.e.r = Math.min(range.e.r, lastRow < 0 ? range.s.r : lastRow, range.s.r + rows - 1);
  range.e.c = Math.min(range.e.c, lastColumn < 0 ? range.s.c : lastColumn, range.s.c + ITEM_TEMPLATE_SHEET_COLUMNS - 1);
  const matrix = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, blankrows: true, defval: "", range })
    .map((cells) => cells.map((cell) => cell === null || cell === undefined ? "" : String(cell)));
  const readNumber = (row: number, column: number) => {
    const cell = data[range.s.r + row]?.[range.s.c + column];
    return cell?.t === "n" && typeof cell.v === "number" ? cell.v : null;
  };
  return { matrix, truncatedRows, truncatedColumns, readNumber };
}

/** The file's sheet of text cells (the one a template most likely holds), or the JSON value; a refusal says why not. */
export async function readItemTemplateFile(file: Pick<File, "name" | "size" | "arrayBuffer">, t: Translate = frenchText):
  Promise<ItemTemplateFileContent | { refusal: string; unclosedQuoteRow?: number }> {
  if (file.size > ITEM_TEMPLATE_FILE_MAX_BYTES) return { refusal: say(t, "fileTooHeavy") };
  const kind = extension(file.name);
  if (!["xlsx", "csv", "json"].includes(kind)) return { refusal: say(t, "fileKind") };
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > ITEM_TEMPLATE_FILE_MAX_BYTES) return { refusal: say(t, "fileTooHeavy") };
  if (kind === "json") {
    try {
      return { kind: "definition", value: JSON.parse(decodedText(bytes)) };
    } catch {
      return { refusal: say(t, "jsonUnreadable") };
    }
  }
  if (kind === "csv") {
    const text = decodedText(bytes);
    const { rows, truncatedRows, truncatedColumns, unclosedQuoteRow } = parseItemTemplateCsv(text, itemTemplateCsvSeparator(text));
    if (unclosedQuoteRow) {
      return { unclosedQuoteRow,
        refusal: say(t, "csvUnclosedQuote", { row: unclosedQuoteRow }) };
    }
    if (!rows.some((row) => row.some((cell) => cell.trim()))) return { refusal: say(t, "noRows") };
    const sheet = { name: file.name, matrix: rows, firstRow: 1, truncatedRows, truncatedColumns };
    return { kind: "sheets", names: [file.name], omitted: 0, selected: 0, sheet, read: () => sheet };
  }

  const xlsx = await import("xlsx");
  let workbook: import("xlsx").WorkBook;
  let omitted = 0;
  try {
    // The sheets' names first (the workbook's index only), then the first sheets alone, each cut at its row bound.
    const names = xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames;
    omitted = Math.max(0, names.length - ITEM_TEMPLATE_SHEETS);
    workbook = xlsx.read(bytes, { type: "array", sheets: names.slice(0, ITEM_TEMPLATE_SHEETS), sheetRows: PARSED_ROWS,
      dense: true, cellFormula: false, cellHTML: false, cellStyles: false });
  } catch {
    return { refusal: say(t, "workbookUnreadable") };
  }
  const names = workbook.SheetNames.slice(0, ITEM_TEMPLATE_SHEETS).filter((name) => workbook.Sheets[name]);
  if (!names.length) return { refusal: say(t, "noSheet") };
  const read = (index: number): ItemTemplateSheet => {
    const name = names[index] ?? names[0]!;
    const sheet = workbook.Sheets[name]!;
    return { name, ...sheetMatrix(xlsx, sheet, ITEM_TEMPLATE_SHEET_ROWS),
      firstRow: resolveSheetMatrixOrigin(sheet as Record<string, unknown>).row };
  };
  const previews = names.map((name) => sheetMatrix(xlsx, workbook.Sheets[name]!, SELECTION_ROWS).matrix);
  if (!previews.some((matrix) => matrix.some((row) => row.some((cell) => cell.trim())))) {
    return { refusal: say(t, "noRows") };
  }
  // « Gabarit » first, unless it is blank and another sheet of the member's holds the list. « Exemple » and « Mode
  // d’emploi » never: an unfilled « Gabarit » is read as it is, so that the member is told it is empty.
  const filled = (index: number) => previews[index]!.some((row) => row.some((cell) => cell.trim()));
  const template = names.findIndex(isItemTemplateSheet);
  const others = names.flatMap((name, index) => index !== template && !RESERVED_SHEETS.has(sheetKey(name)) ? [index] : []);
  let selected: number;
  if (template >= 0 && (filled(template) || !others.some(filled))) selected = template;
  else if (others.length) {
    selected = others[Math.max(0, selectDpgfSheetIndex(others.map((index) => names[index]!), others.map((index) => previews[index]!)))]!;
  } else return { refusal: say(t, "onlyGuideSheets") };
  return { kind: "sheets", names, omitted, selected, sheet: read(selected), read };
}
