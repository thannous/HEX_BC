import {
  COSTING_WORKBOOK_SHEET,
  HEADER_SEARCH_ROWS,
  inspectCostingWorkbookColumns,
  type CostingWorkbookColumnInspection,
} from "@/lib/catalogue/costing-workbook";
import { applyWorkbookEdits, workbookCellAddress, workbookEditKey, type WorkbookEdit } from "@/lib/catalogue/costing-workbook-edits";
import {
  COSTING_WORKBOOK_MAX_BODY_BYTES,
  COSTING_WORKBOOK_MAX_ROWS,
  type CostingWorkbookImportInput,
} from "@/lib/catalogue/costing-workbook-contract";
import { workbookNumericReferenceText } from "@/lib/material-requests/workbook-mapping";

/**
 * Reads the sheet « All_data » of the office's costing workbook in the browser (TI-690, lot 1), into the rows
 * POST /api/catalogue/workbook-import expects: SheetJS `sheet_to_json(ws, { header: 1, raw: true, defval:
 * null })`, within the contract's limits. SheetJS is loaded only when a file is chosen.
 *
 * The rows are counted from A1, blank rows included, so that a row's index plus one is the row the spreadsheet
 * shows: the reader's issues name it. Only the cells that hold a value set the extent read, never the sheet's
 * dimension, which Excel stretches over formatted empty cells.
 *
 * An error cell (#N/A, #REF!) or a formula saved without its value is sent as text, its displayed error or
 * « #ERREUR »: SheetJS would give an empty cell, and a price « #N/A » would become a silent 0 € draft. As text,
 * the reader reports it (« Prix « #N/A » illisible… »).
 *
 * A number is sent as the number the cell holds. Where the reader takes it for text, it reads what the cell says:
 * a code keeps its leading zeros and every digit (never Excel's « 3.25061E+12 »), a size keeps the unit of its
 * format (« 40 mm »), never a thousands separator nor the « $ » SheetJS shows for a locale tag. The rows Excel hides
 * and the columns past the 60th are read here and nowhere else, so the file says which they are
 * (`workbookFileHiddenRows`, `workbookFileUnreadColumns`).
 */

export type CostingWorkbookRows = CostingWorkbookImportInput["rows"];
type CostingWorkbookCell = CostingWorkbookRows[number][number];

/** Cells per row and characters per text the contract's cell schema accepts. */
export const COSTING_WORKBOOK_MAX_CELLS = 60;
export const COSTING_WORKBOOK_MAX_TEXT = 4000;

/** A refusal of the file in the browser, before any request: its message is the sentence shown. */
export class CostingWorkbookFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CostingWorkbookFileError";
  }
}

type XlsxCell = { t?: string; v?: unknown; w?: unknown; z?: unknown; f?: unknown; F?: unknown; l?: { Target?: string } };

export const COSTING_WORKBOOK_MAX_FILE_BYTES = 20 * 1024 * 1024;
/** What the office can do about a sheet too heavy to be sent. */
export const COSTING_WORKBOOK_TOO_HEAVY_WAY_OUT = "Supprimez les colonnes inutiles de l’onglet ou découpez-le en plusieurs fichiers.";

type DisplayCell = { row: number; column: number; text: string; kind: "reference" | "label" | "url" };
/** A column past the last one read; `expected` when its header names a column the reader misses among the first 60. */
export type WorkbookUnreadColumn = { column: number; header: string; expected: boolean };
type FileCells = {
  raw: CostingWorkbookRows;
  display: DisplayCell[];
  hiddenRows: readonly number[];
  /** The columns past the 60th that hold something, in sheet order, and what the rows searched for a header say there. */
  farColumns: readonly number[];
  farHeaders: ReadonlyMap<string, string>;
};
const fileCells = new WeakMap<CostingWorkbookRows, FileCells>();

/** Free text of the designation, where a number is read with the unit its cell shows. */
const LABEL_COLUMNS: ReadonlySet<string> = new Set(["Dimension", "Précision", "norme"]);

function shownIn(kind: DisplayCell["kind"], field: string): boolean {
  if (kind === "reference") return field === "ID" || /^F[1-3]_ref$/.test(field);
  if (kind === "url") return /^F[1-3]_URL$/.test(field);
  return LABEL_COLUMNS.has(field);
}

