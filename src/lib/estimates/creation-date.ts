import { PARIS_DAY_FORMAT } from "@/lib/format/fr";

/** Calendar day used by both the estimate form and server-created drafts. */
export function defaultEstimateDate(now = new Date()): string {
  const { year, month, day } = Object.fromEntries(
    PARIS_DAY_FORMAT.formatToParts(now).map(({ type, value }) => [type, value])
  );
  return `${year}-${month}-${day}`;
}
