import {
  COSTING_WORKBOOK_SHEET,
  costingWorkbookHeaderName,
  HEADER_SEARCH_ROWS,
  hasCostingWorkbookShape,
  inspectCostingWorkbookColumns,
  recogniseCostingWorkbookColumns,
  type CostingWorkbookColumnInspection,
  type CostingWorkbookCompetingHeaders,
  type CostingWorkbookRecognisedColumn,
} from "@/lib/catalogue/costing-workbook";
import { applyWorkbookEdits, workbookCellAddress, workbookEditKey, type WorkbookEdit } from "@/lib/catalogue/costing-workbook-edits";
import {
  COSTING_WORKBOOK_MAX_BODY_BYTES,
  COSTING_WORKBOOK_MAX_ROWS,
  type CostingWorkbookImportInput,
} from "@/lib/catalogue/costing-workbook-contract";
import { numberFormatWithout, SCIENTIFIC_NUMBER, workbookNumericReferenceText } from "@/lib/spreadsheet-number-format";

/**
 * Reads one sheet of a workbook of articles in the browser (TI-690, lot 1), into the rows
 * POST /api/catalogue/workbook-import expects: SheetJS `sheet_to_json(ws, { header: 1, raw: true, defval:
 * null })`, within the contract's limits. SheetJS is loaded only when a file is chosen.
 *
 * The sheet read is « All_data » when the workbook has it (the costing workbook, read as it always was), else the
 * only visible sheet, else the visible sheet whose headers are recognised best; the office can then read another
 * visible sheet (`workbookFileSheet`). Hidden sheets are neither read nor offered.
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
/** The sheet the rows come from, and the sheets of the file the office can read instead (the one read included). */
export type WorkbookFileSheet = { name: string; names: readonly string[] };
type FileCells = {
  raw: CostingWorkbookRows;
  display: DisplayCell[];
  hiddenRows: readonly number[];
  /** The columns past the 60th that hold something, in sheet order, and what the rows searched for a header say there. */
  farColumns: readonly number[];
  farHeaders: ReadonlyMap<string, string>;
};
const fileCells = new WeakMap<CostingWorkbookRows, FileCells>();
/** Where rows come from: the rows read from a file, and those rows with their original header cells. */
const fileSheets = new WeakMap<CostingWorkbookRows, WorkbookFileSheet>();

/** Free text of the designation, where a number is read with the unit its cell shows. */
const LABEL_COLUMNS: ReadonlySet<string> = new Set(["Dimension", "Précision", "norme"]);

function shownIn(kind: DisplayCell["kind"], field: string): boolean {
  if (kind === "reference") return field === "ID" || /^F[1-3]_ref$/.test(field);
  if (kind === "url") return /^F[1-3]_URL$/.test(field);
  return LABEL_COLUMNS.has(field);
}

/**
 * The rows below the header row whose reference and designation cells say what the file's header row says for those
 * two columns, as the reader compares headers (accents, case, spaces and punctuation aside: « Code int. » is
 * « Code int »), whatever their other cells say: the header row repeated at a page break, even with « Prix HT 2026 »
 * for « Prix HT » or a note beside it. A header the office renames is renamed on them too, so that the reader knows
 * them for headers (lots 4b and 6). An empty reference or designation header finds none.
 */
function repeatedHeaderRows(rows: CostingWorkbookRows, headerRow: number, found: CostingWorkbookColumnInspection["found"]): number[] {
  const positions = (["ID", "Caractéristique"] as const).map((column) => found.find((entry) => entry.column === column)?.index);
  const header = rows[headerRow - 1] ?? [];
  if (positions.some((position) => position === undefined || costingWorkbookHeaderName(header[position]) === "")) return [];
  const columns = positions as number[];
  return rows.flatMap((cells, index) => {
    if (index < headerRow) return [];
    return columns.every((position) => costingWorkbookHeaderName(cells[position]) === costingWorkbookHeaderName(header[position])) ? [index + 1] : [];
  });
}

/**
 * The rows of a file under one mapping before the office's corrections: the cells shown as Excel displays them in the
 * columns the reader reads (`shownIn`), and a renamed header renamed on its repeats lower down. Kept for the last
 * mapping of each file: a correction that leaves the header row as it was copies only the rows it corrects.
 */
const projections = new WeakMap<CostingWorkbookRows, { key: string; rows: CostingWorkbookRows }>();

