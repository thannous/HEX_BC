/**
 * A door schedule (nomenclature des portes) and its hardware sets (ensembles de quincaillerie), read from a CSV or
 * Excel file or from cells typed or pasted in a text field, then reconciled with the openings marked on the plan.
 * Nothing is sent to the server. A file is untrusted: its size, its sheets, its rows and its columns are bounded before
 * any cell is read, and a table that goes past a bound is refused rather than read in part.
 */
import { neutralizeCsvFormulaCell } from "@/lib/csv-security";
import { workbookColumnLetter } from "@/lib/material-requests/workbook-mapping";
import { foldWords } from "@/lib/text/fold";

import { itemTemplateCsvSeparator, parseItemTemplateCsv } from "./item-template-file-read";

export const DOOR_TABLE_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** What a workbook's archive may inflate to: SheetJS inflates all of it before a single sheet is chosen. */
const WORKBOOK_MAX_INFLATED_BYTES = 64 * 1024 * 1024;
/** Rows read in a table: far more than the doors of a building or the lines of its hardware sets. */
export const DOOR_TABLE_MAX_ROWS = 5_000;
/** Columns read in a table: a model export can be wide, and the column a reading needs may come late. */
export const DOOR_TABLE_MAX_COLUMNS = 256;
const MAX_SHEETS = 20;
/** Rows searched for the headings: a title block or a legend often sits above them. */
const HEADING_ROWS = 30;
/** Cells that merged ranges may fill, at most: a crafted sheet cannot make the copy run long. */
const MERGE_BUDGET = 200_000;
const TEXT_EXTENSIONS = new Set(["csv", "tsv", "txt"]);
const WORKBOOK_EXTENSIONS = new Set(["xlsx", "xlsm", "xls"]);

/** What the file picker offers: the iPad's picker needs the types as well as the extensions. */
export const DOOR_TABLE_FILE_ACCEPT = [
  ".csv", ".tsv", ".txt", ".xlsx", ".xlsm", ".xls",
  "text/csv", "text/tab-separated-values", "text/plain",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel",
].join(",");

const REFUSALS = {
  heavy: "Le fichier dépasse 5 Mo.",
  kind: "Choisissez un fichier CSV ou Excel (.csv, .tsv, .xlsx, .xls).",
  unreadable: "Le classeur est illisible. Enregistrez-le de nouveau en .xlsx ou en .csv.",
  inflated: "Le classeur décompressé est trop volumineux. Enregistrez la feuille utile seule, en .xlsx ou en .csv.",
  rows: "Le tableau dépasse 5 000 lignes. Scindez-le avant de l’importer.",
  columns: "Le tableau dépasse 256 colonnes. Retirez les colonnes inutiles avant de l’importer.",
  merges: "La feuille fusionne trop de cellules. Défusionnez-les ou enregistrez-la en .csv.",
  empty: "Le fichier ne contient aucune ligne.",
};

export type DoorTableKind = "schedule" | "hardware";
/** A line of the door schedule. `row` is its spreadsheet row (or text line); `quantity` is null when none is given. */
export type DoorScheduleEntry = { mark: string; leaves: 1 | 2; hardware: string; quantity: number | null; row: number };
/** A line of a hardware set: what one opening takes, plus what each of its leaves takes. `reference` may be empty. */
export type HardwareSetEntry = {
  set: string; part: string; reference: string; perOpening: number; perLeaf: number; row: number;
};
/**
 * A line left out, and why. `key` is the repère (door schedule) or the set (hardware sets) it names, so that the
 * reconciliation can say which doors it leaves uncertain; `where` is the file, the sheet or the field it comes from.
 */
export type DoorTableIssue = { row: number; message: string; key?: string; where?: string };
type Reading<T> = {
  entries: T[];
  issues: DoorTableIssue[];
  /** Spreadsheet row of the recognised headings; null when the columns are read in their default order. */
  headerRow: number | null;
  /** Each field read and the heading it was read under, for the user to check. */
  columns: string[];
};
export type DoorScheduleReading = Reading<DoorScheduleEntry> & { hasQuantity: boolean };
export type HardwareSetReading = Reading<HardwareSetEntry>;
export type DoorTable =
  | { kind: "schedule"; reading: DoorScheduleReading }
  | { kind: "hardware"; reading: HardwareSetReading };
export type DoorTableSource = { sheet: string | null; headerRow: number | null; columns: string[]; lines: number };
/**
 * A table read from a file: every sheet whose headings name it, one after the other. A sheet left out that may hold
 * lines is among the reading's issues (row 0), so that it reaches the summary and its exports like a line left out.
 */
export type DoorTableFile = DoorTable & { sources: DoorTableSource[]; choices: DoorTableSheetChoice[] };
export type DoorTableFileResult = DoorTableFile | { refusal: string; choices?: DoorTableSheetChoice[] };
export type DoorTableSelection = {
  sheet: string | null;
  /** Omit the mapping to keep automatic detection for this sheet. */
  mapping?: { columns: DoorColumnMapping; firstDataRow: number };
};
export type DoorTableSheetChoice = {
  sheet: string | null;
  columns: { label: string; index: number }[];
  suggested: DoorColumnMapping;
  firstDataRow: number;
  firstRow: number;
  lastRow: number;
  selected: boolean;
};
/** What a spreadsheet knows of a cell beyond its text: the number it holds, and whether a merged range covers it. */
export type SheetCells = {
  number: (index: number, column: number) => number | null;
  covered: (index: number, column: number) => boolean;
};
type Matrix = readonly (readonly string[])[];
type Cell = { text: string; number: number | null; covered: boolean };
type Rules<F extends string> = readonly (readonly [F, RegExp])[];

/**
 * Headings, matched on their folded words, in order: a column goes to the first rule it meets, and a field takes the
 * first column its rule meets. A precise rule comes before a loose one for the same field: « Nb de vantaux » is read
 * as the leaves before « Vantail principal » can be, « Repère » as the mark before « Code local » can be, and « Code
 * quincaillerie » as a set before « code » can make it a door mark. A quantity is a count of doors, never a count of
 * something else (« Nb de clés »).
 */
