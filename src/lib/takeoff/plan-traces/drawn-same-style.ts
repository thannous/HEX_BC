import { walkIncomplete, type DrawnRun } from "@/lib/takeoff/plan-traces/drawn-run";
import { placeOnPolyline } from "@/lib/takeoff/plan-traces/drawn-polyline";
import { DRAWN_SELECTION_REFUSALS, DRAWN_SELECTION_RULES, ON_RUN_PT, runKey, type SelectionContext } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { DRAWN_STROKES_LIMITS, type DrawnStrokeStyle } from "@/lib/takeoff/plan-traces/drawn-strokes";

/**
 * « Tout ce qui est dessiné ainsi » : from a run, every run of the page drawn with the same pen, each as its own run,
 * and their total length. The pen is the style the reader records (drawn-strokes.ts: colour, width, dashed or not, and
 * the named layer): two pipes of one pen on two layers, existing and new, are two drawings, as for a run.
 *
 * - Every segment of the style is taken once: a segment that tees cut is taken piece by piece, the run through each
 *   piece being the one a click there takes. A run drawn twice is listed once.
 * - The run given comes first, the others longest first (then by their first segment), so that the list is the same
 *   from one call to the next.
 * - If a walk stops at its bound, refuse the group. Starting again from an uncovered segment can retrace the same line.
 * - Past `sameStyle.runs` runs, nothing is kept and a refusal says so: a pen drawing that many separate runs hatches or
 *   letters, it is not one network to measure.
 * - A run too detailed to be kept within the length budget (DrawnRun.unfit) is left out of the runs and the total, and
 *   counted in `tooDetailed` for the screen to say: never shortened, never left out silently.
 * - It walks in slices like the stroke reader (DRAWN_STROKES_LIMITS.sliceMs), giving the event loop back between them,
 *   so that a dense page does not freeze the tab; an aborted signal stops it with its reason.
 */

export type DrawnSameStyleResult =
  | {
    status: "selected"; styleIndex: number; style: DrawnStrokeStyle; runs: DrawnRun[]; length: number;
    /** Runs of the pen left out, too detailed to be followed (DRAWN_SELECTION_REFUSALS.tooDetailedLeftOutOne / Many). */
    tooDetailed: number;
    excluded?: DrawnRun[];
  }
  | { status: "too_many"; refusal: string; limit: number }
  | { status: "incomplete"; refusal: string };

export type DrawnSameStyleOptions = {
  /** Overrides DRAWN_SELECTION_RULES.sameStyle.runs (the tests use a small one). */
  maxRuns?: number;
  sliceMs?: number;
  pause?: () => Promise<void>;
  signal?: AbortSignal;
  now?: () => number;
};

/** Units of work (segments looked at, runs walked) between two looks at the clock. */
const WORK_BETWEEN_CHECKS = 512;

