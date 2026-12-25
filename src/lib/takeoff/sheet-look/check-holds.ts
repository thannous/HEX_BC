import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { isUnselectedVectorReading } from "@/lib/takeoff/vectors/alternatives";
import { EXTENTS_TO_CHECK } from "@/lib/takeoff/vectors/items";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { isRepeated, linePrint, type CheckResult, type DrawingDoubt } from "./check-answer";
import type { DrawingCheckView } from "./check-contracts";
import { numberDrawing, type CountedLine } from "./pieces";
import { DRAWING_CHECK } from "./reader";

/** What a check still says, once the takeoff has been worked on. Pure: nothing is written, and what no longer holds is only no longer said. */

/** A line as it is stored: what `planCheck` reads of it, and where the member stands with it. */
export type StoredLine = CountedLine & { state: { is_excluded: boolean; is_verified: boolean; verified_at: string | null; exclusion_reason: string | null; metadata: unknown } };

/**
 * The lines a check is about, when it is asked and each time it is read again: what a member included, whatever its name says, and
 * what nobody has decided yet, unless the reading itself holds it. A line without a size, the only kind asked about, arrives undecided.
 */
export const linesThatCount = (lines: readonly StoredLine[]) => lines.filter(({ item, geometry, state }) => geometry.kind === "network" && (!state.is_excluded
  || ((isUnselectedVectorReading(state) || takeoffArrivalReview(state) !== null) && (geometry.proposed === true || !EXTENTS_TO_CHECK.some((words) => item.designation.includes(words))))));

type Held = { doubt: DrawingDoubt; metres: number };
/** What is left of a check, its doubts not yet compared with those of the other sheets. */
export type Reread = Omit<NonNullable<DrawingCheckView["found"]>, "doubts" | "waiting"> & { held: Held[] };

const sum = (of: ReadonlyArray<{ metres: number }>) => of.reduce((total, { metres }) => total + metres, 0);

/**
 * A line keeps its doubt while it counts, says and draws what it did, and nobody accepted it since: a line accepted before the answer
 * came answers nothing, and including one is not accepting it. What was counted several times is looked at again among the lines that
 * count today, for the stored result does not name the other line: set aside, it takes the doubt with it.
 * `earlier`: the good checks of the sheet before this one, the latest first. A correction leaves the strokes as they are: asked again,
 * Claude may well say the same of them, and what a member accepted after the first time stays answered.
 */
export function rereadCheck({ result, finishedAt }: { result: CheckResult; finishedAt: string }, page: Pick<VectorPageRecord, "scale">, stored: readonly StoredLine[],
  earlier: ReadonlyArray<{ result?: CheckResult; finishedAt: string }> = []): Reread {
  const now = linesThatCount(stored), counted = new Map(now.map((line) => [line.id, line]));
  const holds = ({ kind, network }: DrawingDoubt, { id, print, strokes }: DrawingDoubt["lines"][number]) => {
    const line = counted.get(id);
    if (!line || linePrint(line) !== print) return false;
    const first = earlier.findLast((one) => one.result?.doubts.some((doubt) => doubt.kind === kind && doubt.network === network
      && doubt.lines.some((other) => other.id === id && strokes.every((index) => other.strokes.includes(index)))));
    return !(line.state.is_verified && line.state.verified_at !== null && Date.parse(line.state.verified_at) > Date.parse(first?.finishedAt ?? finishedAt));
  };
  const left = result.doubts.map((doubt) => ({ ...doubt, lines: doubt.lines.filter((line) => holds(doubt, line)) }));
  const repeated = new Map<string, Map<number, number>>();
  if (left.some(({ kind, lines }) => kind === "repeated" && lines.length > 0)) {
    for (const stroke of numberDrawing(page, now).strokes) {
      if (isRepeated(stroke)) repeated.set(stroke.line.id, (repeated.get(stroke.line.id) ?? new Map()).set(stroke.index, stroke.repeated_m));
    }
  }
  const held = left.map((doubt): DrawingDoubt => (doubt.kind !== "repeated" ? doubt : { ...doubt, lines: doubt.lines.flatMap((line) => {
    const today = repeated.get(line.id), strokes = line.strokes.filter((index) => today?.has(index));
    return strokes.length ? [{ ...line, strokes, metres: strokes.reduce((total, index) => total + today!.get(index)!, 0) }] : [];
  }) })).filter(({ lines }) => lines.length > 0).map((doubt) => ({ doubt, metres: sum(doubt.lines) }));
  const { others, lengths: { counted: shown, asked, unsure } } = result, all = sum(held) + others.metres, lengths = { shown, asked, unsure };
  // Judged on what still holds: a sheet whose lines were corrected lists the rest. What was paid for is not lost for good, not even
  // when those that are not listed weigh that much: they name no line, and nothing a member does would settle them.
  if (held.length > 0 && 2 * all > shown) return { held: [], tooMany: true, changed: 0, others: { count: held.length + others.count, metres: all }, lengths };
  return { held, tooMany: false, changed: result.doubts.length - held.length, others, lengths };
}

/** What each sheet of a reading shows: the longest doubts of them all, the others wait for one of these to be settled. */
export function tenOfReading(pages: readonly Reread[]): NonNullable<DrawingCheckView["found"]>[] {
  const listed = pages.flatMap(({ held }) => held).sort((a, b) => b.metres - a.metres).slice(0, DRAWING_CHECK.maxDoubtsOfReading);
  return pages.map(({ held, ...rest }) => {
    const own = listed.filter((one) => held.includes(one));
    // Of what is counted several times, the length is more than there is to take away: it orders the doubts, and is not told.
    return { ...rest, waiting: held.length - own.length, doubts: own.map(({ doubt: { lines, ...doubt } }) => (
      { ...doubt, lines: lines.map(({ id, metres, strokes }) => ({ id, metres: doubt.kind === "repeated" ? null : metres, strokes })) })) };
  });
}