const COUNT = "(?:nb|nbre|nombre|qte|qt|quantite|qty|quantity)";
const LEAF = "(?:vantaux|vantail|vant|vtx|vtl|vt|battants?|leaves|leafs?)";
const LEAF_WORD = new RegExp(`^(?:v|${LEAF})$`);
const SCHEDULE_RULES = [
  ["leaves", new RegExp(`^(?:${COUNT}(?: de| d)? )?${LEAF}$`)],
  ["hardware", /\b(?:quincaillerie|quinc|ensembles?|ens|garnitures?|ferrage|hardware|set)\b/],
  ["quantity", new RegExp(`^${COUNT}(?: (?:de |d )?(?:portes?|blocs?(?: portes?)?|ouvertures?|u|unites?|ex|totale?))?$`)],
  ["mark", /\b(?:reperes?|rep|marque|mark)\b|^(?:n|no|num|numero)(?: de)?(?: (?:portes?|bp|blocs? portes?|baies?))?$/],
  ["mark", /\b(?:ref|reference|code|id|identifiant)\b/],
  ["leaves", /\b(?:vantail|vantaux|vtl|vtx|battants?|leaf|leaves)\b/],
  ["mark", /^(?:portes?|doors?|types?(?: de portes?)?|type porte)$/],
] as const;
const HARDWARE_RULES = [
  ["set", /\b(?:ensembles?|ens|sets?|garnitures?|groupes?)\b/],
  ["perLeaf", new RegExp(`^(?:(?:par|per|${COUNT})\\b.* )?${LEAF}$`)],
  ["perOpening", new RegExp(`^(?:par|per|${COUNT})\\b.*\\b(?:ouvertures?|ouvert|ouv|op|portes?|bp|blocs?|baies?|openings?|doors?)$`)],
  ["reference", /^(?:refs?|references?|(?:code|ref|reference) (?:article|produit|fabricant))$/],
  ["part", /\b(?:designation|libelle|description)\b/],
  ["part", /\b(?:articles?|elements?|produits?|composants?|accessoires?|quincaillerie|items?|parts?|pieces?|organes?)\b/],
  ["perOpening", new RegExp(`^${COUNT}$`)],
  ["set", /\b(?:code|repere)\b/],
] as const;
type ScheduleField = (typeof SCHEDULE_RULES)[number][0];
type HardwareField = (typeof HARDWARE_RULES)[number][0];
export type DoorTableField = ScheduleField | HardwareField;
export type DoorColumnMapping = Partial<Record<DoorTableField, number>>;
type ManualMapping = NonNullable<DoorTableSelection["mapping"]> & { firstColumn?: number };

const SCHEDULE_LABELS: Record<ScheduleField, string> = { mark: "repère", leaves: "vantaux", hardware: "ensemble", quantity: "quantité" };
const HARDWARE_LABELS: Record<HardwareField, string> = {
  set: "ensemble", part: "article", reference: "référence", perOpening: "par ouverture", perLeaf: "par vantail",
};
export function doorTableColumnLabels(kind: DoorTableKind): Partial<Record<DoorTableField, string>> {
  return kind === "schedule" ? SCHEDULE_LABELS : HARDWARE_LABELS;
}

/** The columns read when no heading is recognised: those of the paste format shown as an example. */
const SCHEDULE_ORDER: Partial<Record<ScheduleField, number>> = { mark: 0, leaves: 1, hardware: 2, quantity: 3 };
const HARDWARE_ORDER: Partial<Record<HardwareField, number>> = { set: 0, part: 1, perOpening: 2, perLeaf: 3 };
const TOTALS = new Set(["total", "sous total", "total general", "totaux"]);

function mapColumns<F extends string>(headings: readonly string[], rules: Rules<F>) {
  const folded = headings.map(foldWords);
  const columns = new Map<F, number>();
  const taken = new Set<number>();
  for (const [field, pattern] of rules) {
    if (columns.has(field)) continue;
    const index = folded.findIndex((text, column) => text !== "" && !taken.has(column) && pattern.test(text));
    if (index < 0) continue;
    columns.set(field, index);
    taken.add(index);
  }
  return columns;
}

/**
 * The headings among the first rows that name every required field, on one row or on two (« Quantité » above « par
 * porte » and « par vantail »); else the default order. Two rows are read together only when the first names a field
 * on its own, every cell of the second is itself a heading word, the second is not a full set of headings alone, and
 * together they name more fields than the first: neither a data line below the headings nor one above them joins them.
 */
function locate<F extends string>(matrix: Matrix, rules: Rules<F>, required: (found: Map<F, number>) => boolean,
  order: Partial<Record<F, number>>) {
  for (const [index, cells] of matrix.slice(0, HEADING_ROWS).entries()) {
    if (cells.filter((cell) => cell.trim()).length < 2) continue;
    const single = mapColumns(cells, rules);
    const next = matrix[index + 1];
    const headingWords = next?.some((cell) => cell.trim())
      && next.every((cell) => !cell.trim() || rules.some(([, pattern]) => pattern.test(foldWords(cell))));
    const joined = headingWords ? Array.from({ length: Math.max(cells.length, next.length) },
      (_, column) => `${cells[column] ?? ""} ${next[column] ?? ""}`.trim()) : null;
    const double = joined && single.size > 0 && !required(mapColumns(next!, rules)) ? mapColumns(joined, rules) : null;
    if (double && double.size > single.size && required(double)) {
      return { header: index, body: index + 2, columns: double, headings: joined!, repeated: [cells, next!] };
    }
    if (required(single)) return { header: index, body: index + 1, columns: single, headings: [...cells], repeated: [cells] };
  }
  return { header: null, body: 0, columns: new Map(Object.entries(order) as [F, number][]), headings: [], repeated: [] };
}

const tidy = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();
/** Marks and set codes compare without case or spaces: « p 01 » on the plan is « P01 » in the schedule. */
const markKey = (text: string) => text.normalize("NFKC").toLocaleUpperCase("fr").replace(/\s+/g, "");
const shown = (cell: Cell) => (cell.number !== null ? String(cell.number).replace(".", ",") : cell.text);