export function* walkSameStyle(context: SelectionContext, seed: DrawnRun, maxRuns = DRAWN_SELECTION_RULES.sameStyle.runs as number):
  Generator<void, DrawnSameStyleResult, void> {
  if (walkIncomplete(seed.ends)) return { status: "incomplete", refusal: DRAWN_SELECTION_REFUSALS.incomplete };
  const { core, strokes } = context;
  const xy = strokes.segments;
  const style = seed.styleIndex;
  const tees = new Map<number, number[]>();
  const teesOn = (segment: number) => {
    let found = tees.get(segment);
    if (!found) {
      found = core.teesOn(segment);
      tees.set(segment, found);
    }
    return found;
  };
  const whole = new Uint8Array(strokes.count);
  const pieces = new Map<number, boolean[]>();
  const pointAt = (segment: number, t: number) => ({
    x: xy[4 * segment] + t * (xy[4 * segment + 2] - xy[4 * segment]), y: xy[4 * segment + 1] + t * (xy[4 * segment + 3] - xy[4 * segment + 1]),
  });
  const middles = (segment: number) => {
    const bounds = [0, ...teesOn(segment), 1];
    return bounds.slice(1).map((end, index) => (bounds[index] + end) / 2);
  };
  let work = 0;
  // The pieces of its segments a run covers: a segment without tees whole; one cut by tees, the pieces on its line.
  const separate = new Set<number>();
  const cover = (run: DrawnRun) => {
    for (const id of run.separateDashes ?? []) separate.add(id);
    let overlaps = false;
    for (const segment of run.segments) {
      work += 1;
      const cuts = teesOn(segment);
      if (cuts.length === 0) {
        if (whole[segment]) overlaps = true;
        whole[segment] = 1;
        continue;
      }
      const done = pieces.get(segment) ?? cuts.map(() => false).concat(false);
      middles(segment).forEach((t, index) => {
        if (placeOnPolyline(run.points, pointAt(segment, t)).distance > ON_RUN_PT) return;
        if (done[index]) overlaps = true;
        done[index] = true;
      });
      pieces.set(segment, done);
    }
    return overlaps;
  };

  const runs: DrawnRun[] = [seed];
  const keys = new Set([runKey(seed)]);
  cover(seed);
  for (let segment = 0; segment < strokes.count; segment += 1) {
    if (++work >= WORK_BETWEEN_CHECKS) {
      work = 0;
      yield;
    }
    if (strokes.styleOf[segment] !== style || whole[segment]) continue;
    const parameters = middles(segment);
    for (let index = 0; index < parameters.length; index += 1) {
      if (parameters.length === 1 ? whole[segment] : pieces.get(segment)?.[index]) continue;
      const t = parameters[index];
      const run = core.runFrom({ segment, t, ...pointAt(segment, t), distance: 0 }, separate.has(segment));
      if (walkIncomplete(run.ends)) return { status: "incomplete", refusal: DRAWN_SELECTION_REFUSALS.incomplete };
      work += run.segments.length;
      const overlaps = cover(run);
      if (parameters.length === 1) whole[segment] = 1;
      else {
        const done = pieces.get(segment) ?? parameters.map(() => false);
        done[index] = true;
        pieces.set(segment, done);
      }
      const key = runKey(run);
      if (keys.has(key)) continue;
      // Two different walks can disagree on a dash pitch. A shared printed
      // portion must never enter the quantity twice, whatever the first click.
      if (overlaps) return { status: "incomplete", refusal: DRAWN_SELECTION_REFUSALS.overlappingRuns };
      keys.add(key);
      runs.push(run);
      if (runs.length > maxRuns) return { status: "too_many", refusal: DRAWN_SELECTION_REFUSALS.tooManyRuns, limit: maxRuns };
    }
  }
  const [first, ...others] = runs;
  others.sort((a, b) => b.length - a.length || (a.segments[0] ?? 0) - (b.segments[0] ?? 0));
  const ordered = [first, ...others].filter((run) => !run.unfit);
  const excluded: DrawnRun[] = [];
  const included = ordered.filter(run => {
    if (!context.exclusion?.(run)) return true;
    excluded.push(run);
    return false;
  });
  return { status: "selected", styleIndex: style, style: strokes.styles[style], runs: included,
    length: included.reduce((sum, run) => sum + run.length, 0), ...(excluded.length && { excluded }),
    tooDetailed: runs.length - ordered.length };
}

export function sameStyleNow(context: SelectionContext, seed: DrawnRun, options: Pick<DrawnSameStyleOptions, "maxRuns"> = {}): DrawnSameStyleResult {
  const walk = walkSameStyle(context, seed, options.maxRuns);
  for (;;) {
    const step = walk.next();
    if (step.done) return step.value;
  }
}

const giveBack = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function sameStyle(context: SelectionContext, seed: DrawnRun, options: DrawnSameStyleOptions = {}): Promise<DrawnSameStyleResult> {
  const sliceMs = options.sliceMs ?? DRAWN_STROKES_LIMITS.sliceMs;
  const pause = options.pause ?? giveBack;
  const now = options.now ?? (() => performance.now());
  const walk = walkSameStyle(context, seed, options.maxRuns);
  let sliceStart = now();
  for (;;) {
    options.signal?.throwIfAborted();
    const step = walk.next();
    if (step.done) return step.value;
    if (now() - sliceStart >= sliceMs) {
      await pause();
      sliceStart = now();
    }
  }
}
