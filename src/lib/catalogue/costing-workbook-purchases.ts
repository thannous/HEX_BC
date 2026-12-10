import { costingWorkbookHeaderName } from "@/lib/catalogue/costing-workbook";
import { isValidDateOnly } from "@/lib/date-only";
import { foldText } from "@/lib/text/fold";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

/**
 * The dated supplier prices of the costing workbook (the office's « bible »), read from two of its sheets:
 * - « Achats »: one row per supplier document line, tied to an article by « ID (nous) » (the workbook's article code),
 *   with its current price (« Prix unitaire », « Date du prix », « Document ») and up to two former prices
 *   (« Ancien prix 1 | 2 », their dates and documents);
 * - « Fournisseurs »: one row per article × supplier, with a « Prix relevé » and a « Prix précédent », each dated.
 *
 * Shared by the browser (to send only the columns read) and the server (which reads the rows again). A price is a
 * number of euros turned into integer cents; a price finer than a cent is rounded half up, as a purchase price per
 * purchase unit is (private.purchase_unit_price_cents), and the row says so. A date is an Excel serial read in UTC
 * arithmetic, or a written « JJ/MM/AAAA » or « AAAA-MM-JJ »: never through a local Date, so that the day read is the
 * day the cell shows whatever the time zone of the machine (the template reader shifted it by one in Europe/Paris).
 */

export const WORKBOOK_PURCHASES_SHEET = "Achats";
export const WORKBOOK_SUPPLIER_PRICES_SHEET = "Fournisseurs";

type Cell = string | number | boolean | null;
export type WorkbookPurchaseSheet = typeof WORKBOOK_PURCHASES_SHEET | typeof WORKBOOK_SUPPLIER_PRICES_SHEET;
/** Which price of its row: the current one and the two former of « Achats », the recorded and previous of « Fournisseurs ». */
export type WorkbookPurchaseSlot = "current" | "former_1" | "former_2" | "recorded" | "previous";

export const WORKBOOK_PURCHASE_SLOT_LABELS: Record<WorkbookPurchaseSlot, string> = {
  current: "prix actuel",
  former_1: "ancien prix 1",
  former_2: "ancien prix 2",
  recorded: "prix relevé",
  previous: "prix précédent",
};

/** The headers each sheet is read by, in their compared form (`costingWorkbookHeaderName`). */
const PURCHASE_COLUMNS = {
  id: "ID (nous)",
  supplier: "Fournisseur",
  designation: "Désignation",
  sku: "Réf.",
  unit: "Unité de prix",
  packaging: "Conditionnement",
  carried: "Report en base",
  current: "Prix unitaire",
  currentDate: "Date du prix",
  currentDocument: "Document",
  former1: "Ancien prix 1",
  former1Date: "Date ancien prix 1",
  former1Document: "Document ancien prix 1",
  former2: "Ancien prix 2",
  former2Date: "Date ancien prix 2",
  former2Document: "Document ancien prix 2",
} as const;

const SUPPLIER_PRICE_COLUMNS = {
  id: "ID (nous)",
  supplier: "Fournisseur",
  designation: "Désignation",
  sku: "Référence fournisseur",
  unit: "Unité",
  currency: "Devise",
  recorded: "Prix relevé (€/unité)",
  recordedDate: "Date relevé",
  previous: "Prix précédent (€/unité)",
  previousDate: "Date prix précédent",
  document: "Source / devis",
  url: "URL",
} as const;

/** The headers of each sheet the import reads: the browser sends these columns only. */
export const WORKBOOK_PURCHASE_HEADERS: Record<WorkbookPurchaseSheet, readonly string[]> = {
  [WORKBOOK_PURCHASES_SHEET]: Object.values(PURCHASE_COLUMNS),
  [WORKBOOK_SUPPLIER_PRICES_SHEET]: Object.values(SUPPLIER_PRICE_COLUMNS),
};

/** The columns that hold codes: a number formatted « 000042 » is the code « 000042 », as on « All_data ». */
export const WORKBOOK_PURCHASE_CODE_HEADERS: Record<WorkbookPurchaseSheet, readonly string[]> = {
  [WORKBOOK_PURCHASES_SHEET]: [PURCHASE_COLUMNS.id, PURCHASE_COLUMNS.sku],
  [WORKBOOK_SUPPLIER_PRICES_SHEET]: [SUPPLIER_PRICE_COLUMNS.id, SUPPLIER_PRICE_COLUMNS.sku],
};