/** « 2 », « 2 vantaux », « 2V », « double », « 2,00 » are two leaves; a door with any other count is left to the user. */
function leafCount(cell: Cell): 1 | 2 | null {
  if (cell.number !== null) return cell.number === 1 || cell.number === 2 ? cell.number : null;
  if (/^[-−–]/.test(cell.text)) return null;
  const words = foldWords(cell.text).replace(/^(\d)(v|vt|vtl|vtx)\b/, "$1 $2").split(" ")
    .filter((word) => !LEAF_WORD.test(word));
  const value = words.join(" ").replace(/^(\d+) 0+$/, "$1");
  if (/^(?:1|un|une|simple)$/.test(value)) return 1;
  return /^(?:2|deux|double)$/.test(value) ? 2 : null;
}

/**
 * A whole count: the number a spreadsheet cell holds, whatever its display, or a text such as « 3 », « 3,00 », « 3 u »
 * or « 1 000 ». Null when the cell is empty, false when it holds something else.
 */
function wholeCount(cell: Cell): number | null | false {
  if (cell.number !== null) return Number.isSafeInteger(cell.number) && cell.number >= 0 && cell.number < 1e6 ? cell.number : false;
  if (!cell.text) return null;
  const match = /^(\d{1,6})(?:[.,]0+)?(?:u|pce?s?|pi[eè]ces?|ex)?\.?$/i.exec(cell.text.replace(/\s+/g, ""));
  return match ? Number(match[1]) : false;
}

type Parsed<T> = { entry: Omit<T, "row"> } | { issue: string; key?: string } | null;
type Shape<F extends string, T> = {
  rules: Rules<F>;
  required: (found: Map<F, number>) => boolean;
  order: Partial<Record<F, number>>;
  labels: Record<F, string>;
  key: (entry: Omit<T, "row">) => string;
};

/** A row's folded cells without its trailing blanks: a repeated heading may end with one separator more. */
const signature = (cells: readonly string[]) => {
  const folded = cells.map(foldWords);
  while (folded.length && !folded[folded.length - 1]) folded.pop();
  return folded.join("|");
};

/**
 * A table's lines through `parse`. Blank lines, totals and repeated headings are passed over and end a section
 * (`fresh`). A line above the headings that would read as data is said left out, never dropped in silence, and so is
 * one that fails to read but names a key also read below them; a title block names none.
 */
function readTable<F extends string, T>(matrix: Matrix, firstRow: number, sheet: SheetCells | undefined, where: string | undefined,
  shape: Shape<F, T>, parse: (at: (field: F) => Cell, fresh: boolean) => Parsed<T>, manual?: ManualMapping): Reading<T> {
  const detected = locate(matrix, shape.rules, shape.required, shape.order);
  const body = manual ? manual.firstDataRow - firstRow : detected.body;
  const header = detected.body <= body ? detected.header : null;
  const repeated = header === null ? [] : detected.repeated;
  const columns = manual ? new Map(Object.entries(manual.columns) as [F, number][]) : detected.columns;
  const signatures = new Set(repeated.map(signature));
  const above: DoorTableIssue[] = [];
  const entries: T[] = [];
  const issues: DoorTableIssue[] = [];
  const issue = (row: number, message: string, key?: string) =>
    issues.push({ row, message, ...(key ? { key } : {}), ...(where ? { where } : {}) });
  let fresh = true;
  for (const [index, cells] of matrix.entries()) {
    const first = cells.find((cell) => cell.trim());
    if ((header !== null && index >= header && index < detected.body) || first === undefined || TOTALS.has(foldWords(first))
      || signatures.has(signature(cells))) {
      fresh = true;
      continue;
    }
    const at = (field: F): Cell => {
      const column = columns.get(field);
      if (column === undefined) return { text: "", number: null, covered: false };
      return { text: (cells[column] ?? "").trim(), number: sheet?.number(index, column) ?? null,
        covered: sheet?.covered(index, column) ?? false };
    };
    const parsed = parse(at, fresh);
    fresh = false;
    const row = firstRow + index;
    if (index < body) {
      const reason = manual ? "avant la première ligne de données choisie, non lue" : "au-dessus de la ligne d’en-têtes, non lue";
      if (parsed && "entry" in parsed) issue(row, reason, shape.key(parsed.entry));
      else if (parsed?.key) above.push({ row, message: `${reason} (${parsed.issue})`, key: parsed.key,
        ...(where ? { where } : {}) });
      fresh = true;
    } else if (parsed && "entry" in parsed) entries.push({ ...parsed.entry, row } as T);
    else if (parsed) issue(row, parsed.issue, parsed.key);
  }
  const keys = new Set(entries.map((entry) => markKey(shape.key(entry))));
  issues.unshift(...above.filter((issue) => keys.has(markKey(issue.key!))));
  issues.sort((a, b) => a.row - b.row);
  const described = [...columns].sort(([, a], [, b]) => a - b)
    .map(([field, column]) => {
      const heading = header === null ? "" : tidy(detected.headings[column] ?? "");
      const letter = workbookColumnLetter((manual?.firstColumn ?? 0) + column);
      return `${shape.labels[field]} « ${heading || `colonne ${letter}`} »`;
    });
  return { entries, issues, headerRow: header === null ? null : firstRow + header, columns: header === null && !manual ? [] : described };
}

const SCHEDULE_SHAPE: Shape<ScheduleField, DoorScheduleEntry> = {
  rules: SCHEDULE_RULES, required: (found) => found.has("mark") && found.has("leaves"), order: SCHEDULE_ORDER,
  labels: SCHEDULE_LABELS, key: (entry) => entry.mark,
};
const HARDWARE_SHAPE: Shape<HardwareField, HardwareSetEntry> = {
  rules: HARDWARE_RULES, order: HARDWARE_ORDER, labels: HARDWARE_LABELS, key: (entry) => entry.set,
  required: (found) => found.has("set") && (found.has("part") || found.has("reference"))
    && (found.has("perOpening") || found.has("perLeaf")),
};
const MERGED = "fusionnée sur plusieurs lignes : précisez-la ligne par ligne";

