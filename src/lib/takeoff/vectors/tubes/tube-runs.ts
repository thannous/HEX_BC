import { distance, distanceToSegment, MM_PER_POINT, segmentLength, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { NetworkRun } from "@/lib/takeoff/vectors/measure";
import type { PipeBridge } from "@/lib/takeoff/vectors/pipe-gaps";
import { readTubes, type Tube, type TubeLanding, type TubeReading } from "@/lib/takeoff/vectors/tubes/read-tubes";
import { PRINTED_LABELS_MIN, proveScale } from "@/lib/takeoff/vectors/tubes/scale-proof";
import { subNetworkOfLabel } from "@/lib/takeoff/vectors/vocabulary";

// The tubes of a page as the runs of its measure, in place of the runs read from the strokes of the same pipes.

const TOUCH_PT = 0.6;
const STRAIGHT_COS = 0.9998;
const ASIDE_PT = 0.3;

type Chain = { tube: Tube; segment: Segment; length: number; bridges: PipeBridge[] };

/** Pieces of one tube end to end on one line, and the passages between them, are one run. */
function chainTubes(tubes: readonly Tube[]): Chain[] {
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  const used = new Uint8Array(tubes.length);
  const same = (left: Tube, right: Tube) => left.pen === right.pen && left.outer === right.outer && left.fluid === right.fluid;
  /** The piece carrying on from an end of a tube, and that piece's own far end. */
  const next = (tube: Tube, at: Point, ux: number, uy: number) => {
    for (const id of index.near(at, TOUCH_PT)) {
      if (used[id] || !same(tube, tubes[id])) continue;
      const { x0, y0, x1, y1 } = tubes[id].segment;
      for (const [near, far] of [[{ x: x0, y: y0 }, { x: x1, y: y1 }], [{ x: x1, y: y1 }, { x: x0, y: y0 }]] as const) {
        const length = distance(near, far);
        const dx = near.x - at.x, dy = near.y - at.y;
        if (Math.hypot(dx, dy) <= TOUCH_PT && Math.abs(dy * ux - dx * uy) <= ASIDE_PT
          && ((far.x - near.x) * ux + (far.y - near.y) * uy) / length > STRAIGHT_COS) return { id, near, far };
      }
    }
    return null;
  };
  // The longest piece of a run carries its direction.
  const order = tubes.map((tube, id) => ({ id, length: segmentLength(tube.segment) })).filter(({ id }) => !tubes[id].bridge).sort((a, b) => b.length - a.length);
  return order.flatMap(({ id: start, length: own }) => {
    if (used[start]) return [];
    used[start] = 1;
    const tube = tubes[start], { x0, y0, x1, y1 } = tube.segment;
    const ends: [Point, Point] = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
    const bridges: PipeBridge[] = [];
    for (const side of [0, 1] as const) {
      const sign = side ? 1 : -1, ux = (sign * (x1 - x0)) / own, uy = (sign * (y1 - y0)) / own;
      for (let found = next(tube, ends[side], ux, uy); found; found = next(tube, ends[side], ux, uy)) {
        used[found.id] = 1;
        if (tubes[found.id].bridge) bridges.push({ kind: "hidden", from: found.near, to: found.far });
        ends[side] = found.far;
      }
    }
    const segment = { x0: ends[0].x, y0: ends[0].y, x1: ends[1].x, y1: ends[1].y };
    return [{ tube, segment, length: segmentLength(segment), bridges }];
  });
}

/** An elbow, a tee, a reducer or a valve reaches this far from the crossing of the axes it joins. */
const fittingReach = (outer: number) => 2 * outer + 60;

/**
 * A pipe is measured on its axis, its fittings included: tubes end where a fitting starts, so each one goes on to the
 * crossing of its axis with the next one's at an elbow, to the middle of a reducer, and to the face of the pipe a branch
 * leaves.
 */
function joinFittings(chains: readonly Chain[], mm: number): Chain[] {
  type End = { chain: number; side: 0 | 1; at: Point; ux: number; uy: number; reach: number };
  const ends = chains.flatMap(({ tube, segment: { x0, y0, x1, y1 }, length }, chain): End[] => {
    const ux = (x1 - x0) / length, uy = (y1 - y0) / length, reach = fittingReach(tube.outer) / mm;
    return [{ chain, side: 0, at: { x: x0, y: y0 }, ux: -ux, uy: -uy, reach }, { chain, side: 1, at: { x: x1, y: y1 }, ux, uy, reach }];
  });
  const moved = new Map<End, Point>();
  const move = (end: End, by: number) => moved.set(end, { x: end.at.x + end.ux * by, y: end.at.y + end.uy * by });
  const near = new SegmentIndex(ends.map(({ at }) => ({ x0: at.x, y0: at.y, x1: at.x, y1: at.y })), 1);
  const widest = Math.max(0, ...ends.map(({ reach }) => reach));
  const meetings = ends.flatMap((end, id) => near.near(end.at, end.reach + widest).flatMap((other) => {
    const next = ends[other];
    if (other <= id || next.chain === end.chain || chains[next.chain].tube.pen !== chains[end.chain].tube.pen) return [];
    const dx = next.at.x - end.at.x, dy = next.at.y - end.at.y, cross = end.ux * next.uy - end.uy * next.ux;
    if (Math.abs(cross) < 0.03) {
      const gap = dx * end.ux + dy * end.uy;
      if (end.ux * next.ux + end.uy * next.uy > 0 || gap < 0 || gap > end.reach + next.reach || Math.abs(dy * end.ux - dx * end.uy) > ASIDE_PT) return [];
      return [{ end, next, by: gap / 2, nextBy: gap / 2 }];
    }
    // How far each axis goes to their crossing; an end past it is another pipe's.
    const by = (dx * next.uy - dy * next.ux) / cross, nextBy = (dx * end.uy - dy * end.ux) / cross;
    return by < -ASIDE_PT || nextBy < -ASIDE_PT || by > end.reach || nextBy > next.reach ? [] : [{ end, next, by, nextBy }];
  })).sort((left, right) => left.by + left.nextBy - right.by - right.nextBy);
  for (const { end, next, by, nextBy } of meetings) {
    if (moved.has(end) || moved.has(next)) continue;
    move(end, by);
    move(next, nextBy);
  }
  const segments = chains.map(({ segment: { x0, y0, x1, y1 } }, chain): Segment => {
    const from = moved.get(ends[2 * chain]), to = moved.get(ends[2 * chain + 1]);
    return { x0: from?.x ?? x0, y0: from?.y ?? y0, x1: to?.x ?? x1, y1: to?.y ?? y1 };
  });
  const mains = new SegmentIndex(segments, 1);
  for (const end of ends) {
    if (moved.has(end)) continue;
    let face = Infinity;
    for (const id of mains.near(end.at, end.reach + widest)) {
      if (id === end.chain || chains[id].tube.pen !== chains[end.chain].tube.pen) continue;
      const { x0, y0, x1, y1 } = segments[id], length = segmentLength(segments[id]), ux = (x1 - x0) / length, uy = (y1 - y0) / length;
      const cross = end.ux * uy - end.uy * ux;
      if (Math.abs(cross) < 0.3) continue;
      const dx = x0 - end.at.x, dy = y0 - end.at.y, by = (dx * uy - dy * ux) / cross, along = (dx * end.uy - dy * end.ux) / cross;
      const toFace = by - chains[id].tube.outer / 2 / mm / Math.abs(cross);
      if (along >= 0 && along <= length && toFace > 0 && by <= end.reach + chains[id].tube.outer / 2 / mm) face = Math.min(face, toFace);
    }
    if (face < Infinity) move(end, face);
  }
  return chains.map((chain, id) => {
    const { x0, y0, x1, y1 } = chain.segment, from = moved.get(ends[2 * id]), to = moved.get(ends[2 * id + 1]);
    const segment = { x0: from?.x ?? x0, y0: from?.y ?? y0, x1: to?.x ?? x1, y1: to?.y ?? y1 };
    return { ...chain, segment, length: segmentLength(segment) };
  });
}

/** The landing nearest a run, among those a test keeps. */
function nearestLanding(landings: readonly TubeLanding[], segment: Segment, keep: (landing: TubeLanding) => boolean) {
  let best: { landing: TubeLanding; away: number } | null = null;
  for (const landing of landings) {
    if (!keep(landing)) continue;
    const away = distanceToSegment(landing.tip, segment);
    if (!best || away < best.away) best = { landing, away };
  }
  return best;
}

const TIP_MARGIN_PT = 2;

export function tubeRuns({ tubes, landings }: TubeReading, denominator: number): { runs: NetworkRun[]; labels: Set<LabelBlock> } {
  const mm = MM_PER_POINT * denominator;
  const labels = new Set<LabelBlock>();
  // A fluid the estimate has no network for waits for the document or a member to give it one, as its labels do.
  const runs = joinFittings(chainTubes(tubes.filter(({ network }) => network !== null)), mm).map(({ tube, segment, length, bridges }): NetworkRun => {
    const { pen, outer, network } = tube;
    const own = nearestLanding(landings, segment, (landing) => landing.pen === pen && landing.outer === outer);
    const direct = own !== null && own.away <= outer / 2 / mm + TIP_MARGIN_PT;
    if (direct) for (const landing of landings) {
      if (landing.pen === pen && landing.outer === outer && distanceToSegment(landing.tip, segment) <= outer / 2 / mm + TIP_MARGIN_PT) labels.add(landing.label.block);
    }
    // No label prints this size here: the pipe keeps the sub-network of the labels its pen carries.
    const beside = own ?? nearestLanding(landings, segment, (landing) => landing.pen === pen);
    const block = beside?.landing.label.block ?? null;
    return { network, candidates: [], segment, length_pt: length, width_pt: outer / mm, dn: tube.dn, notation: tube.notation, material: tube.material,
      insulated: own ? own.landing.label.block.label.insulated : false,
      label: own ? own.landing.label.block.text : subNetworkOfLabel(block?.text, network), attached: direct ? "label" : "propagated",
      ...(bridges.length && { bridges }) };
  });
  return { runs, labels };
}

/**
 * The runs of a page that draws its pipes at their true width: its own labels prove it at this scale, or, on a page that
 * hardly labels a size, the axis it draws in each pipe. Null for another page.
 */
export function measureTubes(input: Parameters<typeof readTubes>[0]) {
  const reading = readTubes(input);
  if (!reading) return null;
  const silent = reading.axisDrawn && reading.labels.filter(({ pairs }) => pairs.length).length < PRINTED_LABELS_MIN;
  return silent || proveScale(reading.labels, input.denominator, reading.strokes) ? tubeRuns(reading, input.denominator) : null;
}

const COVER_STEP_PT = 3;
const COVER_ANGLE = 0.2;
/** Shorter, a stroke beside the tubes is a piece of fitting or of symbol. */
const BESIDE_MIN_MM = 500;
/** Half an insulation, and the fittings around a tube. */
const COVER_MARGIN_MM = 60;

/**
 * The runs read from single strokes that no tube accounts for. Where pipes are drawn at their true width, a stroke of
 * their colour alone is most often a fitting, an equipment or the edge of something else, even where a label ends on it:
 * kept for review.
 */
export function runsBesideTubes(strokes: readonly NetworkRun[], tubes: readonly NetworkRun[], denominator: number): NetworkRun[] {
  const mm = MM_PER_POINT * denominator;
  const index = new SegmentIndex(tubes.map(({ segment }) => segment), 1);
  const widest = tubes.reduce((most, { width_pt }) => Math.max(most, width_pt), 0) / 2 + COVER_MARGIN_MM / mm;
  return strokes.flatMap((run) => {
    const { x0, y0, x1, y1 } = run.segment, length = segmentLength(run.segment);
    const steps = Math.max(1, Math.round(length / COVER_STEP_PT));
    let covered = 0;
    for (let step = 0; step < steps; step += 1) {
      const t = (step + 0.5) / steps, at = { x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t };
      if (index.near(at, widest).some((id) => {
        const { segment, width_pt } = tubes[id], other = segmentLength(segment);
        const cross = ((x1 - x0) * (segment.y1 - segment.y0) - (y1 - y0) * (segment.x1 - segment.x0)) / (length * other || 1);
        const near = distanceToSegment(at, segment) <= width_pt / 2 + COVER_MARGIN_MM / mm;
        return near && (Math.abs(cross) <= COVER_ANGLE || length <= 2 * width_pt + (2 * COVER_MARGIN_MM) / mm);
      })) covered += 1;
    }
    if (covered >= 0.5 * steps || length * mm < BESIDE_MIN_MM) return [];
    if (run.attached === "label") return [{ ...run, reviewExtent: true as const }];
    return [{ ...run, reviewExtent: true as const, dn: null, notation: null, material: null, insulated: false, label: null, attached: null }];
  });
}
