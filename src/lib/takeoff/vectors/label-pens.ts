import { isPen } from "@/lib/takeoff/vectors/colors";
import { orientation, orientationGap, segmentLength, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { pageScaleIndex, readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import type { Run } from "@/lib/takeoff/vectors/run-bundling";

// The pen a label is written with. A CAD drawing prints a pipe and its label in the colour of their layer, so the colour of a
// text (extraction.ts VectorText.color) says which lines it speaks of, where the page is seen to do so: its labels lie along
// strokes of their own colour. An annotation colour, one for the labels of every network, says nothing. Neither does a grey, a
// pale or a nearly black pen, which writes and draws everything.

/** How far from its label's middle a stroke still speaks for it, in label heights; and past its ends, when its name is in its gap. */
const REACH = 2.5, GAP = 1.5;
/** Two lines turned less than this from each other run the same way. */
export const PARALLEL = Math.PI / 18;
/** The least share of a run's strokes a colour draws to be one of its pens. */
const SHARE = 0.25;

export const inkOf = (block: LabelBlock) => block.glyphs[0]?.color ?? null;
export const labelWidth = (block: LabelBlock) => Math.max(...block.glyphs.map((glyph) => glyph.width));

export type Along = { distance: number; across: number; place: -1 | 0 | 1 };
/**
 * Where a stroke stands beside a label, in heights: across it (signed, and how far), and whether the label's middle is along
 * it (0), or the stroke is before (-1) or after it (1) in the reading direction. Null when it is not parallel.
 */
export function beside(block: LabelBlock, segment: Segment, reach: number, gap = 0): Along | null {
  const angle = ((block.angle % Math.PI) + Math.PI) % Math.PI;
  if (orientationGap(orientation(segment), angle) > PARALLEL) return null;
  const dx = segment.x1 - segment.x0, dy = segment.y1 - segment.y0, length = Math.hypot(dx, dy);
  if (length < 1e-6) return null;
  const along = ((block.centre.x - segment.x0) * dx + (block.centre.y - segment.y0) * dy) / length;
  const side = Math.cos(angle) * dx + Math.sin(angle) * dy < 0 ? -1 : 1;
  const across = (side * ((block.centre.x - segment.x0) * dy - (block.centre.y - segment.y0) * dx)) / length / block.height;
  const slack = labelWidth(block) / 2 + gap * block.height, distance = Math.abs(across);
  return distance > reach || along < -slack || along > length + slack ? null
    : { distance, across, place: along < 0 ? side : along > length ? (-side as 1 | -1) : 0 };
}

export type Beside = Along & { style: number; length: number };
/** The visible strokes beside a label, `gap` label heights past its ends at most. */
export function strokesBeside(model: PageModel, page = pageScaleIndex(model)) {
  const at = readStrokes(model);
  return (block: LabelBlock, gap = 0): Beside[] =>
    page.near(block.centre, Math.max(REACH * block.height, gap && labelWidth(block) / 2 + gap * block.height)).flatMap((id) => {
      if (model.segmentNearWhite[id]) return [];
      const segment = at(id), place = beside(block, segment, REACH, gap);
      return place ? [{ style: model.segmentStyle[id], length: Math.hypot(segment.x1 - segment.x0, segment.y1 - segment.y0), ...place }] : [];
    });
}

/** The colours a run is drawn in: not the one of a corner, of a riser or of a neighbour's end caught in its band. */
export function pensOfRun(run: Run, colorOf: (style: number) => string | null): Set<string> {
  const drawn = new Map<string, number>();
  let total = 0;
  for (const { segment, style } of run.printed) {
    const length = segmentLength(segment), color = colorOf(style);
    total += length;
    if (color) drawn.set(color, (drawn.get(color) ?? 0) + length);
  }
  return new Set([...drawn].filter(([, length]) => length >= SHARE * total).map(([color]) => color));
}

/**
 * The colours the page writes its pipes' labels in: of the labels written with one, two in three at least lie along a stroke
 * of that colour rather than of another pen.
 */
export function provenPens(model: PageModel, labels: readonly LabelBlock[], strokes = strokesBeside(model)): Set<string> {
  const { groups } = model.extraction, counts = new Map<string, { own: number; other: number }>();
  for (const block of labels) {
    const ink = inkOf(block);
    if (!isPen(ink)) continue;
    let nearest: Beside | null = null;
    for (const stroke of strokes(block, GAP)) if (isPen(groups[stroke.style].color) && (!nearest || stroke.distance < nearest.distance)) nearest = stroke;
    if (!nearest) continue;
    const count = counts.get(ink) ?? { own: 0, other: 0 };
    count[groups[nearest.style].color === ink ? "own" : "other"] += 1;
    counts.set(ink, count);
  }
  return new Set([...counts].filter(([, { own, other }]) => own > 0 && own >= 2 * other).map(([ink]) => ink));
}
