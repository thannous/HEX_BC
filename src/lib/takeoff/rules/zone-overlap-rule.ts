import { isSamePage, type TakeoffPageIdentity } from "@/lib/takeoff/page-contributions";
import { buildingPerimeter } from "@/lib/takeoff/rules/coverage-perimeter";
import { planRevisionWarning, type PlanRevisionIssue } from "@/lib/takeoff/rules/plan-revisions";
import { findDiameterEntries, hasDiameterSeries, sameSizeWithoutSeries } from "@/lib/takeoff/diameters";
import { ZONE_OVERLAP_DIFFERENCE_LABELS } from "@/lib/takeoff/rules/labels";
import { findNetworkDiameterEntries } from "@/lib/takeoff/rules/network-diameters";
import { sizeReadings } from "@/lib/takeoff/rules/inputs";
import { joinThroughOverviews, registerLevel } from "@/lib/takeoff/rules/register-level";
import { translation } from "@/lib/takeoff/rules/registration";
import { sha256Hex } from "@/lib/takeoff/sha256";
import type {
  TakeoffFrameTransform,
  TakeoffRuleInputs,
  TakeoffRuleResult,
  ZoneOverlapDifference,
  ZoneOverlapPartner,
  ZoneOverlapPlan,
} from "@/lib/takeoff/rules/types";
import {
  CoverageCache,
  commonLength,
  coveredBy,
  isEnlargedPlan,
  lengthWithin,
  minCommonLength,
  pairShare,
  perimeterOf,
  restCoverage,
  restOf,
  settleCoverage,
  settlePair,
  stretchLength,
  stretchesWithin,
  uncoveredWithin,
  type DuplicatePair,
  type Perimeter,
  type RestLine,
  type Stretch,
} from "@/lib/takeoff/rules/zone-overlap";
import { removedForTarget, sameReductionTarget, type QuantityReduction, type QuantityReductionTarget } from "@/lib/takeoff/quantity-reductions";
import {
  hasOtherDuplicateReduction, hasUnattributedReduction, reductionDetails, stretchesOverlap, stretchKey,
} from "@/lib/takeoff/rules/guided-reductions";
import type { LevelRegistration, RuleLine, RulePage } from "@/lib/takeoff/rules/evaluation-types";
import { metres } from "@/lib/takeoff/rules/reason-quantities";
import { push, result } from "@/lib/takeoff/rules/rule-results";
import { byText } from "@/lib/text/compare";

export type ZoneLine = RuleLine & { inputs: TakeoffRuleInputs; geometry: NonNullable<RuleLine["geometry"]>; page_key: string };

/**
 * Sizes a line's DN names, as entries of the diameter table (family and outer diameter), through the series its
 * material is read in on its network, as the DN rule reads them (TI-684: stainless drainage in NF EN 1124); a vector
 * size written before its notation was kept reads either way (sizeReadings, TI-683).
 */
function sizesOf(inputs: TakeoffRuleInputs): Set<string> {
  if (inputs.dn === null) return new Set();
  const { network, material } = inputs;
  const entries = sizeReadings(inputs).flatMap((size) => findNetworkDiameterEntries(size, network, material));
  return new Set(entries.map((entry) => `${entry.family}:${entry.od_mm}`));
}

/**
 * Two lines that may be one run: same kind and network, and one size: an entry in common, or the same printed DN.
 * A line whose material has no series (an insulation, no material) is compared by the size it prints, never through
 * the series of every material, where « DN 15 » and « DN 20 » meet.
 */
function sameRun(left: ZoneLine, right: ZoneLine, sizes: ReadonlyMap<string, Set<string>>) {
  if (left.inputs.kind !== right.inputs.kind || left.inputs.network !== right.inputs.network) return false;
  if (!hasDiameterSeries(left.inputs.material) || !hasDiameterSeries(right.inputs.material)) {
    const [l, r] = [left.inputs, right.inputs];
    if (l.dn === null || r.dn === null) return l.dn === r.dn;
    return l.dn === r.dn || sameSizeWithoutSeries({ printed: l.dn, entries: findDiameterEntries(l.dn, l.material) },
      { printed: r.dn, entries: findDiameterEntries(r.dn, r.material) });
  }
  const [a, b] = [sizes.get(left.id) ?? new Set<string>(), sizes.get(right.id) ?? new Set<string>()];
  if (a.size === 0 || b.size === 0) return a.size === 0 && b.size === 0 && left.inputs.dn === right.inputs.dn;
  return [...a].some((entry) => b.has(entry));
}

/** A material and its unspecified grade (« inox » beside « inox 316L ») do not contradict each other. */
const UNSPECIFIED_GRADES: Partial<Record<string, readonly string[]>> = {
  inox: ["inox-304l", "inox-316l"],
  acier: ["acier-noir", "acier-galvanise"],
};

/**
 * What two lines that are not one run (sameRun) read differently (TI-684): the network, the material (both read, and
 * neither the unspecified grade of the other), the size: two printed sizes that name no size in common (« DN 100 » and
 * « Ø 110 » of cast iron are one size, on two networks too). Never empty: two lines that are not one run differ.
 */
function readingDifferences(left: ZoneLine, right: ZoneLine, sizes: ReadonlyMap<string, Set<string>>): ZoneOverlapDifference[] {
  const differs: ZoneOverlapDifference[] = [];
  if (left.inputs.network !== right.inputs.network) differs.push("network");
  const [l, r] = [left.inputs.material, right.inputs.material];
  if (l !== null && r !== null && l !== r && !UNSPECIFIED_GRADES[l]?.includes(r) && !UNSPECIFIED_GRADES[r]?.includes(l)) differs.push("material");
  const named = sizes.get(right.id) ?? new Set<string>();
  if (left.inputs.dn !== right.inputs.dn && ![...(sizes.get(left.id) ?? [])].some((entry) => named.has(entry))) differs.push("dn");
  return differs.length > 0 ? differs : [l !== r ? "material" : "dn"];
}

/**
 * Two readings of one plan page by two takeoffs (TI-682, lot D): the page of page-contributions.ts, known by its plan
 * file, its content hash or its plan reference, and its page number. A file name alone, or a page number unknown, does
 * not prove it here: the pair would no longer be compared, and a real duplicate between two documents of one name would
 * pass. Nor do two zones read on the two pages (a revision that inserted a sheet). One takeoff reading a page twice is
 * not its own earlier measure: the page decision compares a takeoff with the others only, and Z1/Z2 stays the alarm.
 */