export type WorkbookPurchasePrice = {
  sheet: WorkbookPurchaseSheet;
  /** The row as the spreadsheet numbers it. */
  row: number;
  slot: WorkbookPurchaseSlot;
  /** « ID (nous) »: the workbook's code of the article, null when the row has none. */
  article_reference: string | null;
  supplier_label: string;
  supplier_sku: string | null;
  designation: string | null;
  unit_price_cents: number;
  /** The price as the cell holds it, in euros, when it was finer than a cent and rounded. */
  rounded_from: number | null;
  /** The unit as written, and its code in the units referential when it has one. */
  unit_label: string | null;
  unit_code: string | null;
  valid_from: string;
  /** The supplier document the price comes from (« Devis DE00021311 »), kept with the price. */
  document: string | null;
  packaging: string | null;
  product_url: string | null;
};

export type WorkbookPurchaseSkipReason =
  | "price_unreadable"
  | "price_zero"
  | "price_below_cent"
  | "date_missing"
  | "date_unreadable"
  | "currency_not_euro"
  | "not_retained_by_workbook";

export type WorkbookPurchaseSkip = {
  sheet: WorkbookPurchaseSheet;
  row: number;
  slot: WorkbookPurchaseSlot;
  reason: WorkbookPurchaseSkipReason;
  article_reference: string | null;
  supplier_label: string;
  /** What the cell says (the price, the date, the workbook's remark), for the office to find it. */
  value: string | null;
};

export type WorkbookPurchaseReading = {
  prices: WorkbookPurchasePrice[];
  skipped: WorkbookPurchaseSkip[];
  /** A sheet was sent without the headers it is read by: its rows are not read. */
  missing_headers: Array<{ sheet: WorkbookPurchaseSheet; headers: string[] }>;
};

const text = (value: Cell | undefined) => (value === null || value === undefined ? "" : String(value).trim());
const orNull = (value: string) => value || null;

/** Excel's day 0 (the 1900 date system, its leap-year bug included for the dates it serves) and the 1904 shift. */
const EXCEL_EPOCH_UTC = Date.UTC(1899, 11, 30);
const DATE_1904_SHIFT_DAYS = 1462;
const DAY_MS = 86_400_000;

/**
 * The calendar day a date cell shows, as « AAAA-MM-JJ »: a serial counted in whole days from Excel's epoch with UTC
 * arithmetic (the time of day dropped), or a written date. Null for anything else.
 */
export function workbookDateOnly(value: Cell | undefined, { date1904 = false } = {}): string | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 1 || value > 2_958_465) return null;
    const days = Math.floor(value) + (date1904 ? DATE_1904_SHIFT_DAYS : 0);
    return new Date(EXCEL_EPOCH_UTC + days * DAY_MS).toISOString().slice(0, 10);
  }
  const written = text(value);
  const french = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(written);
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(written);
  const date = french
    ? `${french[3]}-${french[2].padStart(2, "0")}-${french[1].padStart(2, "0")}`
    : iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : null;
  return date && isValidDateOnly(date) ? date : null;
}

/**
 * Euros as integer cents. A price finer than a cent (0.035 €) is rounded half up to the cent and says what it was;
 * the decimal is read at six places first, so that 1.005 € is 101 cents as written, not 100 as a float holds it.
 */
export function workbookPriceCents(value: Cell | undefined): { cents: number; rounded_from: number | null } | null {
  let euros: number | null = null;
  if (typeof value === "number") euros = value;
  else {
    const written = text(value).replace(/\s|€/g, "").replace(",", ".");
    if (/^\d+(?:\.\d+)?$/.test(written)) euros = Number(written);
  }
  if (euros === null || !Number.isFinite(euros) || euros < 0) return null;
  const exact = Number((euros * 100).toFixed(6));
  const cents = Math.round(exact);
  return { cents, rounded_from: Number.isInteger(exact) ? null : euros };
}

/** The positions of the wanted headers in a sheet's first row, by their compared form. */
function columnsOf<T extends Record<string, string>>(header: readonly Cell[], wanted: T) {
  const index = new Map(header.map((cell, position) => [costingWorkbookHeaderName(cell), position] as const).reverse());
  const positions = {} as Record<keyof T, number | undefined>;
  for (const [key, name] of Object.entries(wanted)) positions[key as keyof T] = index.get(costingWorkbookHeaderName(name));
  return positions;
}

