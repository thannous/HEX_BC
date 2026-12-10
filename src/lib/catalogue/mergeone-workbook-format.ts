import { isValidDateOnly } from "@/lib/date-only";

/**
 * The MergeOne workbook (« classeur MergeOne », template 4.0): the official Excel format of the catalogue, read and
 * written by MergeOne. It extends the « modèle produits et tarifs » (versions 1.0 to 3.0, still read by
 * product-price-template.ts) to the articles, supplier tariffs and kits of the company, with fixed sheets and
 * headers, so that a file exported from a page comes back without any column mapping.
 *
 * Sheets: « Lisez-moi » (instructions; B2 holds the version), « Articles », « Tarifs fournisseurs », « Kits »,
 * « Lignes de kit », and « Listes » (the values the dropdowns offer). Each data sheet starts with its header row,
 * exactly as below. A row carries the technical identifier of what it describes (« ID MergeOne », or the kit's for
 * a kit line): an update follows it even when a reference or a code changes. The read-only columns are written for
 * reading and ignored on import.
 *
 * Shared by the browser (reading a file) and the server (writing one): no Node API here.
 */

export const MERGEONE_WORKBOOK_VERSION = "4.0";
export const MERGEONE_WORKBOOK_TITLE = "Classeur MergeOne";
/** The browser refuses a larger file before reading it, as the other catalogue imports (5 Mo). */
export const MERGEONE_WORKBOOK_MAX_FILE_BYTES = 5 * 1024 * 1024;
/** Rows of one sheet an export writes and an import accepts, as the products and prices template. */
export const MERGEONE_WORKBOOK_MAX_ROWS = 5000;
/** What replace_estimate_assembly_contents accepts for one ouvrage. */
export const MERGEONE_WORKBOOK_MAX_KIT_LINES = 50;

export const MERGEONE_SHEETS = {
  readme: "Lisez-moi",
  articles: "Articles",
  tariffs: "Tarifs fournisseurs",
  kits: "Kits",
  kitLines: "Lignes de kit",
  lists: "Listes",
} as const;

export type MergeOneDataSheetKey = "articles" | "tariffs" | "kits" | "kitLines";
export type MergeOneSheetName = (typeof MERGEONE_SHEETS)[keyof typeof MERGEONE_SHEETS];
export const MERGEONE_DATA_SHEETS: readonly MergeOneDataSheetKey[] = ["articles", "tariffs", "kits", "kitLines"];

/** Columns of « Listes », in order; each data validation points at one of them. */
export const MERGEONE_LISTS = {
  units: "Unités",
  families: "Familles",
  suppliers: "Fournisseurs",
  laborRoles: "Rôles MO",
  lineTypes: "Types de ligne",
  yesNo: "Oui / Non",
} as const;
export type MergeOneListKey = keyof typeof MERGEONE_LISTS;
export const MERGEONE_LIST_KEYS = Object.keys(MERGEONE_LISTS) as MergeOneListKey[];

export type MergeOneColumnKind = "id" | "text" | "money" | "number" | "integer" | "date" | "yesno";

export type MergeOneColumn<Key extends string = string> = {
  key: Key;
  header: string;
  kind: MergeOneColumnKind;
  /** Written for reading; the import ignores it. Greyed in the file. */
  readOnly?: boolean;
  /** The dropdown of the cell. « strict » lists refuse another value in Excel; the import checks it anyway. */
  list?: MergeOneListKey;
  strictList?: boolean;
  width: number;
};

const column = <Key extends string>(definition: MergeOneColumn<Key>) => definition;

export const ID_HEADER = "ID MergeOne";
export const KIT_ID_HEADER = "ID kit MergeOne";
export const HIDDEN_ARTICLE_LABOR_ROLE = "Rôle actuel (hors de votre liste)";

const ARTICLE_LAYING_COLUMNS = [
  column({ key: "labor_hours_per_unit", header: "Temps de pose (h par unité)", kind: "number", width: 28 }),
  column({ key: "labor_role", header: "Rôle de main-d’œuvre", kind: "text", list: "laborRoles", strictList: true, width: 34 }),
  column({ key: "default_k_fo", header: "K FO", kind: "number", width: 18 }),
  column({ key: "default_k_mo", header: "K MO", kind: "number", width: 15 }),
] as const;