/** The door schedule of a sheet: a repère, its leaves, its hardware set and, when the sheet gives one, its quantity. */
export function readDoorScheduleRows(matrix: Matrix, firstRow = 1, sheet?: SheetCells, where?: string, manual?: ManualMapping): DoorScheduleReading {
  let quantityColumn = false;
  const reading = readTable(matrix, firstRow, sheet, where, SCHEDULE_SHAPE, (at) => {
    const mark = tidy(at("mark").text);
    if (!mark) return { issue: "repère manquant" };
    const leavesCell = at("leaves");
    const leaves = leafCount(leavesCell);
    if (!leaves) {
      return { key: mark, issue: leavesCell.text ? `vantaux « ${shown(leavesCell)} » : 1 ou 2 attendu` : "nombre de vantaux manquant" };
    }
    const quantityCell = at("quantity");
    if (quantityCell.covered && (quantityCell.text || quantityCell.number !== null)) return { key: mark, issue: `quantité ${MERGED}` };
    const quantity = wholeCount(quantityCell);
    if (quantity === false) return { key: mark, issue: `quantité « ${shown(quantityCell)} » : nombre entier attendu` };
    if (quantity !== null) quantityColumn = true;
    return { entry: { mark, leaves, hardware: tidy(at("hardware").text), quantity } };
  }, manual);
  return { ...reading, hasQuantity: quantityColumn };
}

/**
 * The hardware sets of a sheet. A set's code is often written once above its lines, or in a merged cell: a line
 * without a code belongs to the set above it, up to a blank line or a total. Lines that name the same article under
 * two references stay two articles.
 */
export function readHardwareSetRows(matrix: Matrix, firstRow = 1, sheet?: SheetCells, where?: string, manual?: ManualMapping): HardwareSetReading {
  let current = "";
  return readTable(matrix, firstRow, sheet, where, HARDWARE_SHAPE, (at, fresh) => {
    if (fresh) current = "";
    const written = tidy(at("set").text);
    const reference = tidy(at("reference").text);
    const part = tidy(at("part").text) || reference;
    const opening = at("perOpening"), leaf = at("perLeaf");
    if (written) current = written;
    // A set's heading line: its code alone; the lines below it take it.
    if (written && !part && !opening.text && !leaf.text) return null;
    const set = written || current;
    if (!set || !part) {
      return !set && !part ? { issue: "ensemble et article manquants" }
        : !set ? { issue: `${part} · ensemble manquant` } : { key: set, issue: "article manquant" };
    }
    for (const [cell, name] of [[opening, "par ouverture"], [leaf, "par vantail"]] as const) {
      if (cell.covered && (cell.text || cell.number !== null)) return { key: set, issue: `${part} · quantité ${name} ${MERGED}` };
    }
    const perOpening = wholeCount(opening), perLeaf = wholeCount(leaf);
    if (perOpening === false || perLeaf === false) {
      return { key: set, issue: `${part} · quantité « ${shown(perOpening === false ? opening : leaf)} » : nombre entier attendu` };
    }
    if (!perOpening && !perLeaf) return { key: set, issue: `${part} · aucune quantité par ouverture ni par vantail` };
    return { entry: { set, part, reference, perOpening: perOpening ?? 0, perLeaf: perLeaf ?? 0 } };
  }, manual);
}

export function readDoorTable(kind: DoorTableKind, matrix: Matrix, firstRow = 1, sheet?: SheetCells, where?: string, manual?: ManualMapping): DoorTable {
  return kind === "schedule" ? { kind, reading: readDoorScheduleRows(matrix, firstRow, sheet, where, manual) }
    : { kind, reading: readHardwareSetRows(matrix, firstRow, sheet, where, manual) };
}

/**
 * Cells typed, pasted from a spreadsheet or read from a CSV: « ; », « , » or tab, RFC 4180 quotes, a UTF-8 BOM. A
 * text past the bounds is refused, never read in part.
 */
export function doorTableMatrix(text: string, maxRows = DOOR_TABLE_MAX_ROWS): { matrix: string[][] } | { refusal: string } {
  const clean = text.replace(/^﻿/, "");
  const { rows, truncatedRows, truncatedColumns, unclosedQuoteRow } = parseItemTemplateCsv(clean,
    itemTemplateCsvSeparator(clean), maxRows, DOOR_TABLE_MAX_COLUMNS);
  if (unclosedQuoteRow) return { refusal: `Le guillemet ouvert ligne ${unclosedQuoteRow} n’est jamais refermé.` };
  if (truncatedRows) return { refusal: REFUSALS.rows };
  return truncatedColumns ? { refusal: REFUSALS.columns } : { matrix: rows };
}