/** Keep Excel display values until the office has mapped the columns. Explicit cell edits take precedence. */
export function applyWorkbookFileEdits(base: CostingWorkbookRows, edits: readonly WorkbookEdit[]): CostingWorkbookRows {
  const file = fileCells.get(base);
  const rows = applyWorkbookEdits(file?.raw ?? base, edits);
  if (!file) return rows;
  const { headerRow, found } = inspectCostingWorkbookColumns(rows);
  if (headerRow === null) return rows;
  const fields = new Map(found.map(({ column, index }) => [index, column]));
  const edited = new Set(edits.map(({ row, column }) => workbookEditKey(row, column)));
  return applyWorkbookEdits(rows, file.display.flatMap(({ row, column, text, kind }) => {
    const field = fields.get(column);
    if (row <= headerRow || !field || edited.has(workbookEditKey(row, column))) return [];
    return shownIn(kind, field) ? [{ row, column, value: text }] : [];
  }));
}

/** Original data cells as shown under the current mapping, with the original header cells intact. */
export function workbookFileOriginalRows(base: CostingWorkbookRows, edits: readonly WorkbookEdit[], headerRow: number | null) {
  if (headerRow === null) return base;
  const headerEdits = edits.filter((edit) => edit.row === headerRow);
  if (headerEdits.length === 0) return base;
  const mapped = applyWorkbookFileEdits(base, headerEdits);
  return mapped.map((row, index) => index === headerRow - 1 ? base[index] : row);
}

/**
 * The rows Excel does not show (hidden by hand, filtered out, in a collapsed group) among those that hold
 * something, numbered as the spreadsheet does. They are read like the others: the screen leaves them out of the
 * import until the office reinstates them. Empty for rows that do not come from a file.
 */
export function workbookFileHiddenRows(rows: CostingWorkbookRows): readonly number[] {
  return fileCells.get(rows)?.hiddenRows ?? [];
}

const columnLetters = (column: number) => workbookCellAddress(1, column).replace(/\d+$/, "");
const UNREAD_COLUMNS_LISTED = 6;

/**
 * The columns of the file past the 60th, which the import cannot carry, those the reader misses first, and the
 * sentence that says so: without it, « PR. FO » in column BJ reads as a missing column the office cannot point to.
 * Read against the sheet as it is mapped now: a column the office has since pointed to another header is no longer
 * missed. Null when the file has none.
 */
export function workbookFileUnreadColumns(
  rows: CostingWorkbookRows,
  inspection: Pick<CostingWorkbookColumnInspection, "headerRow" | "missingRequired" | "missingOptional">,
): {
  columns: readonly WorkbookUnreadColumn[];
  expected: boolean;
  message: string;
} | null {
  const file = fileCells.get(rows);
  if (!file || file.farColumns.length === 0) return null;
  const far = file.farColumns.map((column) => ({
    column, header: file.farHeaders.get(workbookEditKey(inspection.headerRow ?? 0, column)) ?? "",
  }));
  // The reader's own header matching, on the far headers alone: those it knows and still misses.
  const missing = new Set<string>([...inspection.missingRequired, ...inspection.missingOptional]);
  const expected = new Set(
    inspectCostingWorkbookColumns([far.map(({ header }) => header)]).found.flatMap(({ column, index }) => (missing.has(column) ? [index] : [])),
  );
  const columns = far
    .map((column, index) => ({ ...column, expected: expected.has(index) }))
    .sort((left, right) => Number(right.expected) - Number(left.expected) || left.column - right.column);
  const listed = columns.slice(0, UNREAD_COLUMNS_LISTED)
    .map(({ column, header }) => (header ? `${columnLetters(column)} · ${header.slice(0, 60)}` : columnLetters(column)))
    .join(", ");
  const others = columns.length - UNREAD_COLUMNS_LISTED;
  const more = others > 0 ? ` et ${formatCount(others)} ${others > 1 ? "autres" : "autre"}` : "";
  const limit = `la ${COSTING_WORKBOOK_MAX_CELLS}ᵉ colonne (${columnLetters(COSTING_WORKBOOK_MAX_CELLS - 1)})`;
  const move = `avant la colonne ${columnLetters(COSTING_WORKBOOK_MAX_CELLS)} dans Excel, puis choisissez à nouveau le fichier.`;
  return {
    columns,
    expected: expected.size > 0,
    message: columns.length === 1
      ? `1 colonne est au-delà de ${limit} et n’est pas lue : ${listed}. Pour la lire, déplacez-la ${move}`
      : `${formatCount(columns.length)} colonnes sont au-delà de ${limit} et ne sont pas lues : ${listed}${more}. Pour en lire une, déplacez-la ${move}`,
  };
}

