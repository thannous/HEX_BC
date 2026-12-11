import { errorText } from "@/lib/catalogue/costing-workbook-file";
import { workbookNumericReferenceText } from "@/lib/spreadsheet-number-format";
import {
  cellText,
  hasLegacyArticleHeaders,
  headersOf,
  MERGEONE_COLUMNS,
  MERGEONE_DATA_SHEETS,
  MERGEONE_SHEETS,
  MERGEONE_WORKBOOK_MAX_ROWS,
  MERGEONE_WORKBOOK_VERSION,
  parseWorkbookDate,
  type MergeOneDataSheetKey,
  type WorkbookCellValue,
} from "@/lib/catalogue/mergeone-workbook-format";

/**
 * Recognises a MergeOne workbook by its sheets and headers, and returns the raw cells of its data rows. Nothing is
 * guessed: an unknown sheet, a missing or unknown column, or columns out of order refuse the file, naming what is
 * wrong. A data sheet may be absent or empty (an import may fill one sheet only). The values themselves are read
 * by the server (mergeone-workbook-plan.ts), which reports each row's errors in the preview.
 *
 * A workbook of the « modèle produits et tarifs » (versions 1.0 to 3.0, sheet « Mode d'emploi ») is recognised as
 * such: the caller reads it with product-price-template.ts, as before.
 */

/** A cell sent to the server: dates already as `YYYY-MM-DD`. */
export type MergeOneRawCell = string | number | boolean | null;
export type MergeOneRawRow = { row: number; cells: MergeOneRawCell[] };
export type MergeOneRawSheets = Record<MergeOneDataSheetKey, MergeOneRawRow[]>;

export type MergeOneReadIssue = {
  sheet: string | null;
  row: number | null;
  code:
    | "NOT_A_MERGEONE_WORKBOOK"
    | "VERSION_UNSUPPORTED"
    | "UNKNOWN_SHEETS"
    | "INVALID_HEADERS"
    | "TOO_MANY_ROWS"
    | "NO_ROWS";
  message: string;
};

export type MergeOneReadResult =
  | { format: "legacy-template" }
  | { format: "mergeone"; version: string; sheets: MergeOneRawSheets; headers: Record<MergeOneDataSheetKey, string[]>; present: MergeOneDataSheetKey[]; issues: MergeOneReadIssue[] }
  | { format: "unknown"; issues: MergeOneReadIssue[] };

const LEGACY_INSTRUCTIONS_SHEET = "Mode d'emploi";

type XlsxModule = typeof import("xlsx");
type XlsxWorkSheet = import("xlsx").WorkSheet;

/**
 * The sheet's rows. An error cell (#N/A) or a formula saved without its value comes as its text, never as a blank:
 * the server then refuses an hour or a cost « #N/A » instead of reading 0 and erasing the value in place.
 */
function sheetRows(
  sheet: XlsxWorkSheet,
  xlsx: XlsxModule,
  formats: { sheet: XlsxWorkSheet | undefined; key: MergeOneDataSheetKey | null; date1904: boolean },
): WorkbookCellValue[][] {
  const rows = xlsx.utils.sheet_to_json<WorkbookCellValue[]>(sheet, {
    header: 1,
    defval: null,
    raw: true,
    blankrows: true,
    // A date cell comes back as midnight UTC of its day (see product-price-template.ts).
    UTC: true,
  });
  const reference = typeof sheet["!ref"] === "string" ? xlsx.utils.decode_range(sheet["!ref"]) : null;
  // A code typed as a number keeps what the cell shows: 42 formatted « 000000 » is the reference « 000042 ».
  const header = (rows[0] ?? []).map((cell) => cellText(cell));
  const { key, date1904 } = formats;
  const textColumns = new Set(key ? MERGEONE_COLUMNS[key].flatMap((definition) => {
    const index = header.indexOf(definition.header);
    return definition.kind === "text" && index >= 0 ? [index] : [];
  }) : []);
  for (const address of Object.keys(textColumns.size > 0 ? formats.sheet ?? {} : {})) {
    const cell = formats.sheet?.[address];
    if (!address.startsWith("!") && reference && cell?.t === "n" && typeof cell.v === "number" && typeof cell.z === "string") {
      const { r, c } = xlsx.utils.decode_cell(address);
      const row = rows[r - reference.s.r];
      if (r > reference.s.r && row && textColumns.has(c - reference.s.c)) {
        const value = cell.v;
        const code = workbookNumericReferenceText(value, cell.z, (format) => String(xlsx.SSF.format(format, value, { date1904 })),
          typeof cell.w === "string" ? cell.w : undefined);
        if (code !== String(value)) row[c - reference.s.c] = code;
      }
    }
  }
  for (const address of Object.keys(sheet)) {
    if (address.startsWith("!") || !reference) continue;
    const text = errorText(sheet[address]);
    if (text === null) continue;
    const { r, c } = xlsx.utils.decode_cell(address);
    const row = rows[r - reference.s.r];
    if (!row) continue;
    while (row.length < c - reference.s.c) row.push(null);
    row[c - reference.s.c] = text;
  }
  return rows;
}