function projectedRows(
  raw: CostingWorkbookRows,
  display: readonly DisplayCell[],
  headerRow: number,
  found: CostingWorkbookColumnInspection["found"],
  renames: readonly WorkbookEdit[],
): CostingWorkbookRows {
  if (display.length === 0 && renames.length === 0) return raw;
  const key = JSON.stringify([headerRow, found, renames]);
  const known = projections.get(raw);
  if (known?.key === key) return known.rows;
  const fields = new Map(found.map(({ column, index }) => [index, column]));
  const repeated = renames.length > 0 ? repeatedHeaderRows(raw, headerRow, found) : [];
  const rows = applyWorkbookEdits(raw, [
    ...display.flatMap(({ row, column, text, kind }) => {
      const field = fields.get(column);
      if (row <= headerRow || !field) return [];
      return shownIn(kind, field) ? [{ row, column, value: text }] : [];
    }),
    ...repeated.flatMap((row) => renames.map(({ column, value }) => ({ row, column, value }))),
  ]);
  projections.set(raw, { key, rows });
  return rows;
}

/**
 * Keep Excel display values until the office has mapped the columns. Explicit cell edits take precedence: they are
 * applied last, over the file's rows as shown under the mapping they give (`projectedRows`). A row no edit touches is
 * the same array from one correction to the next.
 */
export function applyWorkbookFileEdits(base: CostingWorkbookRows, edits: readonly WorkbookEdit[]): CostingWorkbookRows {
  const file = fileCells.get(base);
  const raw = file?.raw ?? base;
  const rows = applyWorkbookEdits(raw, edits);
  if (!file && edits.length === 0) return rows;
  const { headerRow, found } = inspectCostingWorkbookColumns(rows);
  if (headerRow === null) return rows;
  const projected = projectedRows(raw, file?.display ?? [], headerRow, found, edits.filter(({ row }) => row === headerRow));
  return projected === raw ? rows : applyWorkbookEdits(projected, edits);
}

/** The last original rows of each file, by the header row and its corrections they were drawn for. */
const originals = new WeakMap<CostingWorkbookRows, { key: string; rows: CostingWorkbookRows }>();

/** Original data cells as shown under the current mapping, with the original header cells intact. */
export function workbookFileOriginalRows(base: CostingWorkbookRows, edits: readonly WorkbookEdit[], headerRow: number | null) {
  if (headerRow === null) return base;
  const headerEdits = edits.filter((edit) => edit.row === headerRow);
  if (headerEdits.length === 0) return base;
  const key = JSON.stringify([headerRow, headerEdits]);
  const known = originals.get(base);
  if (known?.key === key) return known.rows;
  const mapped = applyWorkbookFileEdits(base, headerEdits);
  // The header row and its repeats keep the file's own headers.
  const raw = fileCells.get(base)?.raw ?? base;
  const { found } = inspectCostingWorkbookColumns(applyWorkbookEdits(raw, headerEdits));
  const repeated = new Set(repeatedHeaderRows(raw, headerRow, found));
  const original = mapped.map((row, index) => index === headerRow - 1 || repeated.has(index + 1) ? base[index] : row);
  const sheet = fileSheets.get(base);
  if (sheet) fileSheets.set(original, sheet);
  originals.set(base, { key, rows: original });
  return original;
}

/** The sheet read and those offered; null for rows that do not come from a file. */
export function workbookFileSheet(rows: CostingWorkbookRows): WorkbookFileSheet | null {
  return fileSheets.get(rows) ?? null;
}

/** Whether rows read from a file have the costing workbook's shape (`hasCostingWorkbookShape`); false for other rows. */
export function workbookFileCostingShape(rows: CostingWorkbookRows): boolean {
  const sheet = fileSheets.get(rows);
  return sheet !== undefined && hasCostingWorkbookShape(rows, sheet.name);
}

/**
 * The usual headers of a list read as their column when the file is loaded (`recogniseCostingWorkbookColumns`),
 * and the corrections that do it: each renames one header cell in the rows the screen holds, as the columns panel
 * does, so the office undoes or changes them there and the server is sent the columns' own names. Nothing is read
 * this way on a sheet of the costing workbook's shape: its office points a renamed header itself, as before.
 */