/** What an error cell, or a formula without its cached value, says in the spreadsheet. */
const UNREADABLE_CELL = "#ERREUR";

/** What Excel shows for a long number in a cell too narrow or in General format (« 3.25061E+12 »): digits are lost. */
const SCIENTIFIC = /^[-+]?\d+(?:[.,]\d+)?e[-+]?\d+$/i;

/**
 * A number format without what is no text of the number: the locale tags Excel writes for a French format
 * (« [$-40C] », which SheetJS shows as « $ ») and, when `grouping` is dropped too, the commas that group thousands
 * (« 1,200 mm » would be read 1,2 mm). Quoted or escaped text, a scaling comma (« 0, ») and a currency tag
 * (« [$€-40C] ») are left as they are.
 */
function numberFormatWithout(format: string, grouping: boolean): string {
  let kept = "";
  for (let at = 0; at < format.length; at += 1) {
    const character = format[at];
    if (character === "\"" || character === "[") {
      const closing = format.indexOf(character === "[" ? "]" : "\"", at + 1);
      const end = closing < 0 ? format.length - 1 : closing;
      const section = format.slice(at, end + 1);
      if (character === "\"" || !/^\[\$-[^\]]*\]$/.test(section)) kept += section;
      at = end;
    } else if (character === "\\" || character === "_" || character === "*") {
      // The next character is text (« \, »), a space of its width (« _) ») or a filler (« * »).
      kept += format.slice(at, at + 2);
      at += 1;
    } else if (!(grouping && character === "," && /[#0?]/.test(format[at - 1] ?? "") && /[#0?]/.test(format[at + 1] ?? ""))) {
      kept += character;
    }
  }
  return kept;
}

const formatCount = (value: number) => value.toLocaleString("fr-FR");
const formatMegabytes = (bytes: number) =>
  (bytes / (1024 * 1024)).toLocaleString("fr-FR", { maximumFractionDigits: 1 });

/** The text sent for an error cell or a formula without its value; null for any other cell. */
function errorText(cell: XlsxCell | undefined): string | null {
  if (!cell) return null;
  const uncachedFormula = cell.t === "z" && (typeof cell.f === "string" || typeof cell.F === "string");
  if (cell.t !== "e" && !uncachedFormula) return null;
  const shown = cell.t === "e" && typeof cell.w === "string" ? cell.w.trim() : "";
  return (shown || UNREADABLE_CELL).slice(0, COSTING_WORKBOOK_MAX_TEXT);
}

function holdsValue(cell: XlsxCell | undefined): boolean {
  if (!cell || cell.t === "e" || cell.t === "z") return false;
  const value = cell.v;
  if (value === null || value === undefined) return false;
  return typeof value !== "string" || value.trim() !== "";
}

function contractCell(value: unknown): CostingWorkbookCell {
  if (typeof value === "string") return value.slice(0, COSTING_WORKBOOK_MAX_TEXT);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return null;
}

function contractRow(values: readonly unknown[]): CostingWorkbookCell[] {
  // Array.from, not map: a cell SheetJS skips leaves a hole, which must become null.
  const row = Array.from(values.slice(0, COSTING_WORKBOOK_MAX_CELLS), contractCell);
  let length = row.length;
  while (length > 0 && row[length - 1] === null) length -= 1;
  row.length = length;
  return row;
}

/** The sheet by its name; a sheet renamed with other capitals (« ALL_DATA ») is the same sheet for Excel. */
function sheetName(names: readonly string[]): string | null {
  if (names.includes(COSTING_WORKBOOK_SHEET)) return COSTING_WORKBOOK_SHEET;
  const wanted = COSTING_WORKBOOK_SHEET.toLocaleLowerCase("fr-FR");
  return names.find((name) => name.trim().toLocaleLowerCase("fr-FR") === wanted) ?? null;
}

export async function readCostingWorkbookFile(input: ArrayBuffer): Promise<CostingWorkbookRows> {
  const xlsx = await import("xlsx");
  const bytes = new Uint8Array(input);
  let name: string | null;
  let sheet: import("xlsx").WorkSheet | undefined;
  try {
    // The workbook holds other heavy sheets: list the names first, then parse « All_data » alone.
    name = sheetName(xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames);
    // Stubs keep the formulas saved without their value, which SheetJS drops otherwise. The styles carry the rows
    // Excel hides, the number formats tell a zero-padded code from a number shown with separators.
    sheet = name
      ? xlsx.read(bytes, { type: "array", sheets: name, sheetStubs: true, cellStyles: true, cellNF: true }).Sheets[name]
      : undefined;
  } catch {
    throw new CostingWorkbookFileError("Ce fichier n’a pas pu être lu comme un classeur Excel.");
  }
  if (!name || !sheet) {
    throw new CostingWorkbookFileError(
      `Ce classeur n’a pas d’onglet « ${COSTING_WORKBOOK_SHEET} ». Choisissez le classeur de chiffrage.`,
    );
  }

  let lastRow = -1;
  let lastColumn = -1;
  const display: DisplayCell[] = [];
  const errors: Array<{ r: number; c: number; text: string }> = [];
  const farColumns = new Set<number>();
  const farHeaders = new Map<string, string>();
  const numberFormats = new Map<string, { code: string; label: string }>();
  for (const address of Object.keys(sheet)) {
    if (address.startsWith("!")) continue;
    const cell = sheet[address] as XlsxCell;
    const error = errorText(cell);
    const target = cell.l?.Target;
    const url = target && /^https?:\/\//i.test(target) && target.length <= COSTING_WORKBOOK_MAX_TEXT ? target : null;
    if (error === null && !url && !holdsValue(cell)) continue;
    const { r, c } = xlsx.utils.decode_cell(address);
    if (c >= COSTING_WORKBOOK_MAX_CELLS) {
      farColumns.add(c);
      if (r < HEADER_SEARCH_ROWS && holdsValue(cell)) farHeaders.set(workbookEditKey(r + 1, c), String(cell.v).trim());
      continue;
    }
    if (error !== null) errors.push({ r, c, text: error });
    if (cell.t === "n" && typeof cell.v === "number") {
      const raw = String(cell.v);
      const value = cell.v;
      const format = typeof cell.z === "string" ? cell.z : undefined;
      let shows = format === undefined ? undefined : numberFormats.get(format);
      if (format !== undefined && !shows) {
        shows = { code: numberFormatWithout(format, false), label: numberFormatWithout(format, true) };
        numberFormats.set(format, shows);
      }
      // What the cell shows: SheetJS's text, or the number under the format once a locale tag or a separator is out.
      const shownAs = (wanted: string | undefined) => {
        if (wanted === format) return typeof cell.w === "string" ? cell.w.trim().slice(0, COSTING_WORKBOOK_MAX_TEXT) : "";
        try {
          return String(xlsx.SSF.format(wanted ?? "General", value)).trim().slice(0, COSTING_WORKBOOK_MAX_TEXT);
        } catch {
          return "";
        }
      };
      // As a code: its digits, with the zeros of a zero-padded format and without the separators of a number format.
      const code = workbookNumericReferenceText(value, shows?.code, shownAs(shows?.code) || undefined);
      if (code !== raw && !SCIENTIFIC.test(code)) display.push({ row: r + 1, column: c, text: code, kind: "reference" });
      // As a size: what the cell shows when its format adds text to the number (« 40 mm », « DN 25 », « 1/2" »),
      // never with the separator of a format that groups thousands: « 1,200 mm » would be read 1,2 mm.
      const label = shownAs(shows?.label);
      if (label !== raw && !SCIENTIFIC.test(label) && /[^\d\s.,+-]/.test(label)) {
        display.push({ row: r + 1, column: c, text: label, kind: "label" });
      }
    }
    if (url) display.push({ row: r + 1, column: c, text: url, kind: "url" });
    lastRow = Math.max(lastRow, r);
    lastColumn = Math.max(lastColumn, c);
  }
  if (lastRow < 0) {
    throw new CostingWorkbookFileError(`L’onglet « ${COSTING_WORKBOOK_SHEET} » de ce classeur est vide.`);
  }
  if (lastRow + 1 > COSTING_WORKBOOK_MAX_ROWS) {
    throw new CostingWorkbookFileError(
      `L’onglet « ${COSTING_WORKBOOK_SHEET} » compte ${formatCount(lastRow + 1)} lignes : l’import en accepte ${formatCount(COSTING_WORKBOOK_MAX_ROWS)} au plus.`,
    );
  }

  const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: true,
    defval: null,
    range: { s: { r: 0, c: 0 }, e: { r: lastRow, c: lastColumn } },
  });
  const contractRows = rows.map(contractRow);
  for (const { r, c, text } of errors) {
    const values = contractRows[r];
    while (values.length < c) values.push(null);
    values[c] = text;
  }
  const rowProperties = (sheet["!rows"] ?? []) as ReadonlyArray<{ hidden?: boolean } | undefined>;
  const hiddenRows = contractRows.flatMap((cells, index) => (cells.length > 0 && rowProperties[index]?.hidden ? [index + 1] : []));
  const file: FileCells = {
    raw: contractRows, display, hiddenRows, farColumns: [...farColumns].sort((left, right) => left - right), farHeaders,
  };
  fileCells.set(contractRows, file);
  const projected = applyWorkbookFileEdits(contractRows, []);
  fileCells.set(projected, file);

  return projected;
}

