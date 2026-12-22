import type { RuleLine, RulePage } from "@/lib/takeoff/rules/evaluation-types";
import { readAgain } from "@/lib/takeoff/rules/zone-overlap-rule";

// A sheet read again by another takeoff keeps its earlier lines in the database: the takeoff they belong to stays a
// source of the estimate, and a reading not sent yet is compared as well. Each of them draws the band the next sheet
// draws too, so the isolated pair « count it once » settles became a group of three, and the band was counted twice
// (#1673). A sheet is therefore compared by the reading the estimate counts.

/** What the estimate chosen counts once this takeoff is sent. */
export type CountedReadings = {
  /** Whether it counts this line: sent now, or held by one of its lines. In doubt it counts: the duplicate is shown. */
  counts(line: Pick<RuleLine, "id" | "job_id">): boolean;
  /** The lines the page decisions of this send take out of it. */
  replaced: ReadonlySet<string>;
};

/**
 * The lines a send does not compare with its own (`jobId`): those it takes out of the estimate, and those the estimate
 * does not count while it counts another reading of their page. A line absent from the estimate is not enough: a line
 * pasted there names no source, and a sheet read once and not sent yet is still to be sent.
 */
export function supersededLines(lines: readonly RuleLine[], pages: readonly RulePage[], jobId: string, estimate: CountedReadings) {
  const pageOf = new Map(pages.map((page) => [page.key, page]));
  const countedPages = [...new Set(lines.flatMap((line) => line.page_key !== null && !estimate.replaced.has(line.id)
    && estimate.counts(line) ? [line.page_key] : []))].map((key) => pageOf.get(key));
  const readAgainPages = new Map<string, boolean>();
  const isReadAgain = (key: string) => {
    const known = readAgainPages.get(key);
    if (known !== undefined) return known;
    const answer = countedPages.some((page) => readAgain(pageOf.get(key), page));
    readAgainPages.set(key, answer);
    return answer;
  };
  return new Set(lines.filter((line) => line.job_id !== jobId && (estimate.replaced.has(line.id)
    || (!estimate.counts(line) && line.page_key !== null && isReadAgain(line.page_key)))).map((line) => line.id));
}