export function workbookFileRecognisedColumns(rows: CostingWorkbookRows): {
  columns: CostingWorkbookRecognisedColumn[];
  edits: WorkbookEdit[];
  undecided: CostingWorkbookCompetingHeaders[];
} {
  const none = { columns: [], edits: [], undecided: [] };
  if (workbookFileCostingShape(rows)) return none;
  const { headerRow, columns, undecided } = recogniseCostingWorkbookColumns(rows);
  if (headerRow === null) return none;
  return { columns, edits: columns.map(({ column, index }) => ({ row: headerRow, column: index, value: column })), undecided };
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

const formatCount = (value: number) => value.toLocaleString("fr-FR");
const formatMegabytes = (bytes: number) =>
  (bytes / (1024 * 1024)).toLocaleString("fr-FR", { maximumFractionDigits: 1 });

/** The text sent for an error cell or a formula without its value; null for any other cell. */
export function errorText(cell: XlsxCell | undefined): string | null {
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

type Xlsx = typeof import("xlsx");

/** The signature of a compound file (CFB): an encrypted workbook, or the old binary .xls. */
const COMPOUND_FILE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

/**
 * The sheet to read in a workbook that is not the costing workbook, and those the office can read instead: its
 * visible sheets, in the workbook's order. Without a wanted sheet: the only one, else the one whose first rows
 * give the most of a list's columns (a reference and a designation first), else the first that holds something.
 */
function chooseSheet(xlsx: Xlsx, bytes: Uint8Array, wanted: string | undefined): WorkbookFileSheet {
  // Every sheet's first rows, which is where headers are searched, and whether Excel shows the sheet.
  const book = xlsx.read(bytes, { type: "array", sheetRows: HEADER_SEARCH_ROWS });
  const names = book.SheetNames.filter((_, index) => !book.Workbook?.Sheets?.[index]?.Hidden);
  if (wanted !== undefined) {
    if (!names.includes(wanted)) throw new CostingWorkbookFileError(`Ce classeur n’a pas d’onglet visible « ${wanted} ».`);
    return { name: wanted, names };
  }
  if (names.length === 0) throw new CostingWorkbookFileError("Ce classeur n’a aucun onglet visible.");
  let best: { name: string; missing: number; named: number; filled: boolean } | null = null;
  for (const name of names) {
    const sheet = book.Sheets[name];
    const reference = typeof sheet?.["!ref"] === "string" ? sheet["!ref"] : null;
    const first = sheet && reference
      ? xlsx.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1, raw: true, defval: null, range: { s: { r: 0, c: 0 }, e: xlsx.utils.decode_range(reference).e },
      }).map(contractRow)
      : [];
    // The sheet as it would be read once its usual headers are taken for their columns.
    const { found, missingRequired } = inspectCostingWorkbookColumns(
      applyWorkbookEdits(first, workbookFileRecognisedColumns(first).edits),
    );
    const candidate = { name, missing: missingRequired.length, named: found.length, filled: first.some((cells) => cells.length > 0) };
    if (!best
      || candidate.missing < best.missing
      || (candidate.missing === best.missing && candidate.named > best.named)
      || (candidate.missing === best.missing && candidate.named === best.named && candidate.filled && !best.filled)) {
      best = candidate;
    }
  }
  return { name: best?.name ?? names[0], names };
}

/**
 * `wanted` is a sheet the office chose among those offered (`workbookFileSheet`); without it the sheet is chosen
 * as said above.
 */