const saysSomething = (value: CostingWorkbookCell | undefined) => value !== null && value !== undefined && String(value).trim() !== "";

/**
 * The rows without what the server does not read: under the header row, the cells of the columns the reader knows.
 * The remarks and labour columns of a long sheet would otherwise fill the body. The server reads these rows exactly
 * as it would the whole sheet: the header row and what is above it are kept, and so is a row that says something
 * in the other columns only, which the reader reports. A sheet without its required columns is sent as it is.
 */
function readColumnsOnly(rows: CostingWorkbookRows): CostingWorkbookRows {
  const { headerRow, found, missingRequired } = inspectCostingWorkbookColumns(rows);
  if (headerRow === null || missingRequired.length > 0) return rows;
  return rows.map((cells, index) => {
    if (index < headerRow || cells.length === 0) return cells;
    const kept: CostingWorkbookCell[] = [];
    let said = false;
    for (const { index: column } of found) {
      const value = cells[column] ?? null;
      if (value === null) continue;
      while (kept.length < column) kept.push(null);
      kept[column] = value;
      said ||= saysSomething(value);
    }
    if (said) return kept;
    return cells.some(saysSomething) ? cells : [];
  });
}

/**
 * The JSON body of a preview (`confirm: false`) or of the import, refused before any request when too heavy.
 * `extra` carries what one of the two imports adds to the rows: the preview's fingerprint for the supplier
 * references, the supply types chosen in the screen for the drafts, the file's name. A key left undefined is
 * not sent.
 */
export function costingWorkbookImportBody(
  rows: CostingWorkbookRows,
  confirm: boolean,
  extra: {
    preview_token?: string;
    selected_rows?: readonly number[];
    expected_tenant_id?: string;
    supply_type_families?: Array<{ family_code: string; supply_type_id: string }>;
    supply_types?: Record<string, string>;
    supply_type_rows?: Array<{ row: number; supply_type_id: string }>;
    source_name?: string;
  } = {},
): string {
  const body = JSON.stringify({ rows: readColumnsOnly(rows), confirm, ...extra });
  const size = new TextEncoder().encode(body).length;
  if (size > COSTING_WORKBOOK_MAX_BODY_BYTES) {
    throw new CostingWorkbookFileError(
      `L’onglet « ${COSTING_WORKBOOK_SHEET} » est trop lourd pour être envoyé (${formatMegabytes(size)} Mo, ${formatMegabytes(COSTING_WORKBOOK_MAX_BODY_BYTES)} Mo au plus). ${COSTING_WORKBOOK_TOO_HEAVY_WAY_OUT}`,
    );
  }
  return body;
}
