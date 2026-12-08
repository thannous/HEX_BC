/**
 * An imported item template file read in the browser: an .xlsx or .csv into a sheet of text cells, a .json into the
 * value it holds. Nothing is sent to the server. The file is untrusted: its size, its sheets, the rows and the columns
 * read are bounded before any cell is converted, whatever range it declares, so that a crafted file cannot exhaust a
 * tablet's tab.
 */
import { resolveSheetMatrixOrigin } from "@/lib/imports/sheet-matrix-origin";
import { selectDpgfSheetIndex } from "@/lib/imports/sheet-selection";

import { ITEM_TEMPLATE_LIMITS } from "./item-template-ids";

export const ITEM_TEMPLATE_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Rows read in a sheet: a template's lines, a heading per family, and a window above the headings. */
export const ITEM_TEMPLATE_SHEET_ROWS = ITEM_TEMPLATE_LIMITS.lines + ITEM_TEMPLATE_LIMITS.families + 150;
export const ITEM_TEMPLATE_SHEET_COLUMNS = 60;
/** Sheets of a workbook offered: the first ones, the others named as left out. */
export const ITEM_TEMPLATE_SHEETS = 20;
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
 * rows or columns beyond the bounds were left unread.
 */
export type ItemTemplateSheet = { name: string; matrix: string[][]; firstRow: number; truncated: boolean };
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
 * The separator of a CSV: among « ; », « , » and tab, the one found outside quotes on the most of its first 30 non-empty
 * lines, then the most often; « ; » when none is.
 */
export function itemTemplateCsvSeparator(text: string) {
  const lines = text.split(/\r\n|\n|\r/).filter((line) => line.trim()).slice(0, 30);
  const score = new Map(CANDIDATE_SEPARATORS.map((separator) => [separator, { lines: 0, total: 0 }]));
  for (const line of lines) {
    const counts = new Map<string, number>();
    let quoted = false;
    for (const character of line) {
      if (character === "\"") quoted = !quoted;
      else if (!quoted && score.has(character as never)) counts.set(character, (counts.get(character) ?? 0) + 1);
    }
    for (const [separator, count] of counts) {
      const entry = score.get(separator as (typeof CANDIDATE_SEPARATORS)[number])!;
      entry.lines += 1;
      entry.total += count;
    }
  }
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
  let truncated = false;
  const endCell = () => {
    if (row.length < maxColumns) row.push(cell);
    else if (cell) truncated = true;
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
    if (character === "\"" && cell === "") quoted = true;
    else if (character === separator) endCell();
    else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index += 1;
      endRow();
      if (rows.length >= maxRows) {
        truncated = text.slice(index + 1).trim().length > 0;
        return { rows, truncated };
      }
    } else cell += character;
  }
  if (cell || row.length) endRow();
  return { rows, truncated };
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
 * The cells of a sheet within the bounds, whatever range it declares. Whether rows or columns were left unread is
 * judged by the cells the sheet holds (one row past the bound is parsed to tell), never by a stale `<dimension>`.
 */
function sheetMatrix(xlsx: Xlsx, sheet: import("xlsx").WorkSheet, rows: number) {
  const range = xlsx.utils.decode_range(String(sheet["!ref"] ?? "A1"));
  let lastRow = -1;
  let lastColumn = -1;
  const data = (sheet["!data"] ?? []) as Array<Array<import("xlsx").CellObject | undefined> | undefined>;
  data.forEach((cells, row) => cells?.forEach((cell, column) => {
    if (!cell || cell.v === undefined || cell.v === null || cell.v === "") return;
    lastRow = Math.max(lastRow, row);
    lastColumn = Math.max(lastColumn, column);
  }));
  const truncated = lastRow >= range.s.r + rows || lastColumn >= range.s.c + ITEM_TEMPLATE_SHEET_COLUMNS;
  range.e.r = Math.min(range.e.r, lastRow < 0 ? range.s.r : lastRow, range.s.r + rows - 1);
  range.e.c = Math.min(range.e.c, lastColumn < 0 ? range.s.c : lastColumn, range.s.c + ITEM_TEMPLATE_SHEET_COLUMNS - 1);
  const matrix = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, blankrows: true, defval: "", range })
    .map((cells) => cells.map((cell) => cell === null || cell === undefined ? "" : String(cell)));
  return { matrix, truncated };
}

/** The file's sheet of text cells (the one a template most likely holds), or the JSON value; a refusal says why not. */
export async function readItemTemplateFile(file: Pick<File, "name" | "size" | "arrayBuffer">):
  Promise<ItemTemplateFileContent | { refusal: string }> {
  if (file.size > ITEM_TEMPLATE_FILE_MAX_BYTES) return { refusal: "Fichier trop lourd : 5 Mo au plus." };
  const kind = extension(file.name);
  if (!["xlsx", "csv", "json"].includes(kind)) return { refusal: "Choisissez un fichier .xlsx, .csv ou .json." };
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > ITEM_TEMPLATE_FILE_MAX_BYTES) return { refusal: "Fichier trop lourd : 5 Mo au plus." };
  if (kind === "json") {
    try {
      return { kind: "definition", value: JSON.parse(decodedText(bytes)) };
    } catch {
      return { refusal: "Ce fichier JSON est illisible : exportez-le depuis un gabarit MergeOne." };
    }
  }
  if (kind === "csv") {
    const text = decodedText(bytes);
    const { rows, truncated } = parseItemTemplateCsv(text, itemTemplateCsvSeparator(text));
    if (!rows.some((row) => row.some((cell) => cell.trim()))) return { refusal: "Ce fichier ne contient aucune ligne." };
    const sheet = { name: file.name, matrix: rows, firstRow: 1, truncated };
    return { kind: "sheets", names: [file.name], omitted: 0, selected: 0, sheet, read: () => sheet };
  }

  const xlsx = await import("xlsx");
  let workbook: import("xlsx").WorkBook;
  let omitted = 0;
  try {
    // The sheets' names first (the workbook's index only), then the first sheets alone, each cut at its row bound.
    const names = xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames;
    omitted = Math.max(0, names.length - ITEM_TEMPLATE_SHEETS);
    workbook = xlsx.read(bytes, { type: "array", sheets: names.slice(0, ITEM_TEMPLATE_SHEETS), sheetRows: ITEM_TEMPLATE_SHEET_ROWS + 1,
      dense: true, cellFormula: false, cellHTML: false, cellStyles: false });
  } catch {
    return { refusal: "Ce fichier est illisible : vérifiez qu’il s’ouvre dans Excel." };
  }
  const names = workbook.SheetNames.slice(0, ITEM_TEMPLATE_SHEETS).filter((name) => workbook.Sheets[name]);
  if (!names.length) return { refusal: "Ce fichier ne contient aucune feuille lisible." };
  const read = (index: number): ItemTemplateSheet => {
    const name = names[index] ?? names[0]!;
    const sheet = workbook.Sheets[name]!;
    return { name, ...sheetMatrix(xlsx, sheet, ITEM_TEMPLATE_SHEET_ROWS),
      firstRow: resolveSheetMatrixOrigin(sheet as Record<string, unknown>).row };
  };
  const previews = names.map((name) => sheetMatrix(xlsx, workbook.Sheets[name]!, SELECTION_ROWS).matrix);
  if (!previews.some((matrix) => matrix.some((row) => row.some((cell) => cell.trim())))) {
    return { refusal: "Ce fichier ne contient aucune ligne." };
  }
  const selected = Math.max(0, selectDpgfSheetIndex(names, previews));
  return { kind: "sheets", names, omitted, selected, sheet: read(selected), read };
}
