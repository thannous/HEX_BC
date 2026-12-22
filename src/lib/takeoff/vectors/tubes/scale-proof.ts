import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import type { Strokes } from "@/lib/takeoff/vectors/tubes/rails";
import { chooseSizeSystems, DENOMINATOR_MIN, matchingPairs, readPipeDrawing, type SizedLabel } from "@/lib/takeoff/vectors/tubes/tube-labels";

// The scale a plan's own pipes prove: at the right one, the edges a size label points at are spaced by the outer
// diameter of that size, whatever the size. A sheet printed on another format than its title block says, without any
// dimension to check it, proves its scale this way.

/** Scales a pipe layout is drawn at. */
const DENOMINATORS = [DENOMINATOR_MIN, 25, 50, 75, 100, 125, 150, 200] as const;
/** Two scales in a ratio two apart confuse a few sizes (DN 50 at 1/50 is as wide as DN 100 at 1/100), never most. */
const LEAD = 2;
/** Walls, texts and fittings in black or grey are of any width: a label matched by them alone proves half as much. */
const NEUTRAL_WEIGHT = 0.5;
/** A calibration measured by hand may give 1/50.3. */
const SAME_SCALE = 0.05;
/** Labels pointing at a pipe that a proof needs, with a printed scale and without. */
export const PRINTED_LABELS_MIN = 5;
const UNPRINTED_LABELS_MIN = 12;

export type DiameterProof = {
  denominator: number;
  /** Labels pointing at a pipe as wide as they print, at this scale and at the next best one. */
  matched: number;
  runner_up: number;
  labels: number;
};

export function proveScale(labels: readonly SizedLabel[], printed: number | null, { pens, grid }: Pick<Strokes, "pens" | "grid">): DiameterProof | null {
  const pointed = labels.filter(({ pairs }) => pairs.length);
  if (pointed.length < PRINTED_LABELS_MIN) return null;
  const others = DENOMINATORS.filter((denominator) => printed === null || Math.abs(denominator / printed - 1) > SAME_SCALE);
  const read = [...(printed === null ? [] : [printed]), ...others].map((denominator) => {
    const { systems } = chooseSizeSystems(pointed, denominator, grid);
    const found = pointed.flatMap((label) => {
      const pairs = matchingPairs(label, systems.of(label), denominator, grid)?.pairs ?? [];
      return pairs.length ? [{ dn: label.dn, weight: pairs.some(({ pen }) => !pens[pen].neutral) ? 1 : NEUTRAL_WEIGHT }] : [];
    });
    return { denominator, matched: found.length, weight: found.reduce((sum, { weight }) => sum + weight, 0), sizes: new Set(found.map(({ dn }) => dn)).size };
  }).sort((left, right) => right.weight - left.weight);
  const [best, next] = read;
  if (best.matched < (printed === null ? UNPRINTED_LABELS_MIN : PRINTED_LABELS_MIN) || best.weight < LEAD * next.weight) return null;
  if (printed !== null && best.denominator !== printed) return null;
  // One size alone may be a habit of the drawing, not a pipe.
  return best.sizes < 2 ? null : { denominator: best.denominator, matched: best.matched, runner_up: next.matched, labels: pointed.length };
}

/** The same proof from the page itself, before anything tells what its strokes draw. */
export function provePageScale(model: PageModel, labels: readonly LabelBlock[], printed: number | null): DiameterProof | null {
  const { strokes, labels: sized } = readPipeDrawing(model, labels);
  return proveScale(sized, printed, strokes);
}
