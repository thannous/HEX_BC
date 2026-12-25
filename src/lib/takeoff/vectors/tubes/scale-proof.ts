import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { sewerMaterial } from "@/lib/takeoff/vectors/tubes/outer-diameters";
import type { Strokes } from "@/lib/takeoff/vectors/tubes/rails";
import { pensOfStrays } from "@/lib/takeoff/vectors/tubes/stray-pens";
import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";
import { chooseSizeSystems, DENOMINATOR_MIN, matchingPairs, pointsAtPair, readPipeDrawing, roundingOf, widthPairs, type SizedLabel } from "@/lib/takeoff/vectors/tubes/tube-labels";

// The scale a plan's own pipes prove: at the right one, the edges a size label points at are spaced by the outer
// diameter of that size, whatever the size. A sheet printed on another format than its title block says, without any
// dimension to check it, proves its scale this way.

/** Scales a pipe layout is drawn at. */
const DENOMINATORS = [DENOMINATOR_MIN, 25, 50, 75, 100, 125, 150, 200] as const;
/** Two scales in a ratio two apart confuse a few sizes (DN 50 at 1/50 is as wide as DN 100 at 1/100), never most. */
const LEAD = 2;
/** Walls, texts and fittings in black or grey are of any width: a label matched by them alone proves half as much. */
const NEUTRAL_WEIGHT = 0.5;
/**
 * Nearly every label of a page of tubes agrees with its scale; among single lines side by side, less than half do by chance.
 * A size without a sign (« PVC 125 ») may be something else, and is read since label-writings.ts only: it speaks for a
 * scale it agrees with, not against one, as do a concrete pipe, whose width is the maker's, and strokes of a stray ink.
 */
const SHARE_MIN = 0.6;
const isSure = ({ block, pairs }: SizedLabel) => pairs.length > 0 && parsePipeLabel(block.text).dn !== null && sewerMaterial(block) !== "concrete";
/**
 * A sheet printed « to fit » is a few percent smaller than its title block says, still within the rounding of each width.
 * All of them together tell: how far their mean may be from the scale, and how well it must be known.
 */
const RATIO = { aside: 0.015, error: 0.0075 } as const;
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
  const pointed = labels.filter(pointsAtPair);
  if (pointed.length < PRINTED_LABELS_MIN) return null;
  const others = DENOMINATORS.filter((denominator) => printed === null || Math.abs(denominator / printed - 1) > SAME_SCALE);
  const read = [...(printed === null ? [] : [printed]), ...others].map((denominator) => {
    const { systems } = chooseSizeSystems(pointed, denominator, grid);
    const matches = pointed.map((label) => {
      const system = systems.of(label), match = system.id === "drawn" ? null : matchingPairs(label, system, denominator, grid);
      return match && { label, ...match };
    });
    // Two strokes of an ink that writes no label may be the ground's: they tell one scale from another where that ink draws pipes.
    const piped = pensOfStrays(matches.filter((match) => match !== null), pens);
    let heard = 0;
    const found = matches.flatMap((match, id) => {
      const pairs = match ? widthPairs(match) : [];
      if (pairs.length || isSure(pointed[id])) heard += 1;
      if (!match || !pairs.length) return [];
      const drawn = pairs.map(({ gap }) => gap * MM_PER_POINT * denominator);
      return [{ dn: match.label.dn, outer: match.outer, drawn: drawn.reduce((best, width) => Math.abs(width - match.outer) < Math.abs(best - match.outer) ? width : best),
        weight: !match.pairs.length && !pairs.some(({ pen }) => piped.has(pen)) ? 0 : pairs.some(({ pen }) => !pens[pen].neutral) ? 1 : NEUTRAL_WEIGHT }];
    });
    return { denominator, found, heard, matched: found.length, weight: found.reduce((sum, { weight }) => sum + weight, 0) };
  }).sort((left, right) => right.weight - left.weight);
  const [best, next] = read, least = printed === null ? UNPRINTED_LABELS_MIN : PRINTED_LABELS_MIN;
  // The ground alone, whose pairs weigh nothing, proves no scale: as much is needed as from the fewest labels, all in black.
  if (best.matched < least || best.weight < NEUTRAL_WEIGHT * least || best.weight < LEAD * next.weight) return null;
  if (printed !== null && best.denominator !== printed) return null;
  // One size alone may be a habit of the drawing, not a pipe.
  if (new Set(best.found.map(({ dn }) => dn)).size < 2 || best.matched < SHARE_MIN * best.heard) return null;
  const squares = best.found.reduce((sum, { outer }) => sum + outer ** 2, 0);
  const ratio = best.found.reduce((sum, { outer, drawn }) => sum + outer * drawn, 0) / squares;
  const error = roundingOf(best.denominator, grid) / Math.sqrt(6 * squares);
  return Math.abs(ratio - 1) > RATIO.aside || error > RATIO.error ? null : { denominator: best.denominator, matched: best.matched, runner_up: next.matched, labels: best.heard };
}

/** The same proof from the page itself, before anything tells what its strokes draw. */
export function provePageScale(model: PageModel, labels: readonly LabelBlock[], printed: number | null): DiameterProof | null {
  const { strokes, labels: sized } = readPipeDrawing(model, labels);
  return proveScale(sized, printed, strokes);
}
