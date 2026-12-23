import type { RuleLine, RulePage } from "@/lib/takeoff/rules/evaluation-types";
import { isZoneLine, readAgain, type ZoneLine } from "@/lib/takeoff/rules/zone-overlap-rule";
import { isTakeoffLengthUnit } from "@/lib/takeoff/units";

// A sheet read again by another takeoff keeps its earlier lines in the database: the takeoff they belong to stays a
// source of the estimate, and a reading not sent yet is compared as well. Each of them draws the band the next sheet
// draws too, so the isolated pair « count it once » settles became a group of three, and the band was counted twice
// (#1673). A sheet is therefore compared by the reading the estimate counts.

/** What the estimate chosen counts once this takeoff is sent. */
export type CountedReadings = {
  /** Whether it counts this line: sent now, or held by one of its lines. In doubt it counts: the duplicate is shown. */
  counts(line: Pick<RuleLine, "id" | "job_id" | "designation">): boolean;
  /** The lines the page decisions of this send take out of it: it counts none of them. */
  replaced: ReadonlySet<string>;
};

/**
 * The runs a send does not compare with its own (`jobId`): those the estimate does not count while it counts another
 * reading of their page that the controls compare in their place. A run absent from the estimate is not enough: a sheet
 * read once and not sent yet is still to be sent, unless the send itself takes the run out. Nor is another reading the
 * controls cannot compare (no level, no drawing, its network not read): the earlier one alone still shows the band.
 */
export function supersededLines(lines: readonly RuleLine[], pages: readonly RulePage[], jobId: string, estimate: CountedReadings) {
  const pageOf = new Map(pages.map((page) => [page.key, page]));
  const counted = Map.groupBy(lines.filter((line) => line.page_key !== null && !line.is_excluded && estimate.counts(line)),
    (line) => line.page_key!);
  const readings = new Map<string, RuleLine[]>();
  const otherReadings = (key: string) => {
    const known = readings.get(key);
    if (known) return known;
    const found = [...counted].flatMap(([other, entries]) => readAgain(pageOf.get(key), pageOf.get(other)) ? entries : []);
    readings.set(key, found);
    return found;
  };
  const levelOf = (line: ZoneLine) => pageOf.get(line.page_key)?.level;
  // The page's runs of this network that the estimate counts, each of them compared on this level: none that may be this
  // run escapes the controls.
  const readElsewhere = (run: ZoneLine) => {
    const alike = otherReadings(run.page_key).filter(({ inputs, unit }) => inputs === null ? isTakeoffLengthUnit(unit)
      : inputs.kind === run.inputs.kind && (inputs.network === null || inputs.network === run.inputs.network));
    return (alike.length > 0 || estimate.replaced.has(run.id)) && alike.every((line) => isZoneLine(line, pageOf) && levelOf(line) === levelOf(run));
  };
  return new Set(lines.flatMap((line) => line.job_id !== jobId && isZoneLine(line, pageOf)
    && !estimate.counts(line) && readElsewhere(line) ? [line.id] : []));
}