export const ARTICLE_COLUMNS = [
  column({ key: "id", header: ID_HEADER, kind: "id", readOnly: true, width: 38 }),
  column({ key: "reference", header: "Référence", kind: "text", width: 20 }),
  column({ key: "designation", header: "Désignation", kind: "text", width: 44 }),
  column({ key: "family", header: "Famille", kind: "text", list: "families", strictList: true, width: 22 }),
  column({ key: "product_type", header: "Type", kind: "text", width: 16 }),
  column({ key: "material", header: "Matière", kind: "text", width: 16 }),
  column({ key: "grade", header: "Nuance", kind: "text", width: 14 }),
  column({ key: "dimensions", header: "Dimensions", kind: "text", width: 16 }),
  column({ key: "standard", header: "Norme", kind: "text", width: 14 }),
  column({ key: "unit", header: "Unité", kind: "text", list: "units", width: 10 }),
  column({ key: "reference_price", header: "Prix de référence HT", kind: "money", width: 18 }),
  ...ARTICLE_LAYING_COLUMNS,
  column({ key: "archived", header: "Archiver", kind: "yesno", list: "yesNo", strictList: true, width: 10 }),
] as const;

export const LEGACY_ARTICLE_COLUMNS = ARTICLE_COLUMNS.filter((column) => !ARTICLE_LAYING_COLUMNS.some((laying) => laying.key === column.key));
const LEGACY_ARTICLE_HEADERS = LEGACY_ARTICLE_COLUMNS.map((column) => column.header);

export function hasLegacyArticleHeaders(headers: readonly string[]): boolean {
  return headers.length === LEGACY_ARTICLE_HEADERS.length &&
    LEGACY_ARTICLE_HEADERS.every((header, index) => header === headers[index]);
}

export const TARIFF_COLUMNS = [
  column({ key: "id", header: ID_HEADER, kind: "id", readOnly: true, width: 38 }),
  column({ key: "supplier", header: "Fournisseur", kind: "text", list: "suppliers", strictList: true, width: 24 }),
  column({ key: "product_reference", header: "Référence article", kind: "text", width: 20 }),
  column({ key: "product_designation", header: "Désignation article", kind: "text", readOnly: true, width: 40 }),
  column({ key: "supplier_sku", header: "Référence fournisseur", kind: "text", width: 20 }),
  column({ key: "unit_price", header: "Prix unitaire HT", kind: "money", width: 16 }),
  column({ key: "unit", header: "Unité", kind: "text", list: "units", width: 10 }),
  column({ key: "currency", header: "Devise", kind: "text", width: 8 }),
  column({ key: "min_quantity", header: "Quantité minimale", kind: "number", width: 16 }),
  column({ key: "valid_from", header: "Valide du", kind: "date", width: 13 }),
  column({ key: "valid_to", header: "Valide jusqu’au", kind: "date", width: 15 }),
  column({ key: "notes", header: "Commentaire", kind: "text", width: 30 }),
  column({ key: "state", header: "État du tarif", kind: "text", readOnly: true, width: 14 }),
  column({ key: "archived", header: "Archiver", kind: "yesno", list: "yesNo", strictList: true, width: 10 }),
] as const;

export const KIT_COLUMNS = [
  column({ key: "id", header: ID_HEADER, kind: "id", readOnly: true, width: 38 }),
  column({ key: "code", header: "Code", kind: "text", width: 18 }),
  column({ key: "name", header: "Désignation", kind: "text", width: 44 }),
  column({ key: "unit", header: "Unité", kind: "text", list: "units", width: 10 }),
  column({ key: "description", header: "Description", kind: "text", width: 40 }),
  column({ key: "dry_cost", header: "Déboursé sec HT", kind: "money", readOnly: true, width: 16 }),
  column({ key: "archived", header: "Archiver", kind: "yesno", list: "yesNo", strictList: true, width: 10 }),
] as const;