function rawCell(value: WorkbookCellValue, isDate: boolean): MergeOneRawCell {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) {
    const parsed = parseWorkbookDate(value);
    return parsed.ok ? parsed.value : null;
  }
  if (isDate && typeof value === "number") {
    const parsed = parseWorkbookDate(value);
    return parsed.ok && parsed.value ? parsed.value : value;
  }
  if (typeof value === "string") return value;
  return value;
}

export function describeHeaderMismatch(sheetName: string, found: readonly string[], expected: readonly string[]): string | null {
  const exact = found.length === expected.length && expected.every((header, index) => found[index] === header);
  if (exact) return null;
  const missing = expected.filter((header) => !found.includes(header));
  const unknown = found.filter((header) => header !== "" && !expected.includes(header));
  const parts = [
    missing.length > 0 ? `colonnes manquantes : ${missing.join(", ")}` : null,
    unknown.length > 0 ? `colonnes inconnues : ${unknown.join(", ")}` : null,
    missing.length === 0 && unknown.length === 0 ? "colonnes dans un autre ordre ou en double" : null,
  ].filter(Boolean);
  return `Feuille « ${sheetName} » : ${parts.join(" ; ")}. Les en-têtes doivent être exactement, dans cet ordre : ${expected.join(", ")}.`;
}

export async function readMergeOneWorkbook(input: ArrayBuffer): Promise<MergeOneReadResult> {
  const xlsx = await import("xlsx");
  // Stubs keep the formulas saved without their value, which SheetJS drops otherwise.
  const bytes = new Uint8Array(input);
  const workbook = xlsx.read(bytes, { type: "array", cellDates: true, sheetStubs: true });
  // The number formats say which codes are padded with zeros. Read apart: they change how SheetJS reads other cells.
  const keys = new Map(MERGEONE_DATA_SHEETS.map((key) => [MERGEONE_SHEETS[key] as string, key]));
  const dataSheets = workbook.SheetNames.filter((name) => keys.has(name));
  const formats = dataSheets.length > 0 ? xlsx.read(bytes, { type: "array", sheets: dataSheets, cellNF: true }) : null;
  const date1904 = Boolean(workbook.Workbook?.WBProps?.date1904);
  return readMergeOneSheets(workbook.SheetNames, (name) =>
    sheetRows(workbook.Sheets[name], xlsx, { sheet: formats?.Sheets[name], key: keys.get(name) ?? null, date1904 }));
}