/** The first row that holds a header of the sheet, among the first ten: a title above the table is allowed. */
function headerRowOf(rows: readonly (readonly Cell[])[], required: readonly string[]): number | null {
  const names = required.map(costingWorkbookHeaderName);
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const header = new Set(rows[index].map(costingWorkbookHeaderName));
    if (names.every((name) => header.has(name))) return index;
  }
  return null;
}

/** « Report en base » remarks by which the workbook itself sets the row aside: a link to the ID it does not keep. */
const NOT_RETAINED = /^(rapprochement non retenu|non reporte)\b/;

function unitOf(label: string): { unit_label: string | null; unit_code: string | null } {
  if (!label) return { unit_label: null, unit_code: null };
  return { unit_label: label, unit_code: normalizeMeasurementUnit(label).unitCode };
}

type PriceCells = { slot: WorkbookPurchaseSlot; price: Cell | undefined; date: Cell | undefined; document: string };

function readPrice(
  base: Omit<WorkbookPurchasePrice, "slot" | "unit_price_cents" | "rounded_from" | "valid_from" | "document">,
  cells: PriceCells,
  date1904: boolean,
  reading: WorkbookPurchaseReading,
) {
  if (text(cells.price) === "") return;
  const skip = (reason: WorkbookPurchaseSkipReason, value: Cell | undefined) => reading.skipped.push({
    sheet: base.sheet, row: base.row, slot: cells.slot, reason,
    article_reference: base.article_reference, supplier_label: base.supplier_label, value: orNull(text(value)),
  });
  const price = workbookPriceCents(cells.price);
  if (!price) return skip("price_unreadable", cells.price);
  if (price.cents === 0) return skip(price.rounded_from === null ? "price_zero" : "price_below_cent", cells.price);
  if (text(cells.date) === "") return skip("date_missing", null);
  const validFrom = workbookDateOnly(cells.date, { date1904 });
  if (!validFrom) return skip("date_unreadable", cells.date);
  reading.prices.push({
    ...base, slot: cells.slot, unit_price_cents: price.cents, rounded_from: price.rounded_from, valid_from: validFrom,
    document: orNull(cells.document.slice(0, 500)),
  });
}

/**
 * Reads the dated prices of both sheets, each given as its rows from A1 (`sheet_to_json(ws, { header: 1, raw: true })`).
 * A row without a price in a slot has nothing to read there; a price that cannot be imported is listed in `skipped`
 * with its reason, never dropped.
 */