export function readAgain(left: RulePage | undefined, right: RulePage | undefined) {
  if (!left?.identity || !right?.identity || left.job_id === right.job_id) return false;
  if (left.identity.page === null || right.identity.page === null) return false;
  if (left.zone && right.zone && left.zone.toUpperCase() !== right.zone.toUpperCase()) return false;
  const known = ({ document, page }: TakeoffPageIdentity): TakeoffPageIdentity => ({ document: { ...document, file_name: null }, page });
  return isSamePage(known(left.identity), known(right.identity));
}

/** A line the zones of a level compare: a run drawn on a page of known level, its network read, at one scale. */
export function isZoneLine(line: RuleLine, pages: ReadonlyMap<string, RulePage>): line is ZoneLine {
  return (line.inputs?.kind === "network" || line.inputs?.kind === "insulation")
    && line.inputs.network !== null && line.page_key !== null && (line.geometry?.segments_m.length ?? 0) > 0
    && pages.get(line.page_key)?.scale?.status !== "zoned"
    && (pages.get(line.page_key)?.level ?? null) !== null;
}

export function zoneOverlaps(lines: readonly RuleLine[], pages: ReadonlyMap<string, RulePage>, results: Map<string, TakeoffRuleResult[]>) {
  const transforms = new Map<string, TakeoffFrameTransform | null>();
  const registrations: LevelRegistration[] = [];
  const eligible = lines.filter((line) => isZoneLine(line, pages));
  const levels = new Map<string, ZoneLine[]>();
  for (const line of eligible) {
    const level = pages.get(line.page_key)?.level as string;
    levels.set(level, [...(levels.get(level) ?? []), line]);
  }
  for (const [level, levelLines] of [...levels.entries()].sort(([left], [right]) => byText(left, right))) {
    const levelPages = [...new Set(levelLines.map((line) => line.page_key))].map((key) => pages.get(key) as RulePage);
    if (levelPages.length < 2) {
      for (const line of levelLines) {
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_NONE",
          `Aucune autre page du niveau ${level} : aucun tronçon compté deux fois.`, { level }));
      }
      continue;
    }
    const registered = registerLevel(level, levelPages);
    // Two pages with lines left in separate components may be joined through pages without lines (an overview: TI-677).
    const joined = joinThroughOverviews(level, levelPages, registered, pages);
    registrations.push(...joined.registrations);
    registrations.push(...registered.registrations);
    // A page sharing no common frame with another page of its level has none to write.
    for (const page of levelPages) {
      const alone = !levelPages.some((other) => other.key !== page.key && registered.component.get(other.key) === registered.component.get(page.key));
      transforms.set(page.key, alone ? null : registered.transforms.get(page.key) ?? null);
    }

    // Pairs of lines that may be one run, on two pages: their common length.
    const pairs: DuplicatePair[] = [];
    // One coverage per line, partner and minimum, read by the pairs and by the length a line of a group shares.
    const coverage = new CoverageCache();
    // Two pages in one frame: through their own registration when they have one (the first page then is the frame),
    // otherwise in the frame of their component.
    const framesOf = (left: string, right: string): [TakeoffFrameTransform, TakeoffFrameTransform] => {
      const own = registered.direct.get(JSON.stringify([left, right])) ?? joined.direct.get(JSON.stringify([left, right]));
      return own ? [translation(0, 0), own]
        : [registered.transforms.get(left) as TakeoffFrameTransform, registered.transforms.get(right) as TakeoffFrameTransform];
    };
    const unregistered = new Set<string>();
    // Of each line, the lines of its own page read again by another takeoff that draw it too (readAgain): no pair.
    const twinsOf = new Map<string, ZoneLine[]>();
    const twins = (left: ZoneLine, right: ZoneLine) => {
      twinsOf.set(left.id, [...(twinsOf.get(left.id) ?? []), right]);
      twinsOf.set(right.id, [...(twinsOf.get(right.id) ?? []), left]);
    };
    const again = (left: ZoneLine, right: ZoneLine) => readAgain(pages.get(left.page_key), pages.get(right.page_key));
    const sizes = new Map(levelLines.map((line) => [line.id, sizesOf(line.inputs)]));
    const overlapLine = (line: ZoneLine) => ({ id: line.id, segments: line.geometry.segments_m });
    const minimumOf = (left: string, right: string) => minCommonLength([pages.get(left)?.denominator, pages.get(right)?.denominator]);
    const together = (left: string, right: string) => Boolean(registered.transforms.get(left) && registered.transforms.get(right))
      && (registered.component.get(left) === registered.component.get(right) || joined.direct.has(JSON.stringify([left, right])));
    for (const [index, left] of levelLines.entries()) {
      for (const right of levelLines.slice(index + 1)) {
        if (left.page_key === right.page_key || !sameRun(left, right, sizes)) continue;
        if (left.is_excluded && right.is_excluded) continue;
        if (!together(left.page_key, right.page_key)) {
          // Two lines that could be one run, on pages with no common frame: « zones non recalées », unless one page read again.
          if (again(left, right)) {
            twins(left, right);
            continue;
          }
          if (!right.is_excluded) unregistered.add(left.id);
          if (!left.is_excluded) unregistered.add(right.id);
          continue;
        }
        const [leftFrame, rightFrame] = framesOf(left.page_key, right.page_key);
        const overlap = commonLength(overlapLine(left), leftFrame, overlapLine(right), rightFrame, minimumOf(left.page_key, right.page_key), coverage);
        // Every stretch it keeps reaches the minimum: its length, rounded to the millimetre, may read just under it.
        if (overlap > 0) pairs.push({ left: left.id, right: right.id, overlap_m: overlap });
      }
    }
    // Copies read differently (TI-684): two lines of one kind that are not one run, drawn at one place on two pages.
    // Compared only where the plans share a frame: without one, nothing says they are drawn at one place (« zones non
    // recalées » stays for lines that could be one run). `differences`: what each such pair reads differently;
    // `contradicted`: of each line, the stretches the other draws, which the length a line of a group shares reads too.
    const differences = new Map<string, ZoneOverlapDifference[]>();
    const contradicted = new Map<string, Map<string, Stretch[]>>();
    const pairKey = (left: string, right: string) => JSON.stringify([left, right]);
    const linesOf = new Map<string, ZoneLine[]>();
    for (const line of levelLines) linesOf.set(line.page_key, [...(linesOf.get(line.page_key) ?? []), line]);
    const rank = new Map(levelLines.map((line, index) => [line.id, index]));
    for (const [index, leftPage] of levelPages.entries()) {
      for (const rightPage of levelPages.slice(index + 1)) {
        if (!together(leftPage.key, rightPage.key)) continue;
        const [lefts, rights] = [linesOf.get(leftPage.key) ?? [], linesOf.get(rightPage.key) ?? []];
        const compared = (left: ZoneLine, right: ZoneLine) => left.inputs.kind === right.inputs.kind
          && !(left.is_excluded && right.is_excluded) && !sameRun(left, right, sizes);
        const frames = framesOf(leftPage.key, rightPage.key);
        const minimum = minimumOf(leftPage.key, rightPage.key);
        // What a line of its own reading draws of a line on the other page: nothing unless each draws some of the
        // other, as for a pair. Read in the order of the pairs above (the level's lines), whose coverage is kept: a
        // twin that draws nothing of the line costs no second measure.
        const explained = (line: ZoneLine, twin: ZoneLine): Stretch[] => {
          const [first, second] = (rank.get(line.id) ?? 0) < (rank.get(twin.id) ?? 0) ? [line, twin] : [twin, line];
          const [firstFrame, secondFrame] = framesOf(first.page_key, second.page_key);
          const forward = coverage.of(overlapLine(first), firstFrame, overlapLine(second), secondFrame, minimum);
          if (forward.length === 0) return [];
          const backward = coverage.of(overlapLine(second), secondFrame, overlapLine(first), firstFrame, minimum);
          return backward.length === 0 ? [] : line === first ? forward : backward;
        };
        // A line less what the lines of its own reading draw of it on the other page, excluded or not (an exclusion
        // settles a quantity, the run is still drawn there): what is left has no copy of its reading on that page.
        const restsOf = (lines: readonly ZoneLine[], others: readonly ZoneLine[]) =>
          lines.map((line): RestLine => (others.some((candidate) => compared(line, candidate))
            ? restOf(overlapLine(line), others.filter((twin) => sameRun(line, twin, sizes)).flatMap((twin) => explained(line, twin)))
            : { id: line.id, segments: [], origin: [] }));
        const [leftRests, rightRests] = [restsOf(lefts, rights), restsOf(rights, lefts)];
        const forward = restCoverage(leftRests, frames[0], rightRests, frames[1], minimum, (left, right) => compared(lefts[left], rights[right]));
        if (forward.size === 0) continue;
        const backward = restCoverage(rightRests, frames[1], leftRests, frames[0], minimum, (right, left) => compared(lefts[left], rights[right]));
        for (const [left, byRight] of forward) {
          for (const [right, stretches] of byRight) {
            const back = backward.get(right)?.get(left) ?? [];
            const overlap = Math.min(stretchLength(stretches), stretchLength(back));
            if (!(overlap > 0)) continue;
            const [leftLine, rightLine] = [lefts[left], rights[right]];
            pairs.push({ left: leftLine.id, right: rightLine.id, overlap_m: overlap });
            differences.set(pairKey(leftLine.id, rightLine.id), readingDifferences(leftLine, rightLine, sizes));
            contradicted.set(leftLine.id, new Map(contradicted.get(leftLine.id) ?? []).set(rightLine.id, stretches));
            contradicted.set(rightLine.id, new Map(contradicted.get(rightLine.id) ?? []).set(leftLine.id, back));
          }
        }
      }
    }
    const byId = new Map(levelLines.map((line) => [line.id, line]));
    const revisionIssues = new Map<string, Set<PlanRevisionIssue>>();
    const rememberRevisionIssues = (line: ZoneLine, issues: readonly PlanRevisionIssue[]) => {
      if (issues.length === 0 || line.is_excluded) return;
      const remembered = revisionIssues.get(line.id) ?? new Set<PlanRevisionIssue>();
      for (const issue of issues) remembered.add(issue);
      revisionIssues.set(line.id, remembered);
    };
    // The pairs of one page read again are its twins, never a duplicate between zones (TI-682, lot D).
    const zonePairs = pairs.filter((pair) => {
      const [left, right] = [byId.get(pair.left) as ZoneLine, byId.get(pair.right) as ZoneLine];
      const leftPage = pages.get(left.page_key)!;
      const rightPage = pages.get(right.page_key)!;
      if ((leftPage.revisionIssues?.length || rightPage.revisionIssues?.length)
        && (isEnlargedPlan(leftPage.denominator, rightPage.denominator) || isEnlargedPlan(rightPage.denominator, leftPage.denominator))) {
        const issues = [...(leftPage.revisionIssues ?? []), ...(rightPage.revisionIssues ?? [])];
        rememberRevisionIssues(left, issues);
        rememberRevisionIssues(right, issues);
      }
      if (!again(left, right)) return true;
      twins(left, right);
      return false;
    });
    const differsOf = (line: string, other: string) => differences.get(pairKey(line, other)) ?? differences.get(pairKey(other, line));
    const pairsOf = new Map<string, Array<{ other: ZoneLine; overlap_m: number }>>();
    for (const pair of zonePairs) {
      for (const [id, other] of [[pair.left, pair.right], [pair.right, pair.left]]) {
        let bucket = pairsOf.get(id);
        if (!bucket) {
          bucket = [];
          pairsOf.set(id, bucket);
        }
        bucket.push({ other: byId.get(other) as ZoneLine, overlap_m: pair.overlap_m });
      }
    }
    const sharedStretches = (line: ZoneLine, other: ZoneLine) => {
      const [frame, otherFrame] = framesOf(line.page_key, other.page_key);
      return contradicted.get(line.id)?.get(other.id)
        ?? coverage.of(overlapLine(line), frame, overlapLine(other), otherFrame, minimumOf(line.page_key, other.page_key));
    };

    // Locate the portions that the enlarged plans miss before settling either rule. Both rules measure their
    // stretches along the original segments of the line, even when the pages register in different frames.
    const footprints = new Map<string, Perimeter[] | null>();
    const perimeters = new Map<string, readonly Perimeter[]>();
    const perimeterOn = (plan: RulePage, line: ZoneLine): readonly Perimeter[] => {
      const key = JSON.stringify([plan.key, line.inputs.kind, line.inputs.network]);
      const cached = perimeters.get(key);
      if (cached) return cached;
      if (!footprints.has(plan.key)) footprints.set(plan.key, buildingPerimeter(plan.anchors?.lines ?? []));
      const footprint = footprints.get(plan.key);
      const segments = (linesOf.get(plan.key) ?? []).filter((other) => other.inputs.kind === line.inputs.kind
        && other.inputs.network === line.inputs.network).flatMap((other) => other.geometry.segments_m);
      const bounds = footprint ? null : perimeterOf(segments);
      const perimeter = footprint
        ? (lengthWithin({ segments }, footprint, 0) >= minCommonLength([plan.denominator]) ? footprint : [])
        : bounds ? [bounds] : [];
      perimeters.set(key, perimeter);
      return perimeter;
    };
    type DetailFootprint = { plan: RulePage; perimeters: Perimeter[] };
    const uncoveredOn = (line: ZoneLine, enlarged: readonly DetailFootprint[]) => {
      if (enlarged.length === 0) return null;
      // The overview's is the coarser scale of each pair: one minimum for the line.
      const minimum = minCommonLength([pages.get(line.page_key)?.denominator]);
      const inside = enlarged.flatMap((entry) => entry.perimeters);
      if (lengthWithin(overlapLine(line), inside) < minimum) return null;
      const drawn = (pairsOf.get(line.id) ?? []).filter(({ other }) => enlarged.some((entry) => entry.plan.key === other.page_key))
        .flatMap(({ other }) => sharedStretches(line, other));
      return uncoveredWithin(overlapLine(line), drawn, inside, minimum);
    };
    type CoverageShape = { stretches: Stretch[]; key: string[] };
    const shapeOf = (line: ZoneLine, stretches: Stretch[] | null): CoverageShape | null =>
      stretches?.length ? { stretches, key: stretchKey(stretches, line.geometry.segments_m) } : null;
    const coverageKey = (line: ZoneLine, detailId: string, shape: CoverageShape) =>
      sha256Hex(JSON.stringify([line.page_key, detailId, shape.key]));
    const proveCoverageDebits = (line: ZoneLine, saved: readonly Extract<QuantityReduction, { reason: "coverage" }>[],
      current: CoverageShape | null, enlarged: readonly DetailFootprint[], inactive: readonly DetailFootprint[]) => {
      const byDetail = new Map<string, CoverageShape | null>();
      const singleDetail = (detail: DetailFootprint) => {
        if (!byDetail.has(detail.plan.key)) byDetail.set(detail.plan.key, shapeOf(line, uncoveredOn(line, [detail])));
        return byDetail.get(detail.plan.key) ?? null;
      };
      const proved = new Set<Stretch[]>();
      for (const entry of saved) {
        // A replacement may reveal the same stretches. Hash with the original detail ID to prove their location,
        // without using the withdrawal to settle coverage for the replacement's different target.
        const matches = (shape: CoverageShape | null) => shape !== null && coverageKey(line, entry.detail_page_id, shape) === entry.geometry_key;
        let shape = matches(current) ? current : null;
        const oldDetail = inactive.find(({ plan }) => plan.key === entry.detail_page_id);
        if (!shape && oldDetail) {
          const previous = singleDetail(oldDetail);
          if (matches(previous)) shape = previous;
        }
        // With several details, their aggregate can differ from what a single detail reveals.
        if (!shape && enlarged.length > 1) {
          for (const detail of enlarged) {
            const candidate = singleDetail(detail);
            if (!matches(candidate)) continue;
            shape = candidate;
            break;
          }
        }
        if (!shape) return null;
        proved.add(shape.stretches);
      }
      return [...proved];
    };
    const uncoveredOf = new Map<string, number>();
    // Absent: no coverage debit. Null: at least one historical debit could not be located.
    const coverageDebits = new Map<string, Stretch[][] | null>();
    const open: Array<{ line: ZoneLine; length: number; concerned: RulePage[]; uncovered: Stretch[]; target: QuantityReductionTarget | null }> = [];
    for (const line of levelLines) {
      const savedCoverage = line.quantity_reductions?.filter((entry) => entry.reason === "coverage") ?? [];
      if (line.is_excluded) {
        if (savedCoverage.length > 0) coverageDebits.set(line.id, null);
        continue;
      }
      const own = pages.get(line.page_key) as RulePage;
      const inactiveDetails: DetailFootprint[] = [];
      // The enlarged plans that draw the line's network, each with its perimeter brought into the line's page metres.
      // Its own page read again by another takeoff at a finer scale is none (TI-682, lot D): its copies are no pair.
      const enlarged = levelPages.flatMap((plan) => {
        if (plan.key === own.key || readAgain(own, plan) || !isEnlargedPlan(plan.denominator, own.denominator) || !together(own.key, plan.key)) return [];
        const perimeters = perimeterOn(plan, line);
        if (perimeters.length === 0) return [];
        const [frame, planFrame] = framesOf(own.key, plan.key);
        const [dx, dy] = [planFrame[4] - frame[4], planFrame[5] - frame[5]];
        const projected = perimeters.map(([x0, y0, x1, y1]): Perimeter => [x0 + dx, y0 + dy, x1 + dx, y1 + dy]);
        const issues = [...(own.revisionIssues ?? []), ...(plan.revisionIssues ?? [])];
        if (issues.length > 0) {
          if (lengthWithin(overlapLine(line), projected) >= minCommonLength([own.denominator])) rememberRevisionIssues(line, issues);
          // A detail with a revision issue cannot drive coverage, but its recorded withdrawal still affects the quantity.
          if (savedCoverage.some((entry) => entry.detail_page_id === plan.key)) inactiveDetails.push({ plan, perimeters: projected });
          return [];
        }
        return [{ plan, perimeters: projected }];
      });
      const uncovered = uncoveredOn(line, enlarged);
      const length = uncovered ? stretchLength(uncovered) : 0;
      const concerned = uncovered && length > 0
        ? enlarged.filter((entry) => stretchesWithin(uncovered, entry.perimeters) > 0).map((entry) => entry.plan) : [];
      const shape = savedCoverage.length > 0 || concerned.length === 1 ? shapeOf(line, uncovered) : null;
      if (savedCoverage.length > 0) {
        coverageDebits.set(line.id, proveCoverageDebits(line, savedCoverage, shape, enlarged, inactiveDetails));
      }
      if (!uncovered) continue;
      if (!(length > 0)) {
        push(results, line.id, result("zone_coverage", "pass", "ZONE_COVERAGE_COMPLETE",
          `Tronçons de cette ligne situés dans le périmètre des plans agrandis du niveau ${level} : tous y sont dessinés.`, { level }));
        continue;
      }
      uncoveredOf.set(line.id, length);
      const target: QuantityReductionTarget | null = concerned.length === 1 && shape ? {
        reason: "coverage", detail_page_id: concerned[0].key, geometry_key: coverageKey(line, concerned[0].key, shape),
      } : null;
      open.push({ line, length, uncovered, concerned, target });
    }
    const legacyReduction = (line: ZoneLine) => line.quantity_reductions === undefined
      ? Math.max(0, (line.geometry.length_m ?? line.inputs.model_quantity) - line.quantity) : 0;
    const coverageConflictsWith = (line: ZoneLine, other: ZoneLine) => {
      const debits = coverageDebits.get(line.id);
      if (!debits) return debits === null;
      const shared = sharedStretches(line, other);
      return debits.some((stretches) => stretchesOverlap(stretches, shared));
    };
    const duplicateKeys = new Map<string, string>();
    const duplicateTarget = (line: ZoneLine, other: ZoneLine): QuantityReductionTarget => {
      const ordered = byText(line.id, other.id) <= 0 ? [line, other] : [other, line];
      const pair = pairKey(ordered[0].id, ordered[1].id);
      let key = duplicateKeys.get(pair);
      if (!key) {
        const geometries = ordered.map((entry, index) => {
          const partner = ordered[1 - index];
          return [entry.page_key, stretchKey(sharedStretches(entry, partner), entry.geometry.segments_m)];
        });
        key = sha256Hex(JSON.stringify(geometries));
        duplicateKeys.set(pair, key);
      }
      return { reason: "duplicate", partner_item_id: other.id, geometry_key: key };
    };
    const duplicateReduction = (line: ZoneLine, other: ZoneLine) => {
      if (line.quantity_reductions === undefined) return legacyReduction(line);
      const removed = removedForTarget(line.quantity_reductions, duplicateTarget(line, other));
      // Only a disjoint coverage withdrawal lets this duplicate debit prove which metres were removed.
      return removed > 0 && coverageConflictsWith(line, other) ? 0 : removed;
    };
    const duplicateConflictWith = (line: ZoneLine, uncovered: readonly Stretch[]) => {
      for (const entry of line.quantity_reductions ?? []) {
        if (entry.reason !== "duplicate") continue;
        const pair = pairsOf.get(line.id)?.find(({ other }) => other.id === entry.partner_item_id);
        if (!pair || !sameReductionTarget(entry, duplicateTarget(line, pair.other))) return "unproven";
        if (stretchesOverlap(uncovered, sharedStretches(line, pair.other))) return "overlap";
      }
      return null;
    };
    // An excluded line counts nothing: only included lines are the other side of a pair.
    const partnersOf = (id: string) => (pairsOf.get(id) ?? []).filter(({ other }) => !other.is_excluded);
    // Enlarged plans (TI-684, D14: « à indice cohérent, le détail agrandi fait foi dans son périmètre »). A line
    // yields when every included line that draws it again is on an enlarged plan of its page: the correction is then
    // its own, whatever those lines settle between them, and it joins no group. It never yields when it is applied (it
    // is never called to change: the pair stays with the current line, as with any applied partner), when it has a
    // copy on a plan of its own scale or a coarser one (it settles as before), or when it could be one run with a line
    // of a page that shares no frame (« zones non recalées » is then its result, and nothing would carry the pair).
    // Read on included lines only: an excluded line is shown as it would stand if it came back.
    const enlarges = (detail: ZoneLine, overview: ZoneLine) => {
      const finest = pages.get(detail.page_key);
      const coarsest = pages.get(overview.page_key);
      return !finest?.revisionIssues?.length && !coarsest?.revisionIssues?.length
        && isEnlargedPlan(finest?.denominator, coarsest?.denominator);
    };
    const yielding = new Map<string, boolean>();
    const yieldsAlone = (line: ZoneLine) => !line.frozen && !unregistered.has(line.id) && partnersOf(line.id).every(({ other }) => enlarges(other, line));
    // A page read again (TI-682, lot D) yields with all its included readings or not at all: an applied first reading never
    // yields, and the second yielding alone would let a reduction of the enlarged plan and of the second reading both pass,
    // the run counted nowhere once the second replaces the first. They then stay in one group, as before.
    const yields = (line: ZoneLine) => {
      if (!yielding.has(line.id)) {
        yielding.set(line.id, yieldsAlone(line) && (twinsOf.get(line.id) ?? []).every((twin) => twin.is_excluded || yieldsAlone(twin)));
      }
      return yielding.get(line.id) as boolean;
    };
    /** What the other line of a pair is to this one: on the enlarged plan this line yields to, on the overview that yields to this line, or neither. */
    const planOf = (line: ZoneLine, other: ZoneLine): ZoneOverlapPlan | undefined =>
      enlarges(other, line) && yields(line) ? "enlarged" : enlarges(line, other) && yields(other) ? "overview" : undefined;
    // The partners a line settles with as before: neither plan prevails.
    const peersOf = (line: ZoneLine) => partnersOf(line.id).filter(({ other }) => planOf(line, other) === undefined);
    // What partners cover of a line: with each partner, its continuous stretches of at least that pair's minimum; with
    // a copy read differently, the stretches no line of the same reading explains.
    const coveredOf = (line: ZoneLine, partners: readonly ZoneLine[]) => coveredBy(overlapLine(line),
      partners.filter((other) => !contradicted.get(line.id)?.has(other.id)).map((other) => ({ line: overlapLine(other),
        frames: framesOf(line.page_key, other.page_key), minimum: minimumOf(line.page_key, other.page_key) })), coverage,
      partners.flatMap((other) => contradicted.get(line.id)?.get(other.id) ?? []));
    // Groups of duplicates: included lines joined by pairs.
    const parent = new Map<string, string>();
    const find = (id: string): string => {
      let root = id;
      while (parent.has(root) && parent.get(root) !== root) root = parent.get(root) as string;
      if (root !== id) parent.set(id, root);
      return root;
    };
    for (const pair of zonePairs) {
      const [leftLine, rightLine] = [byId.get(pair.left) as ZoneLine, byId.get(pair.right) as ZoneLine];
      // A line that yields to an enlarged plan is in no group: its pairs are its own to settle.
      if (leftLine.is_excluded || rightLine.is_excluded || planOf(leftLine, rightLine) !== undefined) continue;
      const [left, right] = [find(pair.left), find(pair.right)];
      if (left !== right) parent.set(left, right);
    }
    const groupSize = new Map<string, number>();
    for (const line of levelLines) {
      if (!line.is_excluded && peersOf(line).length > 0) groupSize.set(find(line.id), (groupSize.get(find(line.id)) ?? 0) + 1);
    }
    /**
     * A line's group and whether it is counted once. A reduction says how much a line removed, never where: it settles
     * an isolated pair (settlePair), never a group of three lines or more, whose lines stay failed until each is
     * excluded or accepted; `overlap_m` is then what other lines draw of the line. An excluded line is shown as it
     * would stand if it came back, with its partners and their groups.
     */
    type Entry = ReturnType<typeof partnersOf>[number];
    const peerOutcome = (line: ZoneLine, partners: readonly Entry[]) => {
      const roots = new Set(partners.map(({ other }) => find(other.id)));
      const size = line.is_excluded ? 1 + [...roots].reduce((sum, root) => sum + (groupSize.get(root) ?? 1), 0) : groupSize.get(find(line.id)) ?? 1;
      if (size === 2) {
        const [{ other, overlap_m }] = partners;
        return { size, ...settlePair(overlap_m, [duplicateReduction(line, other), duplicateReduction(other, line)]) };
      }
      return { size, settled: false, deficit_m: coveredOf(line, partners.map(({ other }) => other)) };
    };
    /**
     * A line that yields removes what the enlarged plans draw of it: the union of what they draw, by its own reduction
     * alone (theirs may settle the pairs they form between them, and a reduction never says where). With a single
     * enlarged line that has no other copy, the pair settles as any pair: either reduction removes the common length
     * (a detail reduced before its job was applied still counts). `returning`: an excluded line of an enlarged plan,
     * shown as it would stand if it came back.
     */
    const yielded = new Map<string, ReturnType<typeof settlePair>>();
    const isolatedPartner = (line: ZoneLine, partners: readonly Entry[]) => partners.length === 1
      && partnersOf(partners[0].other.id).every(({ other }) => other.id === line.id);
    /** What the enlarged plans draw of a line that yields, and the reduction its single partner without other copy carries. */
    const yieldTerms = (line: ZoneLine, partners: readonly Entry[]) => {
      const [first] = partners;
      return { drawn: partners.length === 1 ? first.overlap_m : coveredOf(line, partners.map(({ other }) => other)),
        own: partners.length === 1 ? duplicateReduction(line, first.other) : legacyReduction(line),
        carried: isolatedPartner(line, partners) ? duplicateReduction(first.other, line) : 0 };
    };
    const yieldOf = (line: ZoneLine, returning?: Entry) => {
      const cached = returning ? undefined : yielded.get(line.id);
      if (cached) return cached;
      const { drawn, own, carried } = yieldTerms(line, returning ? [...partnersOf(line.id), returning] : partnersOf(line.id));
      const outcome = settlePair(drawn, [own, carried]);
      if (!returning) yielded.set(line.id, outcome);
      return outcome;
    };
    const duplicateDetails = (line: ZoneLine, partners: readonly Entry[]) => {
      const other = partners.length === 1 ? partners[0].other : null;
      const target = other ? duplicateTarget(line, other) : null;
      const partnerTarget = other ? duplicateTarget(other, line) : null;
      // The other line may already have removed this length. A targeted debit still requires review
      // if either target changed, or a detail's withdrawal is no longer credited to an isolated pair.
      const uncertain = hasUnattributedReduction(line) || partners.some((partner) => hasUnattributedReduction(partner.other))
        || partners.some(({ other }) => coverageConflictsWith(line, other) || coverageConflictsWith(other, line))
        || (other !== null && target !== null && partnerTarget !== null && (
          hasOtherDuplicateReduction(line, target) || hasOtherDuplicateReduction(other, partnerTarget)
          || (yields(line) && !isolatedPartner(line, partners) && removedForTarget(other.quantity_reductions ?? [], partnerTarget) > 0)
        ));
      const reduction = !uncertain && target ? reductionDetails(line, target) : {};
      // With only this pair on both sides, the overview (or either at equal scale) owes the same common length
      // whether the detail has priority or the pair is treated as an ordinary overlap.
      const revisionIndependent = reduction.reduction_target && other
        && partnersOf(line.id).length === 1 && isolatedPartner(line, partners)
        && !isEnlargedPlan(pages.get(line.page_key)?.denominator, pages.get(other.page_key)?.denominator);
      return { duplicate_reduction_uncertain: uncertain, ...reduction,
        ...(revisionIndependent ? { duplicate_revision_independent: true as const } : {}) };
    };

    for (const line of levelLines) {
      const zone = pages.get(line.page_key)?.zone ?? null;
      if (unregistered.has(line.id)) {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_UNREGISTERED",
          `Zones non recalées : les plans du niveau ${level} ne se superposent pas de façon fiable, un tronçon peut y être compté deux fois.`,
          { level }));
        continue;
      }
      const all = partnersOf(line.id);
      if (all.length === 0 && (twinsOf.get(line.id) ?? []).some((other) => !other.is_excluded)) {
        // Its only copies are on its own page read again by another takeoff (an excluded one counts nothing).
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_SAME_PAGE",
          `Même page de plan lue par un autre métré de la version : ce n’est pas un doublon entre zones. À l’application, « Pages déjà au devis » remplace la mesure précédente ou garde les deux.`,
          { level }));
        continue;
      }
      if (all.length === 0) {
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_NONE",
          `Aucun tronçon commun avec une autre page du niveau ${level}.`, { level }));
        continue;
      }
      const listed = (entries: readonly Entry[], resolved: boolean): ZoneOverlapPartner[] => entries.map(({ other, overlap_m }) => {
        const [differs, plan] = [differsOf(line.id, other.id), planOf(line, other)];
        return { item_id: other.id, job_id: other.job_id, zone: pages.get(other.page_key)?.zone ?? null, designation: other.designation,
          overlap_m, resolved, ...(differs ? { differs } : {}), ...(plan ? { plan } : {}) };
      }).sort((left, right) => right.overlap_m - left.overlap_m || byText(left.item_id, right.item_id));
      const described = (entries: readonly ZoneOverlapPartner[]) => entries.map((partner) =>
        `${metres(partner.overlap_m)} avec « ${partner.designation} »${partner.zone ? ` (${partner.zone})` : ""}${
          partner.differs ? `, lu autrement (${partner.differs.map((difference) => ZONE_OVERLAP_DIFFERENCE_LABELS[difference]).join(", ")})` : ""}`).join(", ");
      const zonesOf = (entries: readonly ZoneOverlapPartner[]) => entries.map((partner) => partner.zone ?? "une autre page").join(", ");
      const checkQuantities = "Un retrait peut déjà couvrir cette longueur. Vérifiez les quantités des lignes concernées.";
      if (yields(line)) {
        // Every copy of the line is on an enlarged plan, which prevails: the line carries the correction.
        const outcome = yieldOf(line);
        const partners = listed(all, outcome.settled);
        if (outcome.settled) {
          push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_RESOLVED",
            `Longueur commune avec le plan agrandi (${zonesOf(partners)}) déjà retirée.`, { level, partners }));
        } else {
          const reduction = duplicateDetails(line, all);
          push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
            `Tronçon du plan d’ensemble dessiné aussi sur un plan agrandi du niveau ${level} : ${described(partners)}. ${reduction.duplicate_reduction_uncertain
              ? checkQuantities : `Le plan agrandi fait foi dans son périmètre : cette ligne garde encore ${metres(outcome.deficit_m)} qu’il dessine, retirez cette longueur de cette ligne, ou excluez-la si elle est entièrement en double.`}${
              partners.some((partner) => partner.differs) ? " Pour une copie lue autrement, la lecture du plan agrandi fait foi ; si ce sont deux tuyaux distincts, acceptez (V) chaque ligne une fois vérifiée." : ""}`,
            { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
        }
        continue;
      }
      // The line's peers settle with it as before. Its copies on an overview that yields to it are that overview's to
      // remove: the line fails with them until then (a duplicate never settles by itself), and names only what is open.
      const included = all.filter(({ other }) => planOf(line, other) === undefined);
      const yieldTo = (entry: Entry) => yieldOf(entry.other, line.is_excluded ? { other: line, overlap_m: entry.overlap_m } : undefined);
      const pending = all.filter((entry) => planOf(line, entry.other) === "overview" && !yieldTo(entry).settled);
      const outcome = included.length > 0 ? peerOutcome(line, included) : { size: 1, settled: true, deficit_m: 0 };
      if (outcome.settled && pending.length === 0) {
        const partners = listed(all, true);
        push(results, line.id, result("zone_overlap", "pass", "ZONE_OVERLAP_RESOLVED", included.length === all.length
          ? `Longueur commune avec ${zonesOf(partners)} déjà retirée par les réductions des deux lignes.`
          : `Longueur commune avec ${zonesOf(partners)} déjà retirée.`, { level, partners }));
        continue;
      }
      if (outcome.settled) {
        const partners = listed(pending, false);
        const [first] = pending;
        const drawn = pending.length === 1 ? Math.min(first.overlap_m, yieldTo(first).deficit_m) : coveredOf(line, pending.map(({ other }) => other));
        const { duplicate_reduction_uncertain } = duplicateDetails(line, pending);
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné aussi sur le plan d’ensemble du niveau ${level} : ${described(partners)}. ${duplicate_reduction_uncertain
            ? checkQuantities : "Ce plan agrandi fait foi dans son périmètre : la longueur commune se retire de la ligne du plan d’ensemble, pas de celle-ci."}${
            partners.some((partner) => partner.differs) ? " Pour une copie lue autrement, la lecture de ce plan fait foi ; si ce sont deux tuyaux distincts, acceptez (V) chaque ligne une fois vérifiée." : ""}`,
          { level, partners, partner_count: partners.length, overlap_m: drawn, duplicate_reduction_uncertain }));
        continue;
      }
      const peers = listed(included, false);
      const partners = [...peers, ...listed(pending, false)];
      const reduction = duplicateDetails(line, included);
      const where = described(peers);
      const readDifferently = peers.some((partner) => partner.differs);
      const overviews = pending.length > 0 ? ` Sa copie sur le plan d’ensemble (${described(listed(pending, false))}) se retire de la ligne du plan d’ensemble.` : "";
      if (outcome.size === 2 && reduction.duplicate_reduction_uncertain) {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné au même endroit sur une autre page du niveau ${level} : ${where}. ${checkQuantities}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
      } else if (outcome.size === 2 && readDifferently) {
        // One run counted twice with a wrong reading, or two pipes drawn over each other: the rule cannot tell.
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné au même endroit sur une autre page du niveau ${level}${zone ? ` que ${zone}` : ""} : ${where}. Si c’est le même tronçon, la version compte encore ${metres(outcome.deficit_m)} deux fois et l’une des deux lectures est fausse : ${included[0].other.frozen && !line.frozen
            ? `retirez cette longueur de cette ligne (« ${included[0].other.designation} » est dans un job appliqué), ou excluez-la si elle est mal lue.`
            : "retirez cette longueur d’une des lignes, ou excluez la ligne mal lue."} Si ce sont deux tuyaux distincts, acceptez (V) chaque ligne une fois vérifiée.${overviews}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
      } else if (outcome.size === 2) {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon compté aussi sur une autre page du niveau ${level}${zone ? ` que ${zone}` : ""} : ${where}. La version compte encore ${metres(outcome.deficit_m)} deux fois : ${included[0].other.frozen && !line.frozen
            ? `retirez cette longueur de cette ligne (« ${included[0].other.designation} » est dans un job appliqué), ou excluez-la si elle est entièrement en double.`
            : "retirez cette longueur d’une des lignes, ou excluez une ligne entièrement en double."}${overviews}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, ...reduction }));
      } else {
        push(results, line.id, result("zone_overlap", "fail", "ZONE_OVERLAP_DUPLICATE",
          `Tronçon dessiné aussi sur d’autres pages du niveau ${level}${zone ? ` que ${zone}` : ""} : ${where}, soit ${metres(outcome.deficit_m)} de cette ligne. ${outcome.size} lignes se recouvrent : une correction de quantité ne règle pas un groupe de plus de deux lignes. ${reduction.duplicate_reduction_uncertain
            ? checkQuantities : "Excluez chaque ligne entièrement en double, ou acceptez (V) chaque ligne une fois vérifiée."}${
            readDifferently ? " Une copie lue autrement est soit le même tronçon mal lu, soit un autre tuyau dessiné au même endroit." : ""}${overviews}`,
          { level, partners, partner_count: partners.length, overlap_m: outcome.deficit_m, group_size: outcome.size,
            duplicate_reduction_uncertain: reduction.duplicate_reduction_uncertain }));
      }
    }

    // Coverage (TI-684, D14: « le détail agrandi fait foi dans son périmètre, et le plan d'ensemble contrôle la
    // couverture »). A line of an overview is read against the enlarged plans of its page that share its frame:
    // - a recognizable building outline bounds each network drawn within it, including excluded lines. If the
    //   registration anchors cannot establish an outline, use the historical bounds of the network;
    // - what the enlarged plans draw of the line: its copies there, of its reading or read differently, excluded or
    //   not (an exclusion settles a quantity, the run is still drawn);
    // - what is left inside the perimeters is a run the enlarged plan does not draw: one its reading missed, or a copy
    //   drawn too far from its twin for a duplicate. The line fails until its own targeted reduction removes that length
    //   or until it is accepted. An old untargeted reduction is counted past what its duplicates take of it;
    // - an excluded line counts nothing and has no result (two excluded lines are not compared: what the enlarged plan
    //   draws of it would not be whole).
    /**
     * What the duplicates of a line take of its reduction, and whether another line's reduction settled part of them:
     * - a line that yields: what the enlarged plans draw of it, less what its single partner without other copy removed;
     * - its copy on an overview that yields to it: nothing, unless they are two lines alone (either reduction then
     *   settles the pair: the line owes what the overview's did not remove);
     * - an isolated pair of peers: the common length less what the other line removed;
     * - « what the other line removed » is its reduction past its own uncovered run (`credit`);
     * - a group of three lines or more, which no reduction settles: all its peers draw of the line.
     */
    // What the other line of a pair removed of it: its reduction past its own uncovered run, which it pays first. Two
    // lines never each count the other's whole reduction (both would settle with too little removed).
    const credit = (other: ZoneLine) => Math.max(0, legacyReduction(other) - (uncoveredOf.get(other.id) ?? 0));
    const owedBy = (line: ZoneLine): { owed: number; shared: boolean } => {
      const partners = partnersOf(line.id);
      if (partners.length === 0) return { owed: 0, shared: false };
      const shareOf = ({ other, overlap_m }: Entry) => ({ owed: pairShare(overlap_m, credit(other)), shared: credit(other) > 0 });
      if (yields(line)) {
        const { drawn, carried } = yieldTerms(line, partners);
        // `carried`: the reduction of its single partner without other copy, the only one that counts for the pair.
        return carried > 0 ? shareOf({ other: partners[0].other, overlap_m: drawn }) : { owed: drawn, shared: false };
      }
      const peers = peersOf(line);
      if (peers.length === 0) {
        const alone = partners.length === 1 && partnersOf(partners[0].other.id).length === 1;
        return alone ? shareOf(partners[0]) : { owed: 0, shared: false };
      }
      if (peers.length === 1 && groupSize.get(find(line.id)) === 2) return shareOf(peers[0]);
      return { owed: coveredOf(line, peers.map(({ other }) => other)), shared: false };
    };
    for (const { line, length, concerned, uncovered, target } of open) {
      const zones = [...new Set(concerned.map((plan) => plan.zone ?? "une autre page"))].sort(byText).join(", ");
      const { owed, shared } = line.quantity_reductions === undefined ? owedBy(line) : { owed: 0, shared: false };
      const removed = line.quantity_reductions === undefined ? legacyReduction(line)
        : target ? removedForTarget(line.quantity_reductions, target) : 0;
      const outcome = settleCoverage(length, removed, owed, shared);
      if (outcome.settled) {
        push(results, line.id, result("zone_coverage", "pass", "ZONE_COVERAGE_RESOLVED",
          `Longueur que le plan agrandi (${zones}) ne dessine pas déjà retirée de cette ligne.`, { level }));
        continue;
      }
      // What the line's duplicates still take of a reduction, to the millimetre: the review offers none before.
      const left = Math.max(0, Math.round((owed - removed) * 1000) / 1000);
      // What a V accepts: these plans and this length. Another plan, or another length, is a failure nobody saw.
      const key = sha256Hex(JSON.stringify({ plans: concerned.map((plan) => plan.key).sort(byText),
        uncovered_mm: Math.round(length * 1000) }));
      const conflict = duplicateConflictWith(line, uncovered);
      const guidance = conflict === "unproven"
        ? "Le tracé d’un retrait pour doublon précédent ne peut plus être confirmé. Vérifiez les quantités des lignes concernées."
        : conflict === "overlap"
          ? "Un retrait pour doublon peut déjà couvrir cette longueur. Vérifiez les quantités des lignes concernées."
          : `Le plan agrandi fait foi dans son périmètre : retirez cette longueur de cette ligne si le tronçon n’existe pas${
            left > 0 ? " (une réduction retire d’abord ses doublons)" : ""}, ou acceptez (V) la ligne une fois vérifié que le tronçon existe et manque au plan agrandi.`;
      push(results, line.id, result("zone_coverage", "fail", "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN",
        `Tronçon du plan d’ensemble que le plan agrandi (${zones}) ne dessine pas : ${metres(length)} de cette ligne sont dans son périmètre au niveau ${level} sans y être dessinés${
          outcome.deficit_m < length ? `, dont ${metres(outcome.deficit_m)} encore comptés` : ""}. ${guidance}`,
        { level, uncovered_m: outcome.deficit_m, ...(left > 0 ? { owed_m: left } : {}), quantity_context_key: line.quantity_reductions !== undefined && target ? target.geometry_key : key,
          ...(target && !conflict ? reductionDetails(line, target) : {}) }));
    }
    for (const [id, issues] of revisionIssues) {
      const warning = planRevisionWarning([...issues]);
      push(results, id, result("plan_revision", "fail", "PLAN_REVISION_CONFLICT", warning.reason,
        { quantity_context_key: warning.key, plan_revision_issues: warning.proof }));
    }
  }
  return { transforms, registrations };
}
