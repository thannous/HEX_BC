import { isValidDateOnly } from "@/lib/date-only";
import { PARIS_DAY_FORMAT } from "@/lib/format/fr";

/** A calendar day `YYYY-MM-DD` as `JJ/MM/AAAA`, without a time zone shift; null when there is none. */
export function formatDay(value: string | undefined | null) {
  if (!value) return null;
  if (isValidDateOnly(value)) {
    const [year, month, day] = value.split("-");
    return `${day}/${month}/${year}`;
  }
  return formatTimestampDay(value);
}

/** The day in Paris of a timestamp; null when there is none or it cannot be read. */
export function formatTimestampDay(value: string | undefined | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : PARIS_DAY_FORMAT.format(date);
}

export function toEuroInput(unitPriceCents: number | undefined) {
  if (typeof unitPriceCents !== "number") return "";
  return (unitPriceCents / 100).toFixed(2).replace(".", ",");
}