export function readWorkbookPurchasePrices(input: {
  purchases?: readonly (readonly Cell[])[] | null;
  supplierPrices?: readonly (readonly Cell[])[] | null;
  date1904?: boolean;
}): WorkbookPurchaseReading {
  const date1904 = input.date1904 ?? false;
  const reading: WorkbookPurchaseReading = { prices: [], skipped: [], missing_headers: [] };

  const purchases = input.purchases ?? [];
  if (purchases.length > 0) {
    const required = [PURCHASE_COLUMNS.supplier, PURCHASE_COLUMNS.current, PURCHASE_COLUMNS.currentDate];
    const headerIndex = headerRowOf(purchases, required);
    if (headerIndex === null) reading.missing_headers.push({ sheet: WORKBOOK_PURCHASES_SHEET, headers: required });
    else {
      const at = columnsOf(purchases[headerIndex], PURCHASE_COLUMNS);
      const cell = (cells: readonly Cell[], key: keyof typeof PURCHASE_COLUMNS) => {
        const position = at[key];
        return position === undefined ? null : cells[position] ?? null;
      };
      purchases.forEach((cells, index) => {
        if (index <= headerIndex) return;
        const supplier = text(cell(cells, "supplier"));
        const reference = orNull(text(cell(cells, "id")));
        if (!supplier && !reference) return;
        const base = {
          sheet: WORKBOOK_PURCHASES_SHEET, row: index + 1, article_reference: reference, supplier_label: supplier,
          supplier_sku: orNull(text(cell(cells, "sku")).slice(0, 255)), designation: orNull(text(cell(cells, "designation")).slice(0, 500)),
          ...unitOf(text(cell(cells, "unit")).slice(0, 50)),
          packaging: orNull(text(cell(cells, "packaging")).slice(0, 200)), product_url: null,
        } as const;
        const slots: PriceCells[] = [
          { slot: "current", price: cell(cells, "current"), date: cell(cells, "currentDate"), document: text(cell(cells, "currentDocument")) },
          { slot: "former_1", price: cell(cells, "former1"), date: cell(cells, "former1Date"), document: text(cell(cells, "former1Document")) },
          { slot: "former_2", price: cell(cells, "former2"), date: cell(cells, "former2Date"), document: text(cell(cells, "former2Document")) },
        ];
        const carried = text(cell(cells, "carried"));
        if (NOT_RETAINED.test(foldText(carried))) {
          // The workbook says the row is not to be carried: each of its prices is listed with its remark.
          for (const slot of slots) {
            if (text(slot.price) === "") continue;
            reading.skipped.push({
              sheet: WORKBOOK_PURCHASES_SHEET, row: index + 1, slot: slot.slot, reason: "not_retained_by_workbook",
              article_reference: reference, supplier_label: supplier, value: carried.slice(0, 500),
            });
          }
          return;
        }
        for (const slot of slots) readPrice(base, slot, date1904, reading);
      });
    }
  }

  const supplierPrices = input.supplierPrices ?? [];
  if (supplierPrices.length > 0) {
    const required = [SUPPLIER_PRICE_COLUMNS.supplier, SUPPLIER_PRICE_COLUMNS.id, SUPPLIER_PRICE_COLUMNS.recorded, SUPPLIER_PRICE_COLUMNS.recordedDate];
    const headerIndex = headerRowOf(supplierPrices, required);
    if (headerIndex === null) reading.missing_headers.push({ sheet: WORKBOOK_SUPPLIER_PRICES_SHEET, headers: required });
    else {
      const at = columnsOf(supplierPrices[headerIndex], SUPPLIER_PRICE_COLUMNS);
      const cell = (cells: readonly Cell[], key: keyof typeof SUPPLIER_PRICE_COLUMNS) => {
        const position = at[key];
        return position === undefined ? null : cells[position] ?? null;
      };
      supplierPrices.forEach((cells, index) => {
        if (index <= headerIndex) return;
        const supplier = text(cell(cells, "supplier"));
        const reference = orNull(text(cell(cells, "id")));
        const url = text(cell(cells, "url"));
        const base = {
          sheet: WORKBOOK_SUPPLIER_PRICES_SHEET, row: index + 1, article_reference: reference, supplier_label: supplier,
          supplier_sku: orNull(text(cell(cells, "sku")).slice(0, 255)), designation: orNull(text(cell(cells, "designation")).slice(0, 500)),
          ...unitOf(text(cell(cells, "unit")).slice(0, 50)),
          packaging: null, product_url: /^https?:\/\/\S+$/i.test(url) && url.length <= 2000 ? url : null,
        } as const;
        const document = text(cell(cells, "document"));
        const slots: PriceCells[] = [
          { slot: "recorded", price: cell(cells, "recorded"), date: cell(cells, "recordedDate"), document },
          { slot: "previous", price: cell(cells, "previous"), date: cell(cells, "previousDate"), document },
        ];
        const currency = text(cell(cells, "currency")).toUpperCase();
        if (currency && currency !== "EUR" && currency !== "€") {
          for (const slot of slots) {
            if (text(slot.price) === "") continue;
            reading.skipped.push({
              sheet: WORKBOOK_SUPPLIER_PRICES_SHEET, row: index + 1, slot: slot.slot, reason: "currency_not_euro",
              article_reference: reference, supplier_label: supplier, value: currency,
            });
          }
          return;
        }
        for (const slot of slots) readPrice(base, slot, date1904, reading);
      });
    }
  }
  return reading;
}

/**
 * Labels a supplier column holds that name no supplier: a bare number (a slot or a rank), an internal estimate, a
 * regression, a quote or an order named by what it was for (« Devis Rockwool », « Commande Sagifix »). Listed apart
 * from the suppliers to create, never matched to one.
 */
export function workbookNonSupplierLabel(label: string): boolean {
  const folded = foldText(label).trim();
  if (!folded) return true;
  if (/^[\d\s.,#°-]+$/.test(folded)) return true;
  return /^(devis|commande|liste|budget|estimation|a preciser|modele)\b/.test(folded)
    || /\b(interne|regression|a preciser)\b/.test(folded);
}