export async function readCostingWorkbookFile(input: ArrayBuffer, wanted?: string): Promise<CostingWorkbookRows> {
  const xlsx = await import("xlsx");
  const bytes = new Uint8Array(input);
  // A workbook protected by a password, or saved as an old .xls, is a compound file: say what to do with it.
  if (COMPOUND_FILE.every((byte, index) => bytes[index] === byte)) {
    throw new CostingWorkbookFileError(
      "Ce classeur est protégé par un mot de passe ou enregistré dans l’ancien format Excel (.xls). "
        + "Enregistrez-le sans mot de passe au format .xlsx, puis choisissez-le de nouveau.",
    );
  }
  // An .xlsx or .xlsm file is a ZIP archive. SheetJS reads any other text as a sheet of its own (a PDF, a CSV):
  // without a sheet's name to look for, such a file would be read as a list of articles.
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new CostingWorkbookFileError("Ce fichier n’a pas pu être lu comme un classeur Excel.");
  let chosen: WorkbookFileSheet;
  let sheet: import("xlsx").WorkSheet | undefined;
  let date1904 = false;
  try {
    // The costing workbook holds other heavy sheets: list the names first, then parse « All_data » alone. Its
    // other sheets are neither parsed nor offered.
    const costing = sheetName(xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames);
    chosen = costing !== null && (wanted === undefined || wanted === costing)
      ? { name: costing, names: [costing] } : chooseSheet(xlsx, bytes, wanted);
    // Stubs keep the formulas saved without their value, which SheetJS drops otherwise. The styles carry the rows
    // Excel hides, the number formats tell a zero-padded code from a number shown with separators.
    const book = xlsx.read(bytes, { type: "array", sheets: chosen.name, sheetStubs: true, cellStyles: true, cellNF: true });
    sheet = book.Sheets[chosen.name];
    date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  } catch (failure) {
    if (failure instanceof CostingWorkbookFileError) throw failure;
    throw new CostingWorkbookFileError("Ce fichier n’a pas pu être lu comme un classeur Excel.");
  }
  const { name } = chosen;
  if (!sheet) throw new CostingWorkbookFileError(`L’onglet « ${name} » de ce classeur n’a pas pu être lu.`);

  let lastRow = -1;
  let lastColumn = -1;
  const display: DisplayCell[] = [];
  const errors: Array<{ r: number; c: number; text: string }> = [];
  const farColumns = new Set<number>();
  const farHeaders = new Map<string, string>();
  const numberFormats = new Map<string, string>();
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
      let label = format === undefined ? undefined : numberFormats.get(format);
      if (format !== undefined && label === undefined) {
        label = numberFormatWithout(format, { grouping: true });
        numberFormats.set(format, label);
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
      const code = workbookNumericReferenceText(value, format, (wanted) => String(xlsx.SSF.format(wanted, value, { date1904 })), shownAs(format))
        .slice(0, COSTING_WORKBOOK_MAX_TEXT);
      if (code !== raw) display.push({ row: r + 1, column: c, text: code, kind: "reference" });
      // As a size: what the cell shows when its format adds text to the number (« 40 mm », « DN 25 », « 1/2" »),
      // never with the separator of a format that groups thousands: « 1,200 mm » would be read 1,2 mm.
      const shownLabel = shownAs(label);
      if (shownLabel !== raw && !SCIENTIFIC_NUMBER.test(shownLabel) && /[^\d\s.,+-]/.test(shownLabel)) {
        display.push({ row: r + 1, column: c, text: shownLabel, kind: "label" });
      }
    }
    if (url) display.push({ row: r + 1, column: c, text: url, kind: "url" });
    lastRow = Math.max(lastRow, r);
    lastColumn = Math.max(lastColumn, c);
  }
  if (lastRow < 0) {
    throw new CostingWorkbookFileError(`L’onglet « ${name} » de ce classeur est vide.`);
  }
  if (lastRow + 1 > COSTING_WORKBOOK_MAX_ROWS) {
    throw new CostingWorkbookFileError(
      `L’onglet « ${name} » compte ${formatCount(lastRow + 1)} lignes : l’import en accepte ${formatCount(COSTING_WORKBOOK_MAX_ROWS)} au plus.`,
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
  fileSheets.set(contractRows, chosen);
  fileSheets.set(projected, chosen);

  return projected;
}

const saysSomething = (value: CostingWorkbookCell | undefined) => value !== null && value !== undefined && String(value).trim() !== "";

/**
 * The rows without what the server does not read: under the header row, the cells of the columns the reader knows.
 * The remarks and quantity columns of a long sheet would otherwise fill the body. The server reads these rows exactly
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
 * not sent. `sheet` names the sheet the rows were read from, for the refusal.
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
    layout?: "costing" | "list";
  } = {},
  sheet: string = COSTING_WORKBOOK_SHEET,
): string {
  const body = JSON.stringify({ rows: readColumnsOnly(rows), confirm, ...extra });
  const size = new TextEncoder().encode(body).length;
  if (size > COSTING_WORKBOOK_MAX_BODY_BYTES) {
    throw new CostingWorkbookFileError(
      `L’onglet « ${sheet} » est trop lourd pour être envoyé (${formatMegabytes(size)} Mo, ${formatMegabytes(COSTING_WORKBOOK_MAX_BODY_BYTES)} Mo au plus). ${COSTING_WORKBOOK_TOO_HEAVY_WAY_OUT}`,
    );
  }
  return body;
}