/** The recognition itself, on the sheets' rows (tested without a file). */
export function readMergeOneSheets(
  sheetNames: readonly string[],
  rowsOf: (sheetName: string) => WorkbookCellValue[][],
): MergeOneReadResult {
  const readme = sheetNames.includes(MERGEONE_SHEETS.readme) ? rowsOf(MERGEONE_SHEETS.readme) : null;
  if (!readme) {
    if (sheetNames.includes(LEGACY_INSTRUCTIONS_SHEET)) return { format: "legacy-template" };
    return {
      format: "unknown",
      issues: [{
        sheet: null, row: null, code: "NOT_A_MERGEONE_WORKBOOK",
        message: `Ce fichier n’est pas un classeur MergeOne : la feuille « ${MERGEONE_SHEETS.readme} » est absente. Partez du modèle vide ou d’un export MergeOne.`,
      }],
    };
  }

  const version = cellText(readme[1]?.[1]);
  const issues: MergeOneReadIssue[] = [];
  if (version.split(".")[0] !== MERGEONE_WORKBOOK_VERSION.split(".")[0]) {
    return {
      format: "unknown",
      issues: [{
        sheet: MERGEONE_SHEETS.readme, row: 2, code: "VERSION_UNSUPPORTED",
        message: `Version du classeur non prise en charge : ${version || "absente"} (cellule B2 de « ${MERGEONE_SHEETS.readme} »). Version attendue : ${MERGEONE_WORKBOOK_VERSION}.`,
      }],
    };
  }

  const known = new Set<string>(Object.values(MERGEONE_SHEETS));
  const unknownSheets = sheetNames.filter((name) => !known.has(name));
  if (unknownSheets.length > 0) {
    issues.push({
      sheet: null, row: null, code: "UNKNOWN_SHEETS",
      message: `Feuilles inconnues : ${unknownSheets.map((name) => `« ${name} »`).join(", ")}. Supprimez-les ou rendez-leur leur nom d’origine (${MERGEONE_DATA_SHEETS.map((key) => `« ${MERGEONE_SHEETS[key]} »`).join(", ")}).`,
    });
  }

  const sheets: MergeOneRawSheets = { articles: [], tariffs: [], kits: [], kitLines: [] };
  const headers: Record<MergeOneDataSheetKey, string[]> = { articles: [], tariffs: [], kits: [], kitLines: [] };
  const present: MergeOneDataSheetKey[] = [];
  for (const key of MERGEONE_DATA_SHEETS) {
    const name = MERGEONE_SHEETS[key];
    if (!sheetNames.includes(name)) continue;
    present.push(key);
    const rows = rowsOf(name);
    const found = (rows[0] ?? []).map((cell) => cellText(cell));
    while (found.length > 0 && found.at(-1) === "") found.pop();
    const mismatch = key === "articles" && hasLegacyArticleHeaders(found) ? null : describeHeaderMismatch(name, found, headersOf(key));
    if (mismatch) {
      issues.push({ sheet: name, row: 1, code: "INVALID_HEADERS", message: mismatch });
      continue;
    }
    headers[key] = found;
    const dateColumns = new Set(MERGEONE_COLUMNS[key].flatMap((definition, index) => definition.kind === "date" ? [index] : []));
    const dataRows: MergeOneRawRow[] = [];
    rows.slice(1).forEach((cells, index) => {
      const values = found.map((_, column) => rawCell(cells[column], dateColumns.has(column)));
      if (values.every((value) => value === null || (typeof value === "string" && value.trim() === ""))) return;
      dataRows.push({ row: index + 2, cells: values });
    });
    if (dataRows.length > MERGEONE_WORKBOOK_MAX_ROWS) {
      issues.push({
        sheet: name, row: null, code: "TOO_MANY_ROWS",
        message: `Feuille « ${name} » : ${dataRows.length.toLocaleString("fr-FR")} lignes, au-delà des ${MERGEONE_WORKBOOK_MAX_ROWS.toLocaleString("fr-FR")} acceptées par import. Répartissez-les en plusieurs fichiers.`,
      });
      continue;
    }
    sheets[key] = dataRows;
  }

  if (issues.length === 0 && MERGEONE_DATA_SHEETS.every((key) => sheets[key].length === 0)) {
    issues.push({ sheet: null, row: null, code: "NO_ROWS", message: "Le classeur ne contient aucune ligne à importer." });
  }
  return { format: "mergeone", version, sheets, headers, present, issues };
}