export const KIT_LINE_COLUMNS = [
  column({ key: "kit_id", header: KIT_ID_HEADER, kind: "id", readOnly: true, width: 38 }),
  column({ key: "kit_code", header: "Code kit", kind: "text", width: 18 }),
  column({ key: "position", header: "N°", kind: "integer", width: 6 }),
  column({ key: "line_type", header: "Type de ligne", kind: "text", list: "lineTypes", strictList: true, width: 16 }),
  column({ key: "product_reference", header: "Référence article", kind: "text", width: 20 }),
  column({ key: "title", header: "Désignation", kind: "text", width: 40 }),
  column({ key: "quantity", header: "Quantité par unité de kit", kind: "number", width: 14 }),
  column({ key: "unit", header: "Unité", kind: "text", list: "units", width: 10 }),
  column({ key: "k_fo", header: "K FO", kind: "number", width: 18 }),
  column({ key: "h_mo", header: "Heures MO", kind: "number", width: 10 }),
  column({ key: "labor_role", header: "Rôle MO", kind: "text", list: "laborRoles", strictList: true, width: 18 }),
  column({ key: "unit_cost", header: "Coût unitaire HT", kind: "money", width: 15 }),
  column({ key: "remove", header: "Retirer la ligne", kind: "yesno", list: "yesNo", strictList: true, width: 12 }),
] as const;

export const MERGEONE_COLUMNS = {
  articles: ARTICLE_COLUMNS,
  tariffs: TARIFF_COLUMNS,
  kits: KIT_COLUMNS,
  kitLines: KIT_LINE_COLUMNS,
} as const;

type KeysOf<Columns extends readonly MergeOneColumn[]> = Columns[number]["key"];
export type ArticleColumnKey = KeysOf<typeof ARTICLE_COLUMNS>;
export type TariffColumnKey = KeysOf<typeof TARIFF_COLUMNS>;
export type KitColumnKey = KeysOf<typeof KIT_COLUMNS>;
export type KitLineColumnKey = KeysOf<typeof KIT_LINE_COLUMNS>;

export function headersOf(sheet: MergeOneDataSheetKey): string[] {
  return MERGEONE_COLUMNS[sheet].map((entry) => entry.header);
}

/** The kind of an ouvrage line, as the ouvrage editor names it. */
export const KIT_LINE_TYPES = {
  material: "Fourniture",
  labor: "Main-d’œuvre",
  equipment: "Matériel",
  subcontract: "Sous-traitance",
} as const;
export type KitLineCostType = keyof typeof KIT_LINE_TYPES;

export const YES = "oui";
export const NO = "non";

// ---------------------------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------------------------

/**
 * A text cell that Excel could read as a formula once edited (= + - @, after spaces or control characters) is
 * written behind an apostrophe, as the CSV exports do (src/lib/csv-security.ts). The import removes that apostrophe
 * again, so the value comes back unchanged.
 */
export function neutralizeFormulaText(value: string): string {
  return /^[\p{Cc}\p{Cf}\s]*[=+\-@]/u.test(value) ? `'${value}` : value;
}

export function restoreNeutralizedText(value: string): string {
  return /^'[\p{Cc}\p{Cf}\s]*[=+\-@]/u.test(value) ? value.slice(1) : value;
}

export type WorkbookCellValue = string | number | boolean | Date | null | undefined;

export function cellText(value: WorkbookCellValue): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return dateToIso(value) ?? "";
  return restoreNeutralizedText(String(value).trim());
}

export type ParsedNumber = { ok: true; value: number | null } | { ok: false };

/**
 * A number typed the French way (« 1,90 », « 1 250,5 », « 12,00 € ») or the English way (« 1.90 »), or a number cell.
 * An empty cell is `null`. `decimals` is the most the column stores: more is refused, never rounded silently.
 */
