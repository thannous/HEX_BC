import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { distanceToSegment, SegmentIndex, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { BAND_MAX_PT, LEADER_REACH_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { BandTolerance, Run } from "@/lib/takeoff/vectors/run-bundling";
import { isDuctSizeAlone } from "@/lib/takeoff/vectors/vocabulary";

// The air ducts' measure (lot 1, docs/metier/regles-metre.md « Gaines d’air »): a duct is drawn as its two edges (with
// its joints across them, sometimes its axis), or as a filled outline, a whole section wide; it is measured at its axis,
// as a pipe is. Only the band its strokes are bundled in, and the meeting of two ducts at an elbow or a tee, differ
// from a pipe's (run-bundling.ts, measure.ts).

/**
 * Whether strokes or a run are an air duct's: of an air network, or of a legend colour shared by air networks only
 * (« AS » and « AR » in one colour), which their labels tell apart once measured (measure.ts). Their band, their outline
 * and their elbows are a duct's from the start.
 */
export function isAirDuct(network: NetworkCode | null | undefined, candidates: readonly NetworkCode[]) {
  return isAirNetwork(network) || (!network && candidates.length > 0 && candidates.every(isAirNetwork));
}

const PT_PER_MM = 72 / 25.4;
/** The band of a page whose ducts print no section, or of a page without a scale: the hand tool's widest pair (36 pt). */
export const DUCT_BAND_FALLBACK_PT = 36;
/** The widest band a duct takes, whatever its section (1 inch): a wider pair of strokes is two things. */
const DUCT_BAND_MAX_PT = 72;
/** A duct is drawn a little wider than its section: its pen, and the insulation or the flange a drawing may add. */
const DUCT_DRAWN_MARGIN = 1.15;
const DUCT_PEN_PT = 2;

/** The page's duct strokes, and where a label's leaders end: the sizes printed without a network that are the ducts'. */
export type DuctStrokes = { segments: readonly Segment[]; width: number; tips: (block: LabelBlock) => readonly Point[] };

/**
 * The band an air duct's strokes are bundled in: the widest duct the page's labels print (a section's width, a round
 * duct's diameter) at the page's scale, with its margin, never narrower than a pipe's. A size printed with an air
 * network counts; one printed without a network (« 400x200 », « Ø 1000 ») only by a duct: its leader ends on a duct's
 * stroke, or it is printed within half the widest band of one. A diameter printed away from the ducts is a pipe's.
 * Without a printed size or a scale, DUCT_BAND_FALLBACK_PT. The page's widest duct sets it for all its ducts: two ducts
 * side by side, a narrow one beside a wide one, may then be one band (a limit of lot 1, said in regles-metre.md).
 */
export function airDuctBand(labels: readonly LabelBlock[], denominator: number | null, ducts?: DuctStrokes): BandTolerance {
  let index: SegmentIndex | undefined;
  const near = (point: Point, reach: number) => {
    if (!ducts?.segments.length) return false;
    index ??= new SegmentIndex(ducts.segments, ducts.width);
    return index.near(point, reach).some((id) => distanceToSegment(point, ducts.segments[id]) <= reach);
  };
  const byDuct = (block: LabelBlock) => ducts !== undefined
    && (ducts.tips(block).some((tip) => near(tip, LEADER_REACH_PT)) || near(block.centre, DUCT_BAND_MAX_PT / 2));
  const widest = Math.max(0, ...labels.flatMap((block) => {
    const { label } = block;
    if (label.dn === null) return [];
    if (isAirNetwork(label.network)) return [label.dn];
    return isDuctSizeAlone(block) && byDuct(block) ? [label.dn] : [];
  }));
  if (denominator === null || denominator <= 0 || widest === 0) return { gap: DUCT_BAND_FALLBACK_PT, width: DUCT_BAND_FALLBACK_PT };
  const width = Math.min(DUCT_BAND_MAX_PT, Math.max(BAND_MAX_PT, (widest / denominator) * PT_PER_MM * DUCT_DRAWN_MARGIN + DUCT_PEN_PT));
  return { gap: width, width };
}

/**
 * For each run of a colour air networks share, the networks its labels name among its candidates, sorted (joinDuctEnds);
 * empty elsewhere. The labels are attached (`attach`) only when the page has such a run.
 */
export function labelledSharedDucts(runs: readonly Run[], attach: (runs: readonly Run[]) => readonly (readonly { block: LabelBlock }[])[]) {
  const shared = (run: Run) => run.network === null && isAirDuct(null, run.candidates);
  if (!runs.some(shared)) return [];
  const labels = attach(runs);
  return runs.map((run, id) => (shared(run)
    ? [...new Set(labels[id].flatMap(({ block }) => {
      const network = block.label.network;
      return network !== null && run.candidates.includes(network) ? [network] : [];
    }))].sort()
    : []));
}

/** Where two axes cross, or null when they are parallel within 30°. */
function crossing(left: Run, right: Run) {
  const det = left.n.x * right.n.y - left.n.y * right.n.x;
  if (Math.abs(det) < Math.sin(Math.PI / 6)) return null;
  return { x: (left.offset * right.n.y - right.offset * left.n.y) / det, y: (left.n.x * right.offset - right.n.x * left.offset) / det };
}

/**
 * Two air ducts of one network meeting at an elbow or a tee, measured to the crossing of their axes (regles-metre.md
 * « Gaines d’air »): a duct whose end lies within half the other's width (and a little more) of that crossing, the
 * crossing within the other's extent, ends at it. At an elbow both ends move there (a band of two edges overshoots it
 * by half a width on each leg, its outer edge's corner); at a tee only the branch's does (it stops on the main's
 * edge). An end is cut back by that overshoot only, a pen's width more: a main continuing past a tee near its end keeps
 * its tail. Both reaches grow as the axes meet obliquely (an oblique branch stops on the main's edge farther from its
 * axis). A duct the crossing lies inside of (the main, or two ducts crossing at two heights) keeps its ends. Pipes,
 * and ducts of two networks, are left as they are. In a colour air networks share, `named[id]` lists the networks the
 * labels on run `id` name (sorted): two ducts whose labels name different networks are two networks.
 */
export function joinDuctEnds(runs: readonly Run[], named: readonly (readonly NetworkCode[])[] = []): Run[] {
  const ends = runs.map((run) => ({ a: run.a, b: run.b, moveA: Number.POSITIVE_INFINITY, moveB: Number.POSITIVE_INFINITY }));
  const ducts = runs.flatMap((run, id) => (isAirDuct(run.network, run.candidates) ? [id] : []));
  // One network, or one shared colour of the same air networks whose labels name no two networks (a leg without a
  // label takes the other's at its elbow), or a duct of a network and one of a shared colour whose labels name it.
  const sameDuct = (id: number, otherId: number) => {
    const run = runs[id], other = runs[otherId];
    const left = named[id] ?? [], right = named[otherId] ?? [];
    if (run.network !== null && other.network !== null) return run.network === other.network;
    if (run.network === null && other.network === null) {
      return other.candidates.join() === run.candidates.join() && (!left.length || !right.length || left.join() === right.join());
    }
    return run.network === null ? left.length === 1 && left[0] === other.network : right.length === 1 && right[0] === run.network;
  };
  for (const id of ducts) {
    const run = runs[id];
    for (const otherId of ducts) {
      const other = runs[otherId];
      if (otherId === id || !sameDuct(id, otherId)) continue;
      const at = crossing(run, other);
      if (!at) continue;
      const slack = RUN_GAP_PT + 0.25 * Math.max(run.width, other.width);
      // At an angle θ between the axes, a band's half width w spans w / sin θ along the other's axis, and the edges of a
      // duct of half width v end within v |cos θ| / sin θ of each other there (1 and 0 square to it).
      const sin = Math.abs(run.u.x * other.u.y - run.u.y * other.u.x), cos = Math.abs(run.u.x * other.u.x + run.u.y * other.u.y);
      const station = at.x * other.u.x + at.y * other.u.y;
      const across = run.width / 2 / sin + slack;
      if (station < other.a - across || station > other.b + across) continue;
      const t = at.x * run.u.x + at.y * run.u.y;
      // An end short of the crossing reaches it from the other's edge; one past it is cut back by an elbow's overshoot.
      const edge = (other.width / 2 + (run.width / 2) * cos) / sin;
      const reach = (past: boolean) => edge + (past ? RUN_GAP_PT + DUCT_PEN_PT : slack);
      const end = ends[id];
      // Only the end nearer the crossing may move, when it lies within reach; the nearer of two crossings wins.
      const fromA = Math.abs(t - run.a), fromB = Math.abs(t - run.b);
      if (fromA <= fromB) {
        if (fromA <= reach(t > run.a) && fromA < end.moveA) {
          end.a = t;
          end.moveA = fromA;
        }
      } else if (fromB <= reach(t < run.b) && fromB < end.moveB) {
        end.b = t;
        end.moveB = fromB;
      }
    }
  }
  return runs.map((run, id) => {
    const { a, b } = ends[id];
    // A duct too short for both its ends to move apart keeps them.
    if (b <= a) return run;
    return a === run.a && b === run.b ? run : { ...run, a, b, breaks: run.breaks.filter((value) => value > a && value < b) };
  });
}