/** A text file's characters: UTF-16 by its BOM (Excel's « Texte Unicode »), UTF-8, else Windows-1252 as a French Excel. */
function decodedText(bytes: ArrayBuffer) {
  const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
  if (head[0] === 0xff && head[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (head[0] === 0xfe && head[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * The bytes a ZIP archive (an .xlsx) inflates to, as its central directory declares them; null when the directory
 * cannot be read or declares ZIP64 sizes, which no workbook of a few megabytes needs.
 */
function zipInflatedBytes(bytes: ArrayBuffer): number | null {
  const view = new DataView(bytes);
  for (let end = bytes.byteLength - 22; end >= Math.max(0, bytes.byteLength - 22 - 0xffff); end -= 1) {
    if (view.getUint32(end, true) !== 0x06054b50) continue;
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    if (count === 0xffff || at === 0xffffffff) return null;
    let total = 0;
    for (let entry = 0; entry < count; entry += 1) {
      if (at + 46 > bytes.byteLength || view.getUint32(at, true) !== 0x02014b50) return null;
      const size = view.getUint32(at + 24, true);
      if (size === 0xffffffff) return null;
      total += size;
      at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    return total;
  }
  return null;
}

type Xlsx = typeof import("xlsx");

/**
 * A sheet's cells within the bounds: their displayed text (a repère « 007 » keeps its zeros), the numbers they hold,
 * and each merged range's value copied into the cells it covers. A sheet that goes past a bound, or declares that it
 * does, is refused: rows past the parsed ones cannot be seen.
 */
type FileMatrix = { matrix: string[][]; firstRow: number; firstColumn: number; cells?: SheetCells };

function sheetMatrix(xlsx: Xlsx, sheet: import("xlsx").WorkSheet): FileMatrix | { refusal: string } | null {
  const declared = xlsx.utils.decode_range(String(sheet["!fullref"] ?? sheet["!ref"] ?? "A1"));
  const data = (sheet["!data"] ?? []) as Array<Array<import("xlsx").CellObject | undefined> | undefined>;
  let lastRow = -1;
  let lastColumn = -1;
  data.forEach((cells, row) => cells?.forEach((cell, column) => {
    if (!cell || cell.v === undefined || cell.v === null || cell.v === "") return;
    lastRow = Math.max(lastRow, row);
    lastColumn = Math.max(lastColumn, column);
  }));
  if (lastRow >= DOOR_TABLE_MAX_ROWS || declared.e.r >= DOOR_TABLE_MAX_ROWS) return { refusal: REFUSALS.rows };
  if (lastColumn >= DOOR_TABLE_MAX_COLUMNS) return { refusal: REFUSALS.columns };
  if (lastRow < 0) return null;
  const range = xlsx.utils.decode_range(String(sheet["!ref"] ?? "A1"));
  const top = Math.min(range.s.r, lastRow), left = Math.min(range.s.c, lastColumn);
  const width = lastColumn - left + 1;
  const numbers = new Map<number, number>();
  const covered = new Set<number>();
  const matrix: string[][] = [];
  for (let row = top; row <= lastRow; row += 1) {
    const cells: string[] = [];
    for (let column = left; column <= lastColumn; column += 1) {
      const cell = data[row]?.[column];
      cells.push(!cell || cell.v === undefined || cell.v === null ? "" : xlsx.utils.format_cell(cell));
      if (cell?.t === "n" && typeof cell.v === "number") numbers.set((row - top) * width + column - left, cell.v);
    }
    matrix.push(cells);
  }
  let budget = MERGE_BUDGET;
  for (const merge of sheet["!merges"] ?? []) {
    const origin = (merge.s.r - top) * width + merge.s.c - left;
    const text = matrix[merge.s.r - top]?.[merge.s.c - left];
    const number = numbers.get(origin);
    // A value hidden by its display (« ;;; ») still covers the range.
    if (!text && number === undefined) continue;
    for (let row = Math.max(merge.s.r, top); row <= Math.min(merge.e.r, lastRow); row += 1) {
      for (let column = Math.max(merge.s.c, left); column <= Math.min(merge.e.c, lastColumn); column += 1) {
        const at = (row - top) * width + column - left;
        if (at === origin) continue;
        if ((budget -= 1) < 0) return { refusal: REFUSALS.merges };
        matrix[row - top]![column - left] = text ?? "";
        covered.add(at);
        if (number !== undefined) numbers.set(at, number);
      }
    }
  }
  return {
    matrix,
    firstRow: top + 1,
    firstColumn: left,
    cells: {
      number: (index, column) => numbers.get(index * width + column) ?? null,
      covered: (index, column) => covered.has(index * width + column),
    },
  };
}

const filled = (matrix: Matrix) => matrix.some((cells) => cells.some((cell) => cell.trim()));

function joinTables(tables: DoorTable[]): DoorTable {
  const [first] = tables;
  const issues = tables.flatMap((table) => table.reading.issues);
  if (first!.kind === "schedule") {
    const readings = tables.map((table) => table.reading as DoorScheduleReading);
    return { kind: "schedule", reading: { ...first!.reading, issues, entries: readings.flatMap((reading) => reading.entries),
      hasQuantity: readings.some((reading) => reading.hasQuantity) } };
  }
  const readings = tables.map((table) => table.reading as HardwareSetReading);
  return { kind: "hardware", reading: { ...first!.reading, issues, entries: readings.flatMap((reading) => reading.entries) } };
}

const sourceOf = (table: DoorTable, sheet: string | null): DoorTableSource =>
  ({ sheet, headerRow: table.reading.headerRow, columns: table.reading.columns, lines: table.reading.entries.length });

function detectColumns(kind: DoorTableKind, matrix: Matrix) {
  return kind === "schedule"
    ? locate(matrix, SCHEDULE_SHAPE.rules, SCHEDULE_SHAPE.required, SCHEDULE_ORDER)
    : locate(matrix, HARDWARE_SHAPE.rules, HARDWARE_SHAPE.required, HARDWARE_ORDER);
}

function sheetChoice(kind: DoorTableKind, sheet: string | null, data: FileMatrix): DoorTableSheetChoice {
  const detection = detectColumns(kind, data.matrix);
  const width = data.matrix.reduce((max, row) => Math.max(max, row.length), 0);
  const sample = detection.header === null
    ? data.matrix.slice(0, HEADING_ROWS).find((row) => row.filter((value) => value.trim()).length >= 2)
    : detection.headings;
  const columns = Array.from({ length: width }, (_, index) => {
    const letter = workbookColumnLetter(data.firstColumn + index);
    const heading = tidy(sample?.[index] ?? "").slice(0, 100);
    return { index, label: heading ? `${letter} · ${heading}` : letter };
  });
  const suggested = Object.fromEntries([...detection.columns].filter(([, index]) => index < width));
  return { sheet, columns, suggested, firstDataRow: Math.min(detection.body, data.matrix.length - 1) + data.firstRow,
    firstRow: data.firstRow, lastRow: data.firstRow + data.matrix.length - 1, selected: false };
}

function validMapping(kind: DoorTableKind, choice: DoorTableSheetChoice, mapping: ManualMapping) {
  const { firstDataRow, columns } = mapping;
  if (!Number.isInteger(firstDataRow) || firstDataRow < choice.firstRow || firstDataRow > choice.lastRow) return false;
  const labels = doorTableColumnLabels(kind);
  const assigned = Object.entries(columns);
  if (assigned.some(([field, index]) => !Object.hasOwn(labels, field) || !choice.columns.some((column) => column.index === index))) return false;
  if (new Set(assigned.map(([, index]) => index)).size !== assigned.length) return false;
  const fields = new Map(assigned);
  return kind === "schedule"
    ? SCHEDULE_SHAPE.required(fields as Map<ScheduleField, number>)
    : HARDWARE_SHAPE.required(fields as Map<HardwareField, number>);
}

type ChosenTable = { table: DoorTable; sheet: string | null };

/** Start with automatic detection, then let the user override the chosen sheets and each sheet’s columns. */
export async function readDoorTableFile(file: Pick<File, "name" | "size" | "arrayBuffer">, kind: DoorTableKind,
  selection?: DoorTableSelection[]): Promise<DoorTableFileResult> {
  if (file.size > DOOR_TABLE_FILE_MAX_BYTES) return { refusal: REFUSALS.heavy };
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  if (!TEXT_EXTENSIONS.has(extension) && !WORKBOOK_EXTENSIONS.has(extension)) return { refusal: REFUSALS.kind };
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > DOOR_TABLE_FILE_MAX_BYTES) return { refusal: REFUSALS.heavy };
  if (TEXT_EXTENSIONS.has(extension)) {
    const text = doorTableMatrix(decodedText(bytes));
    if ("refusal" in text) return text;
    if (!filled(text.matrix)) return { refusal: REFUSALS.empty };
    const data = { matrix: text.matrix, firstRow: 1, firstColumn: 0 };
    const choice = { ...sheetChoice(kind, null, data), selected: true };
    const mapping = selection?.[0]?.mapping;
    if (mapping && !validMapping(kind, choice, mapping)) {
      return { refusal: "Vérifiez les colonnes obligatoires, les doublons et la première ligne de données.", choices: [choice] };
    }
    const table = readDoorTable(kind, text.matrix, 1, undefined, file.name, mapping);
    return { ...table, sources: [sourceOf(table, null)], choices: [choice] };
  }
  const head = new Uint8Array(bytes, 0, Math.min(4, bytes.byteLength));
  if (head[0] === 0x50 && head[1] === 0x4b) {
    const inflated = zipInflatedBytes(bytes);
    if (inflated === null) return { refusal: REFUSALS.unreadable };
    if (inflated > WORKBOOK_MAX_INFLATED_BYTES) return { refusal: REFUSALS.inflated };
  }
  const xlsx = await import("xlsx");
  let workbook: import("xlsx").WorkBook;
  let names: string[];
  try {
    names = xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames;
    workbook = xlsx.read(bytes, { type: "array", sheets: names.slice(0, MAX_SHEETS), sheetRows: DOOR_TABLE_MAX_ROWS + 1,
      dense: true, cellFormula: false, cellHTML: false, cellStyles: false });
  } catch {
    return { refusal: REFUSALS.unreadable };
  }
  const beyond = "au-delà des 20 premières feuilles";
  const unread = names.slice(MAX_SHEETS).map((sheet) => ({ sheet, reason: beyond }));
  const recognised: ChosenTable[] = [];
  const positional: ChosenTable[] = [];
  const manual: ChosenTable[] = [];
  const choices: DoorTableSheetChoice[] = [];
  const requested = new Map(selection?.map((entry) => [entry.sheet, entry.mapping]));
  for (const name of names.slice(0, MAX_SHEETS)) {
    const sheet = workbook.Sheets[name];
    const read = sheet ? sheetMatrix(xlsx, sheet) : null;
    if (read && "refusal" in read) {
      unread.push({ sheet: name, reason: read.refusal });
      continue;
    }
    if (!read || !filled(read.matrix)) continue;
    const choice = sheetChoice(kind, name, read);
    choices.push(choice);
    if (selection && !requested.has(name)) {
      unread.push({ sheet: name, reason: "feuille non sélectionnée" });
      continue;
    }
    const mapping = requested.get(name);
    if (mapping && !validMapping(kind, choice, mapping)) {
      return { refusal: `Feuille « ${name} » : vérifiez les colonnes obligatoires, les doublons et la première ligne de données.` };
    }
    const table = readDoorTable(kind, read.matrix, read.firstRow, read.cells, `feuille « ${name} »`,
      mapping ? { ...mapping, firstColumn: read.firstColumn } : undefined);
    if (selection) manual.push({ table, sheet: name });
    else if (table.reading.headerRow === null) positional.push({ table, sheet: name });
    else if (table.reading.entries.length || table.reading.issues.length) recognised.push({ table, sheet: name });
  }
  if (selection && (!manual.length || manual.length !== requested.size)) {
    return { refusal: "Sélectionnez au moins une feuille lisible." };
  }
  const fallback = positional.find(({ table }) => table.reading.entries.length) ?? positional[0];
  const chosen = selection ? manual : recognised.length ? recognised : fallback ? [fallback] : [];
  const chosenSheets = new Set(chosen.map(({ sheet }) => sheet));
  for (const choice of choices) choice.selected = chosenSheets.has(choice.sheet);
  for (const { table, sheet } of positional) {
    if (sheet && !chosenSheets.has(sheet) && table.reading.entries.length) unread.push({ sheet, reason: "en-têtes non reconnus" });
  }
  if (!chosen.length) return { refusal: unread.find((entry) => entry.reason !== beyond)?.reason ?? REFUSALS.empty };
  const joined = joinTables(chosen.map(({ table }) => table));
  // The text field holds one heading line and the lines read: past the bound, it would refuse what the import took.
  if (joined.reading.entries.length > DOOR_TABLE_MAX_ROWS) return { refusal: REFUSALS.rows, choices };
  joined.reading.issues.push(...unread.map(({ sheet, reason }) =>
    ({ row: 0, where: `feuille « ${sheet} »`, message: `non lue : ${reason}` })));
  return { ...joined, choices, sources: chosen.map(({ table, sheet }) => sourceOf(table, sheet)) };
}

const textCell = (value: string) => (/[;,"\t\r\n]|^\s|\s$/.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value);

/** The lines read, written back as the cells of the text field, with headings that read them again the same way. */
export function doorTableText(table: DoorTable): string {
  let rows: string[][];
  if (table.kind === "schedule") {
    const { entries, hasQuantity } = table.reading;
    rows = [["Repère", "Vantaux", "Ensemble", ...(hasQuantity ? ["Quantité"] : [])],
      ...entries.map((entry) => [entry.mark, String(entry.leaves), entry.hardware,
        ...(hasQuantity ? [entry.quantity === null ? "" : String(entry.quantity)] : [])])];
  } else {
    const { entries } = table.reading;
    const references = entries.some((entry) => entry.reference);
    rows = [["Ensemble", "Article", ...(references ? ["Référence"] : []), "Par ouverture", "Par vantail"],
      ...entries.map((entry) => [entry.set, entry.part, ...(references ? [entry.reference] : []),
        String(entry.perOpening), String(entry.perLeaf)])];
  }
  return rows.map((cells) => cells.map(textCell).join(";")).join("\n");
}

export type PlanOpening = { tag: string; reference: string };
export type DoorMarkLine = {
  mark: string;
  /** Openings of the plan bearing this repère, and their references. */
  plan: number;
  references: string[];
  /** The schedule's quantity for the repère: the sum of the quantities it gives; null when it gives none. */
  scheduled: number | null;
  leaves: 1 | 2 | null;
  hardware: string | null;
  /** Schedule rows of the repère. */
  rows: number[];
  gap: "plan-only" | "schedule-only" | null;
  issues: string[];
};
export type DoorScheduleReconciliation = {
  openings: number;
  /** Openings whose repère the schedule defines once, without contradiction. */
  matched: number;
  leaves: number;
  parts: { part: string; reference: string; quantity: number }[];
  marks: DoorMarkLine[];
  /** Repères of the plan the schedule does not hold: their hardware is not counted. */
  missingFromSchedule: DoorMarkLine[];
  /** Repères of the schedule no opening of the plan bears. */
  missingFromPlan: DoorMarkLine[];
  /** Repères on both sides whose leaves, set, quantity or lines leave their count uncertain. */
  inconsistencies: DoorMarkLine[];
  /** Lines of either table left out: the quantities above may lack what they held. */
  rejected: { schedule: DoorTableIssue[]; hardware: DoorTableIssue[] };
  review: string[];
};

const distinct = (values: readonly string[]) => [...new Map(values.map((value) => [markKey(value), value])).values()];
/** Where a line left out was: its file, sheet or field and its row; a whole sheet left out has row 0. */
export const doorTableIssuePlace = (issue: DoorTableIssue) =>
  issue.row > 0 ? `${issue.where ? `${issue.where}, ` : ""}ligne ${issue.row}` : issue.where ?? "";
const rejectedText = (issue: DoorTableIssue) =>
  issue.row > 0 ? `${doorTableIssuePlace(issue)} écartée (${issue.message})` : `${doorTableIssuePlace(issue)} ${issue.message}`;

/**
 * The plan's openings set against the door schedule and its hardware sets. The plan gives the count: a quantity the
 * schedule states is checked against it, never used in its place. A repère whose schedule lines contradict each other
 * is not counted. A line left out of either table is carried here, against the repère or the set it names, so that the
 * summary never reads complete when a line was lost. Without any hardware set, only the repères are reconciled.
 */
export function reconcileDoorSchedule(openings: readonly PlanOpening[], schedule: readonly DoorScheduleEntry[],
  hardware: readonly HardwareSetEntry[],
  rejected: { schedule?: readonly DoorTableIssue[]; hardware?: readonly DoorTableIssue[] } = {}): DoorScheduleReconciliation {
  // An article is its reference when the sets table gives one (« PA 01 » is not « PA01 »), else its name; it is named
  // as the table first writes it. A set lists an article once: the same line read twice (two sheets) counts once, and
  // two lines that disagree are said.
  const partKey = (item: HardwareSetEntry) => item.reference ? `r:${tidy(item.reference).normalize("NFKC").toLocaleUpperCase("fr")}`
    : `p:${tidy(item.part).toLocaleLowerCase("fr")}`;
  const partNames = new Map<string, { part: string; reference: string }>();
  const sets = new Map<string, Map<string, HardwareSetEntry>>();
  const divergent = new Map<string, string[]>();
  for (const item of hardware) {
    if (!item.part.trim() || ![item.perOpening, item.perLeaf].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error("Quantité de quincaillerie invalide.");
    }
    const key = markKey(item.set), part = partKey(item);
    if (!partNames.has(part)) partNames.set(part, { part: tidy(item.part), reference: tidy(item.reference) });
    const items = sets.get(key) ?? new Map<string, HardwareSetEntry>();
    sets.set(key, items);
    const known = items.get(part);
    if (!known) items.set(part, item);
    else if (known.perOpening !== item.perOpening || known.perLeaf !== item.perLeaf) {
      const name = partNames.get(part)!;
      divergent.set(key, [...(divergent.get(key) ?? []), name.reference && name.reference !== name.part
        ? `${name.part} (réf. ${name.reference})` : name.part]);
    }
  }
  const incomplete = new Map<string, number>();
  for (const issue of rejected.hardware ?? []) {
    if (issue.key) incomplete.set(markKey(issue.key), (incomplete.get(markKey(issue.key)) ?? 0) + 1);
  }
  type Found = { line: DoorMarkLine; entries: DoorScheduleEntry[]; rejected: DoorTableIssue[] };
  const lines = new Map<string, Found>();
  const lineOf = (mark: string) => {
    const key = markKey(mark);
    const found = lines.get(key);
    if (found) return found;
    const created: Found = { entries: [], rejected: [], line: { mark, plan: 0, references: [], scheduled: null, leaves: null,
      hardware: null, rows: [], gap: null, issues: [] } };
    lines.set(key, created);
    return created;
  };
  for (const opening of openings) {
    const { line } = lineOf(tidy(opening.tag));
    line.plan += 1;
    line.references.push(opening.reference);
  }
  for (const entry of schedule) {
    const found = lineOf(tidy(entry.mark));
    found.entries.push(entry);
    found.line.rows.push(entry.row);
  }
  for (const issue of rejected.schedule ?? []) if (issue.key) lineOf(tidy(issue.key)).rejected.push(issue);
  const ordered = [...lines.entries()].sort(([a], [b]) => a.localeCompare(b, "fr", { numeric: true })).map(([, found]) => found);
  const parts = new Map<string, number>();
  let matched = 0;
  let leaves = 0;
  for (const { line, entries, rejected: lost } of ordered) {
    if (!entries.length && !lost.length) {
      line.gap = "plan-only";
      line.issues.push("absent de la nomenclature");
      continue;
    }
    const leafValues = [...new Set(entries.map((entry) => entry.leaves))];
    // A line that leaves the set blank (a continuation) does not contradict one that names it.
    const setValues = distinct(entries.map((entry) => entry.hardware).filter(Boolean));
    const known = entries.filter((entry) => entry.quantity !== null);
    const partial = known.length > 0 && known.length < entries.length;
    line.scheduled = known.length ? known.reduce((sum, entry) => sum + entry.quantity!, 0) : null;
    if (leafValues.length === 1) line.leaves = leafValues[0]!;
    if (setValues.length === 1) line.hardware = setValues[0]!;
    if (partial) {
      const blank = entries.filter((entry) => entry.quantity === null).map((entry) => entry.row);
      line.issues.push(`quantité non renseignée ligne${blank.length > 1 ? "s" : ""} ${blank.join(", ")}`);
    }
    line.issues.push(...lost.map(rejectedText));
    if (!line.plan) {
      if (line.scheduled !== 0 || partial || lost.length) {
        line.gap = "schedule-only";
        line.issues.unshift("non repéré sur le plan");
      }
      continue;
    }
    if (leafValues.length > 1) line.issues.push(`vantaux contradictoires (${leafValues.join(" et ")})`);
    if (setValues.length > 1) line.issues.push(`ensembles contradictoires (${setValues.join(", ")})`);
    if (line.scheduled !== null && !partial && line.scheduled !== line.plan) {
      line.issues.push(`${line.scheduled} en nomenclature, ${line.plan} sur le plan`);
    } else if (line.scheduled !== null && partial && line.scheduled > line.plan) {
      line.issues.push(`au moins ${line.scheduled} en nomenclature, ${line.plan} sur le plan`);
    }
    if (line.leaves === null || setValues.length > 1) continue;
    matched += line.plan;
    leaves += line.plan * line.leaves;
    // Sets typed or imported whose every line was left out still ask for each repère's set.
    if (!sets.size && !incomplete.size) continue;
    const items = line.hardware ? sets.get(markKey(line.hardware)) : undefined;
    const lostItems = line.hardware ? incomplete.get(markKey(line.hardware)) : undefined;
    if (!items) {
      line.issues.push(!line.hardware ? "ensemble de quincaillerie non renseigné"
        : lostItems ? `ensemble « ${line.hardware} » non compté : ses ${lostItems} ligne(s) ont été écartées`
          : `ensemble « ${line.hardware} » absent des ensembles`);
      continue;
    }
    if (lostItems) line.issues.push(`ensemble « ${line.hardware} » incomplet : ${lostItems} ligne(s) écartée(s)`);
    const twice = divergent.get(markKey(line.hardware!));
    if (twice) line.issues.push(`ensemble « ${line.hardware} » : quantités divergentes pour ${[...new Set(twice)].join(", ")}`);
    for (const item of items.values()) {
      const key = partKey(item);
      parts.set(key, (parts.get(key) ?? 0) + line.plan * (item.perOpening + line.leaves * item.perLeaf));
    }
  }
  const marks = ordered.map(({ line }) => line);
  const lost = { schedule: [...(rejected.schedule ?? [])], hardware: [...(rejected.hardware ?? [])] };
  return {
    openings: openings.length,
    matched,
    leaves,
    parts: [...parts].map(([key, quantity]) => ({ ...partNames.get(key)!, quantity }))
      .sort((a, b) => a.part.localeCompare(b.part, "fr", { numeric: true, sensitivity: "base" })
        || a.reference.localeCompare(b.reference, "fr", { numeric: true })),
    marks,
    missingFromSchedule: marks.filter((line) => line.gap === "plan-only"),
    missingFromPlan: marks.filter((line) => line.gap === "schedule-only"),
    inconsistencies: marks.filter((line) => !line.gap && line.issues.length > 0),
    rejected: lost,
    review: [
      ...marks.filter((line) => line.issues.length).map((line) => `${line.mark} · ${line.issues.join(" · ")}`),
      ...lost.schedule.map((issue) => `Nomenclature · ${rejectedText(issue)}`),
      ...lost.hardware.map((issue) => `Ensembles · ${rejectedText(issue)}`),
    ],
  };
}

/** A cell of the exported CSV: a text that a spreadsheet would run as a formula is kept inert. */
function csvCell(value: string | number) {
  if (typeof value === "number") return String(value);
  const safe = neutralizeCsvFormulaCell(value);
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}

/** The reconciliation as a CSV a French Excel opens as is: semicolons, UTF-8 with its mark, one table per block. */
export function doorReconciliationCsv(result: DoorScheduleReconciliation, source: string): string {
  const lost = [...result.rejected.schedule.map((issue) => ["Nomenclature", issue] as const),
    ...result.rejected.hardware.map((issue) => ["Ensembles", issue] as const)];
  const rows: (string | number)[][] = [
    ["Source", source],
    ["Ouvertures sur le plan", result.openings],
    ["Ouvertures rapprochées", result.matched],
    ["Vantaux comptés", result.leaves],
    ["Lignes écartées", lost.length],
    [],
    ["Article", "Référence", "Quantité"],
    ...result.parts.map((part) => [part.part, part.reference, part.quantity]),
    [],
    ["Repère", "Ouvertures sur le plan", "Quantité en nomenclature", "Vantaux", "Ensemble", "Écart"],
    ...result.marks.map((line) => [line.mark, line.plan, line.scheduled ?? "", line.leaves ?? "", line.hardware ?? "",
      line.issues.join(" · ")]),
    ...(lost.length ? [[], ["Tableau", "Origine", "Ligne", "Repère ou ensemble", "Motif"],
      ...lost.map(([table, issue]) => [table, issue.where ?? "", issue.row || "", issue.key ?? "", issue.message])] : []),
  ];
  return `﻿${rows.map((cells) => cells.map(csvCell).join(";")).join("\r\n")}\r\n`;
}