export function parseWorkbookNumber(value: WorkbookCellValue, decimals: number): ParsedNumber {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (typeof value === "boolean" || value instanceof Date) return { ok: false };
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return { ok: false };
    // A cell holds a binary double: 1,9 is 1.8999999999999999. Fifteen significant digits are what Excel shows.
    text = String(Number(value.toPrecision(15)));
    if (/e/i.test(text)) text = value.toFixed(Math.min(20, decimals + 6));
  } else {
    text = value.trim().replace(/[€\s  ]/g, "");
    if (!text) return { ok: true, value: null };
    const lastComma = text.lastIndexOf(",");
    const lastDot = text.lastIndexOf(".");
    if (lastComma >= 0 && lastDot >= 0) {
      // The later separator is the decimal one; the other groups thousands.
      text = lastComma > lastDot ? text.replace(/\./g, "").replace(",", ".") : text.replace(/,/g, "");
    } else if (lastComma >= 0) {
      if (text.indexOf(",") !== lastComma) return { ok: false };
      text = text.replace(",", ".");
    }
  }
  const match = /^(-)?(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) return { ok: false };
  const fraction = (match[3] ?? "").replace(/0+$/, "");
  if (fraction.length > decimals) return { ok: false };
  const parsed = Number(`${match[1] ?? ""}${match[2]}.${fraction || "0"}`);
  return Number.isFinite(parsed) ? { ok: true, value: parsed } : { ok: false };
}

/** Euros to integer cents, exact: « 1,90 » is 190; three decimals are refused (`null`). */
export function parseWorkbookCents(value: WorkbookCellValue): { ok: true; value: number | null } | { ok: false } {
  const parsed = parseWorkbookNumber(value, 2);
  if (!parsed.ok || parsed.value === null) return parsed;
  const cents = Math.round(parsed.value * 100);
  if (!Number.isSafeInteger(cents) || cents > 2_147_483_647 || cents < -2_147_483_648) return { ok: false };
  return { ok: true, value: cents };
}

export function centsToWorkbookEuros(cents: number): number {
  return Number((cents / 100).toFixed(2));
}

export type ParsedYesNo = { ok: true; value: boolean | null } | { ok: false };

/** « oui » / « non » (any case; also o, n, x, 1, 0, vrai, faux). Empty is `null`. */
export function parseYesNo(value: WorkbookCellValue): ParsedYesNo {
  if (typeof value === "boolean") return { ok: true, value };
  const text = cellText(value).toLocaleLowerCase("fr-FR");
  if (!text) return { ok: true, value: null };
  if (["oui", "o", "x", "1", "vrai", "true", "yes"].includes(text)) return { ok: true, value: true };
  if (["non", "n", "0", "faux", "false", "no"].includes(text)) return { ok: true, value: false };
  return { ok: false };
}

function dateToIso(date: Date): string | null {
  if (!Number.isFinite(date.getTime())) return null;
  const iso = `${String(date.getUTCFullYear()).padStart(4, "0")}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
  return isValidDateOnly(iso) ? iso : null;
}

/** Days between 1899-12-30 and 1970-01-01: an Excel serial day to a UTC date. */
const EXCEL_EPOCH_OFFSET_DAYS = 25569;

export type ParsedDate = { ok: true; value: string | null } | { ok: false };

/** A date cell, an Excel serial day, « AAAA-MM-JJ » or « JJ/MM/AAAA ». Empty is `null`. */
export function parseWorkbookDate(value: WorkbookCellValue): ParsedDate {
  if (value === null || value === undefined) return { ok: true, value: null };
  if (value instanceof Date) {
    const iso = dateToIso(value);
    return iso ? { ok: true, value: iso } : { ok: false };
  }
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value <= 0) return { ok: false };
    const iso = dateToIso(new Date((value - EXCEL_EPOCH_OFFSET_DAYS) * 86_400_000));
    return iso ? { ok: true, value: iso } : { ok: false };
  }
  const text = cellText(value);
  if (!text) return { ok: true, value: null };
  if (isValidDateOnly(text)) return { ok: true, value: text };
  const french = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (french) {
    const iso = `${french[3]}-${french[2].padStart(2, "0")}-${french[1].padStart(2, "0")}`;
    if (isValidDateOnly(iso)) return { ok: true, value: iso };
  }
  return { ok: false };
}

/** A calendar day `YYYY-MM-DD` as the UTC midnight an Excel date cell holds. */
export function isoToWorkbookDate(iso: string): Date {
  return new Date(`${iso}T00:00:00.000Z`);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isWorkbookId(value: string): boolean {
  return UUID_PATTERN.test(value);
}

/** The key that matches references (articles, kit codes) and names (suppliers, families, roles): trimmed, lower case. */
export function workbookKey(value: string): string {
  return value.trim().toLocaleLowerCase("fr-FR");
}
