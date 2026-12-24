/**
 * French display formatters shared across features: building an Intl formatter costs far more than formatting with
 * it, so each one is built once here.
 */
import { frenchDateOnly } from "@/lib/date-only";

/** A quantity, with up to three decimals: « 1 234,568 ». */
export const QUANTITY_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });

/** A coefficient or a precise quantity, with up to six decimals: « 1,234567 ». */
export const PRECISE_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 });

/** A count, with the default French options: « 12 345 ». */
export const COUNT_FORMAT = new Intl.NumberFormat("fr-FR");

/** A moment, short date and time in Paris: « 25/10/2026 02:30 ». */
export const PARIS_DATE_TIME_FORMAT = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Paris" });

/** A day in Paris: « 25/10/2026 ». */
export const PARIS_DAY_FORMAT = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit", year: "numeric" });

/** A day in Paris, short, without its year: « 25 oct. ». */
export const PARIS_SHORT_DAY_FORMAT = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });

/** A day in Paris, in a sentence: « 25 oct. 2026 ». */
const PARIS_LONG_DAY_FORMAT = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "Europe/Paris" });

type DayValue = string | number | Date | null | undefined;

function parisDay(value: DayValue, format: Intl.DateTimeFormat): string {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : format.format(date);
}

/**
 * A date in a table or beside a label: « 25/10/2026 ». A written `AAAA-MM-JJ` is copied digit by digit, a moment is
 * read in Paris, a missing or unreadable one is « — ».
 */
export function formatDay(value: DayValue): string {
  return (typeof value === "string" ? frenchDateOnly(value) : null) ?? parisDay(value, PARIS_DAY_FORMAT);
}

/** A date in a sentence: « 25 oct. 2026 ». Same reading as `formatDay`. */
export function formatLongDay(value: DayValue): string {
  return parisDay(value, PARIS_LONG_DAY_FORMAT);
}

const decimalFormats = new Map<string, Intl.NumberFormat>();

function decimals(minimumFractionDigits: number, maximumFractionDigits: number): Intl.NumberFormat {
  const key = `${minimumFractionDigits}-${maximumFractionDigits}`;
  let format = decimalFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat("fr-FR", { minimumFractionDigits, maximumFractionDigits, signDisplay: "negative" });
    decimalFormats.set(key, format);
  }
  return format;
}

/** A decimal with always `digits` decimals, in place of a `toFixed` shown to someone: « 1,250 », « 5,2 ». */
export function formatDecimal(value: number, digits: number): string {
  return decimals(digits, digits).format(value);
}

/** A percentage already counted in points, with at most `maximumDigits` decimals: 94.4 reads « 94,4 % », 20 « 20 % ». */
export function formatPercent(points: number, maximumDigits = 1): string {
  return `${decimals(0, maximumDigits).format(points)}\u00a0%`;
}
