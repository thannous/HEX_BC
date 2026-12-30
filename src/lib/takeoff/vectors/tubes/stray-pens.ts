import { inkOf } from "@/lib/takeoff/vectors/label-pens";
import { strokesBetween, type Pen, type RailPair } from "@/lib/takeoff/vectors/tubes/rails";
import type { LabelledPair, SizedLabel } from "@/lib/takeoff/vectors/tubes/tube-labels";

// An ink that writes no label draws the ground, and at times a pipe. The labels in search of theirs tell: a kerb is as
// wide apart as one of them prints by chance, a pipe as most of them do.

/** A label and the pairs of its size: of its ink, and of the others where the page writes its labels in the ink of their pipe. */
export type Match = { label: SizedLabel; outer: number; pairs: readonly LabelledPair[]; strays: readonly LabelledPair[] };

/** Of the labels that find no pipe of their size in their ink, as many and this share find it in a pen that draws pipes too. */
const STRAYS = { labels: 2, share: 0.5 } as const;
/** How far from the middle of two edges their axis may be drawn, over their distance. */
const AXIS_ASIDE = 0.05;
/** Whether a pen draws nothing between two edges but their axis: among the strokes of the ground, some fall between. */
export const isBare = ({ pair, around }: LabelledPair) => strokesBetween(pair as RailPair, around).every((across) => Math.abs(across / (pair as RailPair).gap - 0.5) <= AXIS_ASIDE);

/**
 * The pens that draw pipes on the word of labels of another ink. A label that found its pipe searches no more: it says
 * nothing against the next pen. Pens the same labels point at are read together: a wall takes no label from the pipe
 * beside it. Layers of one colour draw together what its labels search; an ink that writes labels has them speak for it.
 */
export function pensOfStrays(matches: readonly Match[], pens: readonly Pen[]): ReadonlySet<number> {
  const read = new Set<number>(), written = new Set(matches.flatMap(({ label }) => (label.strays ? [inkOf(label.block)] : [])));
  let searching = matches.flatMap(({ label, pairs, strays }) => !label.strays || pairs.length ? []
    : [{ ink: inkOf(label.block), found: new Set(strays.filter((stray) => !written.has(pens[stray.pen].color) && isBare(stray)).map(({ pen }) => pen)) }]);
  for (;;) {
    const counts = new Map<number, number>();
    for (const { found } of searching) for (const pen of found) counts.set(pen, (counts.get(pen) ?? 0) + 1);
    const next = [...counts].filter(([pen, count]) => {
      if (count < STRAYS.labels) return false;
      const finding = searching.filter(({ found }) => [...found].some((other) => pens[other].color === pens[pen].color)), inks = new Set(finding.map(({ ink }) => ink));
      return finding.length >= STRAYS.share * searching.filter(({ ink }) => inks.has(ink)).length;
    }).map(([pen]) => pen);
    if (!next.length) return read;
    for (const pen of next) read.add(pen);
    searching = searching.filter(({ found }) => !next.some((pen) => found.has(pen)));
  }
}
