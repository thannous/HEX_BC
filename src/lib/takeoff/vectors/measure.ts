import { retainedExistingSegments } from "./retained-existing";
import { measureBranchesAtFaces } from "@/lib/takeoff/vectors/branch-faces";
import type { MaterialCode, NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, isNetworkClass, LABEL_AGREEMENT, soleFluidBands, strayLeaderLanding, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isDarkColor as isDark, isGrey, isPaleColor } from "@/lib/takeoff/vectors/colors";
import {
  SegmentIndex,
  axisNeighbours,
  boxContains,
  circularOrder,
  distanceToSegment,
  orientation,
  orientationGap,
  pointsToMetres,
  returnsToStart,
  segmentLength,
  type Box,
  type Point,
  type Segment,
} from "@/lib/takeoff/vectors/geometry";
import { withoutTerminalSymbols, type TerminalMark } from "@/lib/takeoff/vectors/terminal-symbols";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { DIRECT_TINT_LABEL_DISTANCE_PT, heldLegendGroups, pointsAtHeldInlineStroke } from "@/lib/takeoff/vectors/label-review";
import { commonNetwork, completeLegendMaterials, isTintOrShade, networksJoin, PARENT_NETWORK, type PageLegend } from "@/lib/takeoff/vectors/legend";
import { joinDashSeries } from "@/lib/takeoff/vectors/pipe-dashes";
import { hasPipeSpecification, railCallouts, runLabelTargets, specificationsConflict } from "@/lib/takeoff/vectors/pipe-callouts";
import { INK_TOLERANCE, locateInsulatedStrokes, resolveMonochromeBands, straightPathIds, type IndependentRails, type MonochromeBand, type ProjectedStroke as Projected } from "@/lib/takeoff/vectors/pipe-insulation";
import { closedOutlineBands, outlineBandClusters } from "@/lib/takeoff/vectors/pipe-outlines";
import { tubeWidth, passesProfile, recordFirstBores, widthSections, type BoreHints } from "@/lib/takeoff/vectors/pipe-profile";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { clipToRun, removeRepeatedPipeStrokes, runSegment, trimEnclosedTint } from "@/lib/takeoff/vectors/pipe-strokes";
import { printedSize, type SizeNotation, type VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// Network lengths of a page (TI-662 step 4). A pipe is drawn as a band: two
// outlines and up to three tints, so the stroke length of a network is 2 to 4
// times its length. The measure takes the centreline:
// - the segments of each network's groups (networks apart) are put in angle classes (consecutive
//   orientations within 0.5°, a class spanning at most 3°, 0 and π being one
//   orientation), then in local offset clusters (strokes within BAND_GAP_PT
//   across that overlap along, a cluster at most BAND_MAX_PT wide), then in runs (intervals along the
//   direction merged across gaps up to RUN_GAP_PT): a run's length is the
//   union of its intervals, so overlapping or duplicated strokes count once;
// - the edges of a closed outline drawn over its own fill that face each other across its inside are the sides
//   of one band, however far apart within BAND_MAX_PT, cut where its axis ends or turns (TI-751,
//   pipe-outlines.ts); the edges closing it then lie across its end, dropped as caps below. The strokes of its
//   network between its sides and along them are the band's, and so are those just outside its sides, within
//   BAND_GAP_PT, the whole within BAND_MAX_PT, as for any band. An outline lying within another and meeting it
//   along (drawn twice, an insulation outline, a reducer's two sections) is the same band; two outlines whose
//   widths only partly overlap are two. Two pipes inside an outline (inner outlines, or strokes further apart
//   than BAND_GAP_PT) make it a sleeve: its edges are ordinary strokes. Without a fill, a closed stroke keeps
//   its strokes (a loop of single-line pipe);
// - dashes drawn one by one (three runs or more of up to 20 pt, of one pen and network, on one line end to end,
//   blanks of 1 to 10 pt and regular, dashes 1.5 times longer) are one run from the first dash to the last, blanks
//   included (TI-752, pipe-dashes.ts); a blank that breaks their pitch, or a dash off the line from the first dash to
//   the last (a curve), ends the pipe. Along half their length, beside another such series, inside a run of their
//   network or within BAND_GAP_PT of its edge, or beside such a run with a third line of the network beyond either
//   along the stretch the three share, they draw that pipe (a band's edges, a tint, a centre line, an insulation's
//   edges) and stay as drawn; alone beside a pipe, further out, they are a pipe;
// - a run no longer than 2 × BAND_MAX_PT lying across a longer run of its own
//   network (centre within its half width plus 1 pt, at 30° or more) is a cap
//   or a fitting outline, not pipe; a short pipe of another network is kept;
// - a pipe whose strokes fall in a parent network and one of its members (the
//   outlines read as a supply by its labels, the tint as its parent by the
//   legend) is one pipe: the part of a parent's run that lies along a member's
//   run, its axis within the larger of half the member's band width and
//   RUN_GAP_PT of the member's axis, is the member's and is dropped from the
//   parent's run; the rest stays the parent's. Pipes of unrelated networks side
//   by side stay two pipes. Limit: a label naming only the parent, printed on
//   such a pipe, no longer attaches to it (a parent's label never fits a
//   member's run): the pipe stays « à revoir », or that label goes to the
//   nearest other run of the parent within its reach;
// - strokes in the legend boxes or in a diagram frame (a dark closed rectangle,
//   its four corners drawn, of 0.3 % to 40 % of the page holding network strokes but almost no
//   background: grey or near-white length under 5 % of the network length)
//   are not measured: samples, details and schematics are not at scale (a
//   frame is never a network stroke and is at least 10 band widths on each side);
// - labels (labels.ts) attach to a run of their network: by a leader (a dark
//   stroke starting at the label's box, along it as an underline or away from
//   it, never a wall that only passes under the label, followed over up to
//   5 joins of its PDF subpath, whose far end lies within LEADER_REACH of the run), else
//   inline (the nearest run parallel to the label within 10°, 2.5 label heights away);
//   a label without network attaches to none (« à revoir »), a label without
//   DN only decides the network of a shared colour;
// - a run whose labels disagree on DN, its notation (« DN 100 » and « Ø 100 »
//   are two sizes: TI-683), material or insulation (sections of one
//   network touching end to end at a reducer) is cut between each two
//   disagreeing labels: at the stroke end nearest their middle, or at that
//   middle when no stroke ends between them. Labels within LABEL_CUT_MIN_PT of
//   each other along the run (printed at the same place) are one place, never
//   cut apart: a place whose labels disagree leaves its piece DN null
//   (« conflict », « à revoir »), given no DN but letting a DN pass through it
//   to the runs beyond, and the run is still cut between that place and a
//   clear label further along;
// - DN and material go from labelled runs to connected runs (an end within
//   JOIN_PT of another run) of the same network, or of a parent and one of its
//   members (EUV and EU or EV, HW and HW-S or HW-R: PARENT_NETWORK), never
//   between two members (EU and EV are two pipes), even through their parent:
//   a DN carries the network its label names (« EU - PVC DN 40 » on an EU/EV
//   run reaches EU runs, never EV ones), or the network holding every one its
//   run's agreeing labels name (« EU » and « EU/EV », or « EU » and « EV »:
//   EU/EV, whatever their order); nearest label first (in joins), and of
//   labels as near, one naming the run's own network; each network carried
//   goes its own way (a run another network's DN reached first still passes
//   this one on to the runs it may reach); a run reached by none keeps DN null
//   (« à revoir »).
//   A run of a shared legend colour takes the network of its component's
//   labels among its candidates, else stays « à revoir ».
// Network strokes are those of a measured network (classify.ts
// isMeasuredNetwork): a Decisions network under its accepted margin is a proposal, neither
// measured, nor a network for the frames and leaders.
// Real lengths: sheet points × 25.4/72 mm × the page's denominator; null when
// the page scale is not measurable.
// Totals keep the network, material, size and printed notation (TI-683).

// 11: count band outlines once and stop an inferred size at a visible change of bore.
// 12: a closed outline drawn over its own fill is one band between the edges facing each other across its inside (TI-751).
// 13: dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (TI-752).
// 14: bound a pair of waste branches by their terminal marks and the faces of a mixed-bore fitting.
// 15: remove only the explicitly retained original pipe from the measured scope.
// 16: a printed centre and both concentric rail pairs give one insulated pipe axis.
// 17: select symmetric rail pairs when parallel jackets overlap or share an edge.
// 18: a size leader exactly at an unjoined crossing leaves its diameter for review.
// 19 (TI-662): complete a missing material from the matching legend sample and keep its source.
export const MEASURE_RULE_VERSION = 19;
export const BAND_GAP_PT = 2.5;
export const BAND_MAX_PT = 7;
export const RUN_GAP_PT = 1;
export const JOIN_PT = 3;
/** A leader's end lies within this distance of the centreline of the pipe it names (arrowhead and half band). */
export const LEADER_REACH_PT = 8;
/** Two disagreeing labels closer than this along their run are at the same place: no cut between them (« conflict »). */
export const LABEL_CUT_MIN_PT = BAND_MAX_PT;
const ANGLE_STEP = (0.5 * Math.PI) / 180;
const ANGLE_SPAN = (3 * Math.PI) / 180;

export type NetworkRun = {
  materialLegend?: string;
  scale_zone?: number;
  reviewExtent?: true;
  reviewDiameterCrossing?: true;
  network: NetworkCode | null;
  candidates: NetworkCode[];
  /** Centreline in page space. */
  segment: Segment;
  length_pt: number;
  width_pt: number;
  dn: number | null;
  /** The notation its label prints the size in (TI-683); absent from a reading of before, whose sizes print « DN n ». */
  notation?: SizeNotation | null;
  material: MaterialCode | null;
  insulated: boolean;
  label: string | null;
  /** « conflict »: two of its labels disagree at the same place along it; DN stays null (« à revoir »), a DN passes through it. */
  attached: "label" | "propagated" | "conflict" | null;
};

export type MeasuredNetwork = {
  materialLegend?: string;
  scale_zone?: number;
  reviewExtent?: true;
  network: NetworkCode;
  material: MaterialCode | null;
  dn: number | null;
  /** The notation of its size, as its runs' labels print it: « DN 100 » and « Ø 100 » are two totals (TI-683). */
  notation?: SizeNotation | null;
  /** Length of the runs the labels say are insulated (part of length_pt). */
  insulated_pt: number;
  insulated_m: number | null;
  runs: number;
  length_pt: number;
  length_m: number | null;
};

export type NetworkMeasure = {
  rule_version: number;
  runs: NetworkRun[];
  totals: MeasuredNetwork[];
  scopeReviewNetworks?: NetworkCode[];
  excluded: { legend_boxes: Box[]; diagram_frames: Box[]; segments: number };
  labels: { blocks: number; attached: number; unattached: number; superposed: number; incomplete: number };
};

export type RawSegment = { segment: Segment; network: NetworkCode | null; candidates: NetworkCode[]; style: number;
  /** The band of a filled closed outline this stroke is a side of (pipe-outlines.ts): its sides and the strokes between them are one band. */
  band?: number; straight?: number; retained?: true };

function sameFrame(a: Box, b: Box) {
  return Math.abs(a.x0 - b.x0) < 1 && Math.abs(a.y0 - b.y0) < 1 && Math.abs(a.x1 - b.x1) < 1 && Math.abs(a.y1 - b.y1) < 1;
}

/** Dark closed drawing frames of usable size, excluding the outlines of pipes. */
export function drawingFrames(model: PageModel, classes: readonly GroupClass[], forScale = false): Box[] {
  const { extraction, groupOf, groups } = model;
  const pageArea = extraction.width * extraction.height;
  const frames: Box[] = [];
  for (const path of extraction.paths) {
    if (path.count < 4 || path.count > 6) continue;
    const shut = path.closed || returnsToStart(extraction.points, path.start, path.count);
    if (!shut) continue;
    const group = groups[groupOf[path.group]];
    // A network stroke is the pipe itself (a band drawn as a closed outline), never the frame of a detail; a hidden layer is not printed.
    if (group.hidden || !group.colors.some(isDark) || isMeasuredNetwork(classes[groupOf[path.group]])) continue;
    const xs: number[] = [], ys: number[] = [];
    for (let index = path.start; index < path.start + path.count; index += 1) {
      xs.push(extraction.points[2 * index]);
      ys.push(extraction.points[2 * index + 1]);
    }
    const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
    const area = (box.x1 - box.x0) * (box.y1 - box.y0);
    if (area < 0.003 * pageArea || area > (forScale ? 0.95 : 0.4) * pageArea) continue;
    if (Math.min(box.x1 - box.x0, box.y1 - box.y0) < 10 * BAND_MAX_PT) continue;
    // A diagonal joining opposite corners outlines a bow tie, not a scale region.
    if (forScale && xs.some((x, i) => {
      const next = (i + 1) % xs.length;
      return Math.abs(x - xs[next]) > 0.5 && Math.abs(ys[i] - ys[next]) > 0.5;
    })) continue;
    const corners = new Set<number>();
    const atCorners = xs.every((x, index) => {
      const left = Math.abs(x - box.x0) < 0.5, right = Math.abs(x - box.x1) < 0.5;
      const top = Math.abs(ys[index] - box.y0) < 0.5, bottom = Math.abs(ys[index] - box.y1) < 0.5;
      if (!(left || right) || !(top || bottom)) return false;
      corners.add((right ? 1 : 0) + (bottom ? 2 : 0));
      return true;
    });
    if (atCorners && corners.size === 4 && !frames.some(frame => sameFrame(frame, box))) frames.push(box);
  }
  return frames;
}

/** Diagram frames: dark closed rectangles holding network strokes and almost no background. */
export function findDiagramFrames(model: PageModel, classes: readonly GroupClass[], viewFrame?: Box | null): Box[] {
  const frames = drawingFrames(model, classes).filter(frame => !viewFrame || !sameFrame(frame, viewFrame));
  if (frames.length === 0) return [];
  const { groups } = model;
  const network = frames.map(() => 0), background = frames.map(() => 0);
  model.segments.forEach((segment, id) => {
    const groupIndex = model.segmentGroup[id];
    const group = groups[groupIndex];
    const isNetwork = isMeasuredNetwork(classes[groupIndex]) || classes[groupIndex].candidates.length > 0;
    if (!isNetwork && !group.grey) return;
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    const length = segmentLength(segment);
    frames.forEach((frame, index) => {
      // Strictly inside: the frame's own edges (black is grey) are not the background it holds.
      if (!boxContains({ x0: frame.x0 + 1, y0: frame.y0 + 1, x1: frame.x1 - 1, y1: frame.y1 - 1 }, mid)) return;
      if (isNetwork) network[index] += length;
      else background[index] += length;
    });
  });
  return frames.filter((_, index) => network[index] > 0 && background[index] < 0.05 * network[index]);
}

export type Run = {
  a: number; b: number; offset: number; width: number; u: Point; n: Point; network: NetworkCode | null; candidates: NetworkCode[];
  /** Ends, along u, of the strokes the run is made of: where its sections may change DN. */
  breaks: number[];
  /** Present when paired outlines change width along this pipe; null inside the intervening fitting. */
  profileWidth?: number | null;
  /** The original, bounded rails on which a leader can land after they collapse onto this axis. */
  labelRails?: (RawSegment & { source?: Segment })[];
  /** Bores met by each explicit size on this axis, shared by its split pieces. */
  labelledWidths?: BoreHints;
  /** Exact ink styles (including layer, width and dash) of the strokes forming the band. */
  styles: number[];
  /** Printed strokes supporting this band, before its label or bore cuts. */
  printed: RawSegment[];
};

/**
 * Bands of one angle class, found locally: two strokes belong together when
 * they are within BAND_GAP_PT across and overlap (or touch within RUN_GAP_PT)
 * along; a group wider than BAND_MAX_PT (pipes side by side) is then split by
 * offset within itself only. An unrelated parallel stroke elsewhere on the
 * sheet never moves where a band starts. A filled outline's band is first taken
 * apart (pipe-outlines.ts): its sides and the strokes lying between them, at any
 * distance from a side, are one cluster, with the strokes alongside it as any
 * band takes them (within BAND_GAP_PT of a side, the whole within BAND_MAX_PT);
 * an outline within another and meeting it along is the same band, two outlines
 * whose widths only partly overlap are two. An outline holding two pipes (a
 * sleeve) is no band: its edges are clustered as any strokes.
 */
function localClusters(projected: readonly Projected[]): Projected[][] {
  const { bands, rest } = outlineBandClusters(projected, { gap: BAND_GAP_PT, width: BAND_MAX_PT });
  const parent = rest.map((_, index) => index);
  const find = (index: number): number => (parent[index] === index ? index : (parent[index] = find(parent[index])));
  const bins = new Map<number, number[]>();
  rest.forEach((entry, index) => {
    const key = Math.floor(entry.offset / BAND_GAP_PT);
    const list = bins.get(key);
    if (list) list.push(index);
    else bins.set(key, [index]);
  });
  for (const [key, list] of bins) {
    const pool = [...list, ...(bins.get(key + 1) ?? [])].sort((left, right) => rest[left].lo - rest[right].lo);
    let active: number[] = [];
    for (const index of pool) {
      const entry = rest[index];
      active = active.filter((other) => rest[other].hi + RUN_GAP_PT >= entry.lo);
      for (const other of active) {
        if (Math.abs(rest[other].offset - entry.offset) <= BAND_GAP_PT) parent[find(index)] = find(other);
      }
      active.push(index);
    }
  }
  const components = new Map<number, Projected[]>();
  rest.forEach((entry, index) => {
    const root = find(index);
    const list = components.get(root);
    if (list) list.push(entry);
    else components.set(root, [entry]);
  });
  const clusters: Projected[][] = [...bands];
  for (const component of components.values()) {
    const byOffset = [...component].sort((left, right) => left.offset - right.offset);
    let start = 0;
    while (start < byOffset.length) {
      let end = start + 1;
      while (end < byOffset.length && byOffset[end].offset - byOffset[end - 1].offset <= BAND_GAP_PT
        && byOffset[end].offset - byOffset[start].offset <= BAND_MAX_PT) end += 1;
      clusters.push(byOffset.slice(start, end));
      start = end;
    }
  }
  return clusters;
}

export function bundle(raw: readonly RawSegment[], independentlyMarked?: IndependentRails,
  scopeReview?: Set<NetworkCode>): Run[] {
  const items = circularOrder(raw.map((entry) => ({ ...entry, theta: orientation(entry.segment) })));
  const runs: Run[] = [];
  const monochrome: MonochromeBand[] = [];
  const directions: { u: Point; n: Point; strokes: () => readonly Projected[] }[] = [];
  let start = 0;
  while (start < items.length) {
    let end = start + 1;
    while (end < items.length && items[end].theta - items[end - 1].theta <= ANGLE_STEP && items[end].theta - items[start].theta <= ANGLE_SPAN) end += 1;
    const members = items.slice(start, end);
    let weight = 0, sx = 0, sy = 0;
    for (const member of members) {
      const length = segmentLength(member.segment);
      // Average the doubled angle so that orientations near 0 and π agree.
      sx += length * Math.cos(2 * member.theta);
      sy += length * Math.sin(2 * member.theta);
      weight += length;
    }
    const theta = weight > 0 ? Math.atan2(sy, sx) / 2 : members[0].theta;
    const u = { x: Math.cos(theta), y: Math.sin(theta) }, n = { x: -Math.sin(theta), y: Math.cos(theta) };
    const projected: Projected[] = members.map((member) => {
      const { x0, y0, x1, y1 } = member.segment;
      const a = x0 * u.x + y0 * u.y, b = x1 * u.x + y1 * u.y;
      return { lo: Math.min(a, b), hi: Math.max(a, b), offset: ((x0 + x1) / 2) * n.x + ((y0 + y1) / 2) * n.y, member };
    });
    directions.push({ u, n, strokes: locateInsulatedStrokes(projected, u, monochrome, independentlyMarked, scopeReview) });
    start = end;
  }
  resolveMonochromeBands(monochrome);
  for (const { u, n, strokes } of directions) {
    const located = strokes();
    for (const local of localClusters(scopeReview ? located.filter(stroke => !stroke.member.retained) : located)) {
      const cluster = [...local].sort((left, right) => left.lo - right.lo);
      type Bundle = Omit<Run, "printed"> & { weight: number; lowOffset: number; highOffset: number; strokes: Projected[] };
      let current: Bundle | null = null;
      const pending: Bundle[] = [];
      for (const entry of cluster) {
        const length = entry.hi - entry.lo;
        if (current !== null && entry.lo <= current.b + RUN_GAP_PT) {
          current.b = Math.max(current.b, entry.hi);
          current.offset += entry.offset * length;
          current.weight += length;
          current.lowOffset = Math.min(current.lowOffset, entry.printedOffset ?? entry.offset);
          current.highOffset = Math.max(current.highOffset, entry.printedOffset ?? entry.offset);
          current.breaks.push(entry.lo, entry.hi);
          current.strokes.push(entry);
          if (!current.styles.includes(entry.member.style)) current.styles.push(entry.member.style);
          for (const candidate of entry.member.candidates) if (!current.candidates.includes(candidate)) current.candidates.push(candidate);
          continue;
        }
        current = { a: entry.lo, b: entry.hi, offset: entry.offset * length, weight: length, width: 0, u, n,
          lowOffset: entry.printedOffset ?? entry.offset, highOffset: entry.printedOffset ?? entry.offset, network: entry.member.network, candidates: [...entry.member.candidates],
          breaks: [entry.lo, entry.hi], styles: [entry.member.style], strokes: [entry] };
        pending.push(current);
      }
      for (const run of pending) {
        const bundled: Run = { a: run.a, b: run.b, offset: run.weight > 0 ? run.offset / run.weight : run.lowOffset, width: tubeWidth(run.strokes) ?? run.highOffset - run.lowOffset,
          u: run.u, n: run.n, network: run.network, candidates: run.candidates, styles: run.styles, printed: run.strokes.map(stroke => stroke.member), breaks: run.breaks.filter((value) => value > run.a && value < run.b) };
        const railInk = run.strokes.flatMap(stroke => stroke.printedOffset === undefined ? []
          : clipToRun(stroke.member, { a: stroke.lo, b: stroke.hi, u }).map(ink =>
            ink === stroke.member && !stroke.labelSource ? ink : { ...ink, source: stroke.labelSource ?? stroke.member.segment }));
        if (railInk.length) bundled.labelRails = railInk;
        const sections = widthSections(run.strokes, bundled.offset, run.a, run.b);
        if (sections.length === 0) {
          runs.push(bundled);
          continue;
        }
        const labelledWidths = new Map<string, Set<number>>();
        for (const section of sections) runs.push({ ...bundled, ...section, labelledWidths, width: section.profileWidth ?? bundled.width,
          breaks: bundled.breaks.filter((value) => value > section.a && value < section.b) });
      }
    }
  }
  return runs;
}

export function dropCapsAndFittings(runs: Run[]): Run[] {
  const segments = runs.map(runSegment);
  const width = segments.reduce((max, segment) => Math.max(max, segment.x0, segment.x1), 1);
  const index = new SegmentIndex(segments, width);
  return runs.filter((run, id) => {
    const length = run.b - run.a;
    if (length > 2 * BAND_MAX_PT) return true;
    const segment = segments[id];
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    return !index.near(mid, BAND_MAX_PT).some((other) => {
      if (other === id) return false;
      const host = runs[other];
      if (host.b - host.a <= length) return false;
      if (orientationGap(orientation(segments[other]), orientation(segment)) < Math.PI / 6) return false;
      return distanceToSegment(mid, segments[other]) <= host.width / 2 + 1;
    });
  });
}

/**
 * One pipe whose strokes fall in a parent network and one of its members (the outlines read as HW-S by its labels,
 * the tint as HW by the legend) is measured once, as the member. The part of a parent's run along a member's run,
 * parallel (within ANGLE_SPAN), its axis at both ends of their overlap within the larger of half the member's band
 * width and RUN_GAP_PT of the member's axis, is dropped from the parent's run; the pieces left longer than RUN_GAP_PT
 * stay the parent's. Members, other networks and shared colours are kept whole.
 */
export function dropParentDoubles(runs: readonly Run[], width: number): Run[] {
  const parents = new Set<NetworkCode>(Object.values(PARENT_NETWORK));
  const segments = runs.map(runSegment);
  const index = new SegmentIndex(segments, width);
  return runs.flatMap((run, id) => {
    if (run.network === null || !parents.has(run.network)) return [run];
    const theta = orientation(segments[id]);
    const covered: Array<[number, number]> = [];
    const seen = new Set<number>([id]);
    for (let t = run.a; ; t = Math.min(run.b, t + index.cell)) {
      const point = { x: t * run.u.x + run.offset * run.n.x, y: t * run.u.y + run.offset * run.n.y };
      for (const other of index.near(point, index.cell)) {
        if (seen.has(other)) continue;
        seen.add(other);
        const member = runs[other];
        if (member.network === null || PARENT_NETWORK[member.network] !== run.network) continue;
        const segment = segments[other];
        if (orientationGap(orientation(segment), theta) > ANGLE_SPAN) continue;
        const t0 = segment.x0 * run.u.x + segment.y0 * run.u.y, t1 = segment.x1 * run.u.x + segment.y1 * run.u.y;
        const lo = Math.max(run.a, Math.min(t0, t1)), hi = Math.min(run.b, Math.max(t0, t1));
        if (hi <= lo) continue;
        const across = (along: number) => {
          const f = (along - t0) / (t1 - t0);
          return Math.abs((segment.x0 + f * (segment.x1 - segment.x0)) * run.n.x + (segment.y0 + f * (segment.y1 - segment.y0)) * run.n.y - run.offset);
        };
        const reach = Math.max(member.width / 2, RUN_GAP_PT);
        if (across(lo) <= reach && across(hi) <= reach) covered.push([lo, hi]);
      }
      if (t >= run.b) break;
    }
    if (covered.length === 0) return [run];
    const pieces: Run[] = [];
    const keep = (a: number, b: number) => {
      if (b - a > RUN_GAP_PT) pieces.push({ ...run, a, b, breaks: run.breaks.filter((value) => value > a && value < b) });
    };
    let cursor = run.a;
    for (const [lo, hi] of covered.sort((left, right) => left[0] - right[0])) {
      if (lo > cursor) keep(cursor, lo);
      cursor = Math.max(cursor, hi);
    }
    keep(cursor, run.b);
    return pieces;
  });
}

type LeaderIndex = {
  index: SegmentIndex;
  /** Per leader segment: its PDF subpath's joins, its extraction style if grey (else -1), and its extraction style. */
  paths?: { joins: ReadonlySet<number>; neutralStyles: readonly number[]; styles: readonly number[] };
};

function darkLeaderIndex(model: PageModel, classes: readonly GroupClass[], width: number,
  correspondences?: ReadonlyMap<string, VectorClass>, neutralOnly = false): LeaderIndex {
  const segments: Segment[] = [];
  const pathJoins = new Set<number>();
  const neutralStyles: number[] = [];
  const styles: number[] = [];
  const grey = model.extraction.groups.map((key) => isGrey(key.color));
  const dark = model.extraction.groups.map((key, style) => isDark(key.color) && (!neutralOnly || grey[style]));
  // Match buildPageModel's segment order. A layer may combine source styles;
  // the PDF subpath and extraction style preserve the origin of each segment.
  let end = 0;
  for (const path of model.extraction.paths) {
    const groupIndex = model.groupOf[path.group];
    if (model.groups[groupIndex].hidden) continue;
    const start = end;
    end += path.count - 1;
    if (isMeasuredNetwork(classes[groupIndex]) || classes[groupIndex].candidates.length > 0
      || isNetworkClass(correspondences?.get(model.groups[groupIndex].id) ?? null) || !dark[path.group]) continue;
    for (let id = start; id < end; id += 1) {
      if (id + 1 < end) pathJoins.add(segments.length);
      neutralStyles.push(grey[path.group] ? path.group : -1);
      styles.push(path.group);
      segments.push(model.segments[id]);
    }
  }
  return { index: new SegmentIndex(segments, width), paths: { joins: pathJoins, neutralStyles, styles } };
}

/** A leader followed from a label: its tip, its strokes and, from a classified page's index, their extraction styles. */
type LeaderTrace = { tip: Point; subpathJoins?: Point[]; segments: readonly Segment[]; styles?: ReadonlySet<number> };

function nextLeaderLeg({ index, paths }: LeaderIndex, id: number, step: number, tip: Point, visited: readonly Segment[]) {
  const neighbour = id + step;
  if (paths?.joins.has(Math.min(id, neighbour))) return { id: neighbour, step };
  // A coloured stroke ending against another subpath may have reached the pipe.
  // A split black/grey elbow can continue only in a single stroke of the same source style.
  const style = paths?.neutralStyles[id];
  if (style === -1) return null;
  let continuation: { id: number; step: number } | null = null;
  for (const other of index.near(tip, 0.6)) {
    const segment = index.segments[other];
    if (other === id || (paths && (paths.neutralStyles[other] !== style || visited.includes(segment)))) continue;
    const atStart = Math.hypot(segment.x0 - tip.x, segment.y0 - tip.y) <= 0.5;
    if (!atStart && Math.hypot(segment.x1 - tip.x, segment.y1 - tip.y) > 0.5) continue;
    if (continuation) return null;
    continuation = { id: other, step: atStart ? 1 : -1 };
    if (!paths) break; // Geometry-only callers retain their first endpoint match.
  }
  return continuation;
}

function traceLeaderTips(block: LabelBlock, leaders: LeaderIndex, scope: "group" | "size"): LeaderTrace[] {
  const traces: LeaderTrace[] = [];
  const h = block.height;
  const box = { x0: block.box.x0 - 1.2 * h, y0: block.box.y0 - 1.2 * h, x1: block.box.x1 + 1.2 * h, y1: block.box.y1 + 1.2 * h };
  const radius = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  // A rotated text line leaves empty triangles in its axis-aligned search box.
  const glyphs = scope === "size" ? block.glyphs.map(line => ({ line, c: Math.cos(line.angle), s: Math.sin(line.angle) })) : [];
  const touchesText = (point: Point) => glyphs.some(({ line, c, s }) => {
    const dx = point.x - line.x, dy = point.y - line.y;
    const along = dx * c + dy * s, above = dx * s - dy * c;
    const margin = 1.2 * line.height;
    return along >= -margin && along <= line.width + margin && above >= -margin && above <= line.height + margin;
  });
  for (const id of leaders.index.near(block.centre, radius)) {
    const segment = leaders.index.segments[id];
    const ends = [{ x: segment.x0, y: segment.y0 }, { x: segment.x1, y: segment.y1 }];
    const inBox = scope === "size" ? ends.map(touchesText) : ends.map(end => boxContains(box, end));
    // An underline starts or ends at its label: a wall that only passes under it is not one.
    const under = inBox.some(Boolean) && distanceToSegment(block.centre, segment) <= 1.2 * h
      && orientationGap(orientation(segment), ((block.angle % Math.PI) + Math.PI) % Math.PI) <= (5 * Math.PI) / 180;
    if (!under && !inBox.some(Boolean)) continue;
    for (const [endIndex, end] of ends.entries()) {
      if (!under && inBox[endIndex]) continue;
      let tip = end, currentId = id, step = endIndex === 0 ? -1 : 1;
      const segments = [segment];
      const ids = [id];
      const subpathJoins: Point[] = [];
      let leg = nextLeaderLeg(leaders, currentId, step, tip, segments);
      while (leg && segments.length <= 5) {
        if (scope === "size" && leaders.paths &&
          (leg.id !== currentId + step || !leaders.paths.joins.has(Math.min(currentId, leg.id)))) subpathJoins.push(tip);
        currentId = leg.id;
        ids.push(currentId);
        step = leg.step;
        const next = leaders.index.segments[currentId];
        tip = step > 0 ? { x: next.x1, y: next.y1 } : { x: next.x0, y: next.y0 };
        segments.push(next);
        leg = nextLeaderLeg(leaders, currentId, step, tip, segments);
      }
      if (leaders.paths && leg) continue; // Exploring only part of a leader does not establish its tip.
      if (leaders.paths && currentId === id && inBox[endIndex]) continue;
      const paths = leaders.paths;
      traces.push(paths ? { tip, segments, subpathJoins, styles: new Set(ids.map((leader) => paths.styles[leader])) } : { tip, segments });
    }
  }
  return traces;
}

export function leaderTips(block: LabelBlock, leaders: SegmentIndex, scope: "group" | "size" = "group"): Point[] {
  // The group-evidence caller supplies a geometry-only index.
  return traceLeaderTips(block, { index: leaders }, scope).map(({ tip }) => tip);
}

/** Votes needed, and agreement among them, for a label vote to classify a colour group. */
export const LABEL_VOTES = { minimum: 2, agreement: LABEL_AGREEMENT } as const;
/** Votes for its network a colour needs, classified by its own votes, to stand as the proof of its tint family. */
export const LABEL_FAMILY = { provenVotes: 5 } as const;

/** The leading network of a tally, its votes and all the votes. */
function leadingVote(tally: ReadonlyMap<NetworkCode, number>) {
  const total = [...tally.values()].reduce((sum, count) => sum + count, 0);
  const [network, count] = [...tally.entries()].sort((left, right) => right[1] - left[1])[0];
  return { network, count, total };
}

type LeaderHit = LeaderTrace & { id: number; distance: number; ties?: LeaderHit[] };

/** Strokes this much farther from a leader's tip than the nearest one are reached alike (plot precision). */
export const TIP_PRECISION_PT = 0.1;

/**
 * The stroke a label's leaders land on: the nearest pipe ink at the tip of any of its traces, the first read when two
 * are as near. A trace whose nearest stroke at its tip is its own ink (a stroke of one of its own styles, none nearer)
 * loses to any other trace landing as near, within TIP_PRECISION_PT (TI-760): the edges of a dark symbol printed
 * beside a label start in its box and are traced as leaders, then end on the symbol's other edges at 0 pt, as near as
 * the label's own leader on its pipe, and were read first. Nearer than every other trace, it keeps the label (a dark
 * stroke takes no vote): a farther trace, often another pipe's stroke starting by the label, never takes it over.
 * A black leader's ink is never a pipe's.
 */
function landingHit(model: PageModel, candidates: SegmentIndex, traces: readonly LeaderTrace[]): LeaderHit | null {
  const landings: Array<{ hit: LeaderHit; own: boolean }> = [];
  for (const trace of traces) {
    let nearest: LeaderHit | null = null;
    let ownInk = Infinity;
    for (const id of candidates.near(trace.tip, LEADER_REACH_PT)) {
      const segment = model.segments[id];
      // Both indexes hold the original segments. A separate stroke of the same colour can still be the target.
      if (trace.segments.includes(segment)) continue;
      const distance = distanceToSegment(trace.tip, segment);
      if (distance > LEADER_REACH_PT) continue;
      if (trace.styles?.has(model.segmentStyle[id])) ownInk = Math.min(ownInk, distance);
      if (!nearest || distance < nearest.distance) nearest = { ...trace, id, distance };
    }
    if (nearest) landings.push({ hit: nearest, own: ownInk <= nearest.distance });
  }
  let first: LeaderHit | null = null;
  for (const { hit } of landings) if (!first || hit.distance < first.distance) first = hit;
  if (!first) return null;
  const ties = landings.filter(({ hit, own }) => !own && hit.distance <= first.distance + TIP_PRECISION_PT).map(({ hit }) => hit);
  const best = ties.reduce<LeaderHit | null>((kept, hit) => (!kept || hit.distance < kept.distance ? hit : kept), null);
  return { ...(best ?? first), ties };
}

/**
 * The actual band at a leader tip: parallel outlines/core of a single tint family, plus unresolved crossings. For the
 * label vote, `reached` holds the groups of that tint family (same layer, at an elbow in either direction) the tip
 * reaches as near as the landing stroke (TIP_PRECISION_PT), and `foreign` those of any other: a band's fill and outlines
 * are drawn over one another, and which of them a tip lands on is only the order of the drawing.
 */
function pipeBandAtTip(model: PageModel, candidates: SegmentIndex, hit: LeaderHit) {
  const first = model.segmentGroup[hit.id];
  const target = model.groups[first];
  const color = model.extraction.groups[model.segmentStyle[hit.id]].color;
  const angle = orientation(model.segments[hit.id]);
  const members = new Set([first]);
  const competing = new Set<number>();
  const reached = new Set([first]);
  const foreign = new Set<number>();
  for (const id of candidates.near(hit.tip, BAND_GAP_PT)) {
    const group = model.segmentGroup[id];
    if (group === first || hit.segments.includes(model.segments[id])) continue;
    const distance = distanceToSegment(hit.tip, model.segments[id]);
    if (distance > BAND_GAP_PT) continue;
    const otherColor = model.extraction.groups[model.segmentStyle[id]].color;
    const parallel = orientationGap(angle, orientation(model.segments[id])) <= 3 * Math.PI / 180;
    const family = model.groups[group].layer === target.layer
      && (otherColor === color || isTintOrShade(otherColor, color) || isTintOrShade(color, otherColor));
    const alike = distance <= hit.distance + TIP_PRECISION_PT; // indistinguishable tips at plot precision
    if (family && parallel) members.add(group);
    else if (alike) competing.add(group);
    if (alike) (family ? reached : foreign).add(group);
  }
  return { members, competing, reached, foreign };
}

/**
 * Label votes (keywords printed on the plan, TI-662 step 3): a colour group
 * the legend does not name, neither near-white, grey nor dark, whose strokes
 * lie at the end of the leaders of at least LABEL_VOTES.minimum labels naming
 * one network (80 % of its votes) takes that network. Plans whose legend omits
 * a network (chilled water « EG-A / EG-R » beside an air legend) are read this way.
 * A pipe is drawn as a band, its outline in one colour and its fill in a tint of it, and a leader may end on
 * the pipe drawn beside it: a group whose own votes fall under that agreement still takes the network more than
 * half of them name (3 votes at least, then: 2 agreeing votes classify it by themselves) when
 * - a colour of its tint family (a tint or a shade of its colour, or the colour it is a tint or a shade of;
 *   another width of its own colour is no tint) has that network by its own votes, at least
 *   LABEL_FAMILY.provenVotes of them for that network,
 * - no colour of the family has another network by its own votes (one outline colour would border pipes of
 *   two networks: it stays « à revoir », however many votes the first one has), and
 * - the votes of the group and of its whole family, counted together, reach the agreement for that network.
 * A group with a single vote of its own, or none, is never classified by its family; near-white, grey and dark
 * groups get no vote, so they never are either.
 */
export function classifyByLabels(model: PageModel, classes: readonly GroupClass[], labels: readonly LabelBlock[],
  correspondences?: ReadonlyMap<string, VectorClass>) {
  const width = Math.max(model.extraction.width, 1);
  const leaders = darkLeaderIndex(model, classes, width, correspondences);
  // Prefer neutral strokes anchored at the label of an unlisted fluid when present.
  const neutralLeaders = labels.some((block) => block.label.unlistedFluid)
    ? darkLeaderIndex(model, classes, width, correspondences, true) : null;
  // A leader lands on the closest visible pipe, including a pipe already named by the legend.
  // Looking only at unclassified colours would redirect a drain's labels onto its neighbour.
  const pipeInk = model.extraction.groups.map((key) => !isGrey(key.color));
  const candidates = new SegmentIndex(model.segments.map((segment, id) => (pipeInk[model.segmentStyle[id]] && !model.segmentNearWhite[id]
    ? segment : { x0: NaN, y0: NaN, x1: NaN, y1: NaN })), width);
  const votes = new Map<number, Map<NetworkCode, number>>();
  const unlisted = new Map<number, Set<LabelBlock>>();
  const ambiguous = new Set<number>();
  /** Per group, the network of each label anchored on its band, one entry per label (the rules weigh them, TI-704). */
  const printedNetworks = new Map<number, NetworkCode[]>();
  const targets = new Map<LabelBlock, NonNullable<LabelBlock["unlistedTarget"]>>();
  const heldLabels = new Set<LabelBlock>();
  const heldGroups = heldLegendGroups(model, classes, correspondences);
  const bandOf = (block: LabelBlock) => (at: LeaderHit) => (at.distance <= BAND_GAP_PT && !block.superposed ? pipeBandAtTip(model, candidates, at) : null);
  const landings = new Map(labels.map((block) => {
    const neutralTraces = block.label.unlistedFluid && neutralLeaders ? traceLeaderTips(block, neutralLeaders, "group") : [];
    return [block, landingHit(model, candidates, neutralTraces.length > 0 ? neutralTraces : traceLeaderTips(block, leaders, "group"))] as const;
  }));
  const fluidBands = soleFluidBands(model, [...landings], (block, at) => bandOf(block)(at));
  // Network labels first: a tie of a fluid's leader weighs the labels anchored on each band (classify.ts strayLeaderLanding).
  [...labels.filter((block) => !block.label.unlistedFluid), ...labels.filter((block) => block.label.unlistedFluid)].forEach((block) => {
    const { network, unlistedFluid } = block.label, hit = landings.get(block) ?? null, bandAt = bandOf(block);
    if (!network && !unlistedFluid) return;
    const best = hit && unlistedFluid ? strayLeaderLanding(model, classes, hit.ties ?? [], bandAt, printedNetworks, fluidBands.get(unlistedFluid)) ?? hit : hit;
    if (!best) {
      if (pointsAtHeldInlineStroke(block, candidates, model, classes, heldGroups, correspondences)) heldLabels.add(block);
      return;
    }
    const group = model.segmentGroup[best.id];
    const held = heldGroups.get(group);
    if (held === "non_project") {
      heldLabels.add(block);
      return;
    }
    // A leader clearly pointing at held ink cannot supply the dimensions of another pipe. Its network name
    // can still corroborate other compatible strokes of its band through the ordinary voting rules.
    if (held === "detached_tint" && best.distance <= DIRECT_TINT_LABEL_DISTANCE_PT) heldLabels.add(block);
    const band = bandAt(best);
    if (unlistedFluid) {
      if (!band || block.label.dn === null) return;
      const members = new Set([...band.members, ...band.competing]);
      for (const member of members) {
        if (band.competing.size > 0) {
          // At a crossing an existing legend keeps its authority. Unnamed groups wait for a mapping.
          if (classes[member].class !== null || classes[member].candidates.length > 0) continue;
          ambiguous.add(member);
        }
        const held = unlisted.get(member) ?? new Set<LabelBlock>();
        held.add(block);
        unlisted.set(member, held);
      }
      if (band.competing.size === 0) targets.set(block, { tip: best.tip, groups: [...band.members], ...(best.id !== hit?.id ? { retargeted: true as const } : {}) });
      return;
    }
    if (!network) return;
    if (band && band.competing.size === 0) {
      for (const member of band.members) {
        printedNetworks.set(member, [...(printedNetworks.get(member) ?? []), network]);
      }
    }
    // The landing stroke's group takes the label's vote, and so does each other group of its tint family the tip reaches
    // alike, when no other family's stroke is reached as near (TI-760: which of a band's strokes drawn over one another
    // a tip lands on is only the order of the drawing); never a pale one (no tint inherits a network, D34). A group a
    // legend or layer names, one with legend candidates and a dark one take none: a dark coloured stroke can be a
    // physical target, but does not gain a traditional colour vote.
    const voters = band && band.foreign.size === 0
      ? [group, ...[...band.reached].filter((member) => member !== group && !isPaleColor(model.groups[member].key.color))]
      : [group];
    for (const member of voters) {
      if (model.groups[member].layer !== null || classes[member].class !== null || classes[member].candidates.length > 0 || classes[member].legendReview
        || isDark(model.groups[member].key.color)) continue;
      const tally = votes.get(member) ?? new Map<NetworkCode, number>();
      tally.set(network, (tally.get(network) ?? 0) + 1);
      votes.set(member, tally);
    }
  });
  const voted = new Map<number, NetworkCode>();
  for (const [group, tally] of votes) {
    const { network, count, total } = leadingVote(tally);
    if (total >= LABEL_VOTES.minimum && count / total >= LABEL_VOTES.agreement) voted.set(group, network);
  }
  // Tint families: the groups voted on whose colour is a tint or a shade of the group's, or the other way round.
  const colorOf = (group: number) => model.groups[group].key.color;
  const familyOf = (group: number) => [...votes.keys()].filter((other) => other !== group
    && (isTintOrShade(colorOf(other), colorOf(group)) || isTintOrShade(colorOf(group), colorOf(other))));
  const byFamily = new Map<number, NetworkCode>();
  for (const [group, tally] of votes) {
    if (voted.has(group)) continue;
    const own = leadingVote(tally);
    if (own.total < LABEL_VOTES.minimum || 2 * own.count <= own.total) continue;
    const family = familyOf(group);
    if (!family.some((other) => voted.get(other) === own.network && leadingVote(votes.get(other) as Map<NetworkCode, number>).count >= LABEL_FAMILY.provenVotes)) continue;
    if (family.some((other) => voted.has(other) && voted.get(other) !== own.network)) continue;
    let total = 0, agreeing = 0;
    for (const member of [group, ...family]) {
      for (const [network, count] of votes.get(member) as Map<NetworkCode, number>) {
        total += count;
        if (network === own.network) agreeing += count;
      }
    }
    if (agreeing / total >= LABEL_VOTES.agreement) byFamily.set(group, own.network);
  }
  const fluidsOf = (blocks: ReadonlySet<LabelBlock>) => new Set([...blocks].map((block) => block.label.unlistedFluid));
  const mappedLabels = labels.filter((block) => !heldLabels.has(block)).map((block) => {
    const target = targets.get(block);
    if (!target) return block;
    const mappings = new Set<NetworkCode>();
    for (const group of target.groups) {
      const chosen = correspondences?.get(model.groups[group].id) ?? null;
      if (isNetworkClass(chosen) && fluidsOf(unlisted.get(group)!).size === 1) mappings.add(chosen);
    }
    const network = mappings.size === 1 ? [...mappings][0] : null;
    return { ...block, label: { ...block.label, network }, unlistedTarget: target };
  });
  const assigned = classes.map((entry, group): GroupClass => {
    if (entry.legendReview) return entry;
    const held = unlisted.get(group);
    if (held) {
      const sizes = new Set([...held].flatMap(({ label }) => label.dn === null ? [] : [printedSize(label.dn, label.notation)]));
      const fluids = fluidsOf(held);
      const named = new Set(printedNetworks.get(group));
      if (isMeasuredNetwork(entry)) named.add(entry.class);
      for (const candidate of entry.candidates) named.add(candidate);
      const shared = named.size > 0 || fluids.size > 1;
      // A CAD style may be reused on separate pipes. The attached labels then decide each component.
      return { class: null, source: "label", confidence: null, candidates: [...named], sharedLabelStyle: shared || undefined,
        proposal: `${ambiguous.has(group) || shared ? "Rappels à vérifier" : "Réseau à rattacher"} : ${[...fluids, ...sizes, ...named].join(" · ")}` };
    }
    const network = voted.get(group) ?? byFamily.get(group);
    if (network !== undefined) return { class: network, source: "label", confidence: null, candidates: [] };
    const direct = printedNetworks.get(group);
    return direct && entry.class === null && entry.candidates.length === 0 ? { ...entry, labelNetworks: [...direct] } : entry;
  });
  return { classes: assigned, labels: mappedLabels };
}

const fitsNetwork = (run: Pick<Run, "network" | "candidates">, network: NetworkCode | null) => network === null || run.network === network
  || run.candidates.includes(network) || (run.network !== null && commonNetwork([run.network, network]) === run.network);

type Attachment = { block: LabelBlock; t: number; ambiguousLeader: boolean };

/**
 * Labels on the runs of their network: by a leader whose end is nearest a run (within LEADER_REACH_PT),
 * else inline, on the nearest parallel run within 2.5 label heights. Each attachment keeps its position
 * along the run (t, in the run's direction), where a change of DN is looked for.
 */
function attachLabels(runs: readonly Run[], leaders: LeaderIndex, labels: readonly LabelBlock[], width: number,
  groupOf: PageModel["groupOf"], leadersOnly = false) {
  const segments = runs.map(runSegment);
  const index = new SegmentIndex(segments, width);
  const targets = runLabelTargets(runs, index, width);
  let textIndex: SegmentIndex | undefined;
  const atOtherLabel = (tip: Point, block: LabelBlock) => {
    textIndex ??= new SegmentIndex(labels.map(({ box }) => box), width);
    return textIndex.near(tip, 0).some(id => labels[id] !== block && labels[id].lines.some(box => boxContains(box, tip)));
  };
  const attached = runs.map(() => [] as Attachment[]);
  const crossings = runs.map(() => [] as number[]);
  let count = 0;
  for (const block of labels) {
    const target = block.unlistedTarget;
    if (block.label.network === null && !target) continue;
    const accepts = (id: number, style?: number) =>
      (!target || (style === undefined ? runs[id].styles : [style]).some(pen => target.groups.includes(groupOf[pen])))
      && (block.label.network !== null || runs[id].network === null) && fitsNetwork(runs[id], block.label.network);
    const tips = target ? [target.tip] : traceLeaderTips(block, leaders, "size").flatMap(({ tip, subpathJoins }) => {
      // Two separately printed arrows can meet on the pipe. Following the second arrow backwards
      // ends inside its label. Only their join on actual pipe ink can then identify the target.
      if (!subpathJoins?.length || !atOtherLabel(tip, block)) return [tip];
      return subpathJoins.filter(join => targets.leader([join], INK_TOLERANCE, accepts) !== null);
    });
    const hits = targets.leader(tips, LEADER_REACH_PT, accepts, block.label.dn !== null)
      ?? (!leadersOnly && !target ? targets.inline(block, accepts) : null);
    if (!hits || hits === "shared") continue;
    if ("crossings" in hits) {
      for (const { id, at } of hits.crossings) {
        const { u } = runs[id];
        crossings[id].push(at.x * u.x + at.y * u.y);
      }
      continue;
    }
    count += 1;
    for (const { id, at } of hits) {
      const run = runs[id];
      const ambiguousLeader = tips.some(tip => !boxContains(block.box, tip) && Math.hypot(tip.x - at.x, tip.y - at.y) > 2.5 * block.height);
      attached[id].push({ block, t: at.x * run.u.x + at.y * run.u.y, ambiguousLeader });
    }
  }
  return { labels: attached, crossings, count };
}

/** Stroke ends within RUN_GAP_PT of each other are one place. */
function places(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const groups: number[][] = [];
  for (const value of sorted) {
    const last = groups[groups.length - 1];
    if (last && value - last[last.length - 1] <= RUN_GAP_PT) last.push(value);
    else groups.push([value]);
  }
  return groups.map((group) => group.reduce((sum, value) => sum + value, 0) / group.length);
}

const valueOf = (block: LabelBlock) => (block.label.dn === null ? null
  : JSON.stringify([block.label.dn, block.label.notation, block.label.material, block.label.insulated]));

/** Whether the DN-bearing labels of a piece disagree (DN, its notation, material or insulation). */
function disagree(labels: readonly Attachment[]) {
  return new Set(labels.map((entry) => valueOf(entry.block)).filter((value) => value !== null)).size > 1;
}

/** The distinct values (DN, material, insulation) of a cluster of DN-bearing labels, as one key. */
const valuesOf = (cluster: readonly Attachment[]) => [...new Set(cluster.map((entry) => valueOf(entry.block)))].sort().join("|");

/**
 * Runs cut where their labels change DN, material or insulation. The DN-bearing labels are grouped by place: each
 * within LABEL_CUT_MIN_PT of the previous one along the run (printed at the same place, above and below) is in its
 * group. Between two consecutive groups of different values, the run is cut at the stroke end nearest the middle of
 * their facing labels, or at that middle when no stroke ends between them (no cut when it falls off the run). A
 * piece whose labels disagree (a group of two values) stays « conflict ».
 */
function splitAtLabelChanges(runs: readonly Run[], labels: ReadonlyArray<readonly Attachment[]>, crossings: readonly number[][]) {
  const pieces: Array<{ run: Run; labels: Attachment[]; conflict: boolean; reviewDiameterCrossing?: true }> = [];
  runs.forEach((run, id) => {
    const own = [...labels[id]].sort((left, right) => left.t - right.t);
    // Distinct printed bores were observed on this axis. Competing size callouts on one stable bore
    // with an ambiguous leader do not establish another reducer or a size on either side of it.
    if (typeof run.profileWidth === "number" && own.some(entry => entry.ambiguousLeader && entry.block.label.dn !== null)
      && new Set(own.flatMap(({ block }) => block.label.dn === null ? [] : [block.label.dn])).size > 1) {
      pieces.push({ run, labels: own, conflict: true, ...(crossings[id].length && { reviewDiameterCrossing: true }) });
      return;
    }
    const groups: Attachment[][] = [];
    for (const entry of own) {
      if (valueOf(entry.block) === null) continue;
      const last = groups[groups.length - 1];
      if (last && entry.t - last[last.length - 1].t <= LABEL_CUT_MIN_PT) last.push(entry);
      else groups.push([entry]);
    }
    const cuts: number[] = [];
    for (let index = 1; index < groups.length; index += 1) {
      if (valuesOf(groups[index - 1]) === valuesOf(groups[index])) continue;
      const left = groups[index - 1][groups[index - 1].length - 1], right = groups[index][0];
      const low = Math.max(left.t, run.a + RUN_GAP_PT), high = Math.min(right.t, run.b - RUN_GAP_PT);
      const middle = (left.t + right.t) / 2;
      const between = places(run.breaks.filter((value) => value > low && value < high));
      const cut = between.length === 0 ? middle : between.reduce((best, value) => (Math.abs(value - middle) < Math.abs(best - middle) ? value : best));
      if (cut > low && cut < high) cuts.push(cut);
    }
    const bounds = [run.a, ...cuts, run.b];
    for (let index = 1; index < bounds.length; index += 1) {
      const a = bounds[index - 1], b = bounds[index];
      const first = index === 1, last = index === bounds.length - 1;
      const held = own.filter((entry) => (first || entry.t >= a) && (last || entry.t < b));
      const conflict = disagree(held);
      const reviewDiameterCrossing = crossings[id].some(t => t >= a && t <= b)
        && (conflict || !held.some(entry => valueOf(entry.block) !== null));
      pieces.push({ run: { ...run, a, b, breaks: run.breaks.filter((value) => value > a && value < b) },
        labels: held, conflict, ...(reviewDiameterCrossing && { reviewDiameterCrossing: true }) });
    }
  });
  return pieces;
}

export function measureNetworks(input: {
  model: PageModel;
  classes: readonly GroupClass[];
  legend: PageLegend;
  labels: readonly LabelBlock[];
  denominator: number | null;
  viewFrame?: Box | null;
}): NetworkMeasure {
  const { model, classes } = input;
  const frames = findDiagramFrames(model, classes, input.viewFrame);
  const excludedBoxes = [...input.legend.boxes, ...frames];
  const read: number[] = [];
  let excluded = 0;
  model.segments.forEach((segment, id) => {
    const entry = classes[model.segmentGroup[id]];
    if (!isMeasuredNetwork(entry) && entry.candidates.length === 0) return;
    // A near-white stroke of a network layer is background drawn in that layer, never pipe.
    if (model.segmentNearWhite[id]) return;
    const mid = { x: (segment.x0 + segment.x1) / 2, y: (segment.y0 + segment.y1) / 2 };
    if (excludedBoxes.some((box) => boxContains(box, mid))) {
      excluded += 1;
      return;
    }
    if (segmentLength(segment) > 1e-6) read.push(id);
  });
  const width = Math.max(model.extraction.width, 1);
  const leaders = darkLeaderIndex(model, classes, width);
  const { excluded: retained, review: scopeReview } = retainedExistingSegments(model, classes, input.labels, read,
    block => traceLeaderTips(block, leaders, "size").map(trace => trace.tip), LEADER_REACH_PT);
  excluded += retained.size;
  // A closed outline is its band: the edges facing each other across its inside are its two sides, cut to its axis.
  const outlines = closedOutlineBands(model, new Set(retained.size ? read.filter(id => !retained.has(id)) : read), { angle: ANGLE_SPAN, width: BAND_MAX_PT });
  const straight = straightPathIds(model);
  const raw = read.map((id): RawSegment => {
    const entry = classes[model.segmentGroup[id]];
    const side = outlines.get(id);
    return { segment: side?.segment ?? model.segments[id], network: isMeasuredNetwork(entry) ? entry.class : null, candidates: entry.candidates,
      style: model.segmentStyle[id], band: side?.band, straight: straight[id], ...(retained.has(id) && { retained: true }) };
  });
  // Networks are bundled apart: two pipes of different networks side by side never make one run.
  const byNetwork = new Map<string, RawSegment[]>();
  for (const entry of raw) {
    const network = entry.network ?? `?${entry.candidates.join("+")}`;
    const key = `${network}:${JSON.stringify(model.extraction.groups[entry.style].layer)}`;
    const list = byNetwork.get(key);
    if (list) list.push(entry);
    else byNetwork.set(key, [entry]);
  }
  // A cap or a fitting outline lies across a pipe of its own network: another network's short pipe is pipe.
  // A parent's run on a member's axis is that member's pipe drawn again: it counts once, as the member.
  const terminals: TerminalMark[] = [];
  const independentlyMarked = railCallouts(raw, input.labels, width, LEADER_REACH_PT, block => (block.unlistedTarget?.retargeted ? [block.unlistedTarget.tip] : traceLeaderTips(block, leaders, "size").map(trace => trace.tip)), fitsNetwork);
  const bundleMarked = (segments: readonly RawSegment[]) => bundle(segments, independentlyMarked, retained.size ? scopeReview : undefined);
  const bands = [...byNetwork.keys()].sort().flatMap((key) => dropCapsAndFittings(bundleMarked(withoutTerminalSymbols(byNetwork.get(key) ?? [], model.extraction.groups, BAND_MAX_PT, terminals))));
  // Distinct specifications at the two printed leader tips identify separate pipes. A station outside the
  // other trace does not say which pipe occupies their common footprint.
  const described = input.labels.filter(hasPipeSpecification);
  let originalLabels: Attachment[][] | undefined;
  const independentlyLabelled = (a: number, b: number) => {
    if (described.length < 2) return false;
    originalLabels ??= attachLabels(bands, leaders, described, width, model.groupOf, true).labels;
    if (!originalLabels[a].length || !originalLabels[b].length) return false;
    const over = (entries: Attachment[], run: Run, other: Run) => entries.filter(({ t }) => {
      const x = t * run.u.x + run.offset * run.n.x, y = t * run.u.y + run.offset * run.n.y;
      const projected = x * other.u.x + y * other.u.y;
      return projected >= other.a - RUN_GAP_PT && projected <= other.b + RUN_GAP_PT;
    }).map(entry => entry.block.label);
    const left = over(originalLabels[a], bands[a], bands[b]), right = over(originalLabels[b], bands[b], bands[a]);
    return left.length > 0 && right.length > 0 && left.every(l => right.every(r => specificationsConflict(l, r)));
  };
  const tolerance = { angle: ANGLE_SPAN, band: BAND_MAX_PT, gap: RUN_GAP_PT };
  const repeated = removeRepeatedPipeStrokes(bands, model.extraction.groups, width, tolerance, bundleMarked, independentlyLabelled);
  // Dashes drawn one by one, of regular pitch, are one pipe from the first dash to the last (pipe-dashes.ts).
  const distinct = joinDashSeries(repeated, width, { ...tolerance, edge: BAND_GAP_PT });
  const bundled = dropParentDoubles(distinct, width);
  const attached = attachLabels(bundled, leaders, input.labels, width, model.groupOf);
  const pieces = splitAtLabelChanges(bundled, attached.labels, attached.crossings);
  const runs = pieces.map((piece) => piece.run);
  const segments = runs.map(runSegment);
  const runIndex = new SegmentIndex(segments, width);
  const result: NetworkRun[] = runs.map((run, id) => ({
    network: run.network, candidates: [...run.candidates].sort(), segment: segments[id], length_pt: run.b - run.a, width_pt: run.width,
    ...(pieces[id].reviewDiameterCrossing && { reviewDiameterCrossing: true }),
    dn: null, notation: null, material: null, insulated: false, label: null, attached: pieces[id].conflict ? "conflict" : null,
  }));
  const attachedLabels = attached.count;
  const incomplete = input.labels.filter((block) => block.label.dn === null || block.label.network === null).length;
  // The label of each run: one with a DN when there is one (all of a piece's DN-bearing labels agree), and the
  // network its DN carries: the one containing every network its DN-bearing labels name (« EU » and « EU/EV »: EU/EV).
  const labelled = new Map<number, { block: LabelBlock; networks: NetworkCode[] }>();
  pieces.forEach((piece, id) => {
    for (const { block } of piece.labels) {
      if (block.label.network === null) continue;
      const known = labelled.get(id);
      if (!known) labelled.set(id, { block, networks: [] });
      else if (known.block.label.dn === null && block.label.dn !== null) known.block = block;
      if (block.label.dn !== null && block.label.network !== null) labelled.get(id)?.networks.push(block.label.network);
    }
  });
  const neighbours = axisNeighbours(runIndex, JOIN_PT, id => result[id].width_pt);
  // Shared colours: the network of the labels of the component, among its candidates.
  const component = result.map(() => -1);
  let components = 0;
  result.forEach((_, id) => {
    if (component[id] >= 0) return;
    const queue = [id];
    component[id] = components;
    while (queue.length) {
      const current = queue.shift() as number;
      // A component joins runs of one network, or shared-colour runs of the same candidates: never across networks.
      const same = (other: NetworkRun) => (result[current].network !== null ? other.network === result[current].network
        : other.network === null && other.candidates.join() === result[current].candidates.join());
      for (const next of neighbours[current]) if (component[next] < 0 && same(result[next])) {
        component[next] = components;
        queue.push(next);
      }
    }
    components += 1;
  });
  // Every label attached to the component counts: two candidates named on one run leave it « à revoir ».
  const componentNetwork = new Map<number, NetworkCode | null>();
  pieces.forEach((piece, id) => {
    const run = result[id];
    for (const { block } of piece.labels) {
      if (run.network !== null) continue;
      if (block.label.network === null) {
        if (block.unlistedTarget) componentNetwork.set(component[id], null);
        continue;
      }
      if (!run.candidates.includes(block.label.network)) continue;
      const known = componentNetwork.get(component[id]);
      componentNetwork.set(component[id], known === undefined || known === block.label.network ? block.label.network : null);
    }
  });
  result.forEach((run, id) => {
    const decided = componentNetwork.get(component[id]) ?? null;
    if (run.network === null && decided !== null && run.candidates.includes(decided)) run.network = decided;
  });
  // DN and material: from labelled runs to connected runs of the same network, or of a parent and its members
  // (never two members, even through their parent's run: a DN carries its label's network), nearest first
  // (breadth first, one join at a time; of the DN reaching a run at once, one of the run's own network first).
  // Each network carried goes its own way: a run another network's DN reached first still lets this one pass on.
  // A conflict run keeps DN null but lets the DN pass on to the runs beyond it.
  type MappedBand = { component: number; groups: readonly number[] };
  type Carried = { network: NetworkCode | null; dn: number; notation: SizeNotation | null; material: MaterialCode | null; insulated: boolean;
    label: string; sizeKey: string; mappedBand?: MappedBand };
  const mappedBands = new Map<number, MappedBand>();
  const permitsSize = (run: Run, sizeKey: string) => {
    const widths = run.labelledWidths?.get(sizeKey);
    return !widths || [...widths].some(width => passesProfile(width, run.profileWidth));
  };
  const passed = new Set<string>();
  const pass = (id: number, network: NetworkCode | null) => `${id}|${network ?? ""}`;
  let frontier: Array<{ id: number; carried: Carried }> = [];
  for (const [id, { block, networks }] of labelled) {
    const run = result[id];
    if (block.label.dn === null || run.attached === "conflict") continue;
    run.dn = block.label.dn;
    run.notation = block.label.notation;
    run.material = block.label.material;
    run.insulated = block.label.insulated;
    run.label = block.text;
    run.attached = "label";
    const network = commonNetwork(networks) ?? run.network;
    const sizeKey = JSON.stringify([run.material, run.dn, run.notation]);
    const { labelledWidths, profileWidth } = runs[id];
    if (labelledWidths && typeof profileWidth === "number") {
      const widths = labelledWidths.get(sizeKey) ?? new Set<number>();
      widths.add(profileWidth);
      labelledWidths.set(sizeKey, widths);
    }
    passed.add(pass(id, network));
    const mappedBand = runs[id].network === null && block.unlistedTarget && run.network === block.label.network
      ? { component: component[id], groups: block.unlistedTarget.groups } : undefined;
    frontier.push({ id, carried: { network, dn: run.dn, notation: run.notation ?? null, material: run.material, insulated: run.insulated,
      label: block.text, sizeKey, mappedBand } });
  }
  while (frontier.length > 0) {
    // Of each network carried to a run at once, the first; the run's DN: of its own network first.
    const offers = new Map<number, Map<NetworkCode | null, Carried>>();
    for (const { id: current, carried } of frontier) {
      for (const next of neighbours[current]) {
        const run = result[next];
        // A labelled run keeps its own DN (its seed already passed it for its own network) but lets the others go on.
        if (passed.has(pass(next, carried.network))) continue;
        if (!networksJoin(result[current].network, run.network) || !networksJoin(carried.network, run.network)) continue;
        const nextRun = runs[next];
        if (!passesProfile(runs[current].profileWidth, nextRun.profileWidth)) continue;
        // A tee may also touch both faces. An indirect path does not carry an
        // explicitly sized bore into a different section of that same axis.
        if (!permitsSize(nextRun, carried.sizeKey)) continue;
        const known = offers.get(next) ?? new Map<NetworkCode | null, Carried>();
        if (!known.has(carried.network)) known.set(carried.network, carried);
        offers.set(next, known);
      }
    }
    const firstBores: { hints: BoreHints; size: string; width: number }[] = [];
    for (const [next, offersByNetwork] of offers) {
      const { labelledWidths, profileWidth } = runs[next];
      if (!labelledWidths || typeof profileWidth !== "number") continue;
      for (const carried of offersByNetwork.values()) {
        firstBores.push({ hints: labelledWidths, size: carried.sizeKey, width: profileWidth });
      }
    }
    recordFirstBores(firstBores);
    frontier = [];
    for (const [next, carriedBy] of offers) {
      const run = result[next];
      for (const [network, carried] of carriedBy) {
        if (!permitsSize(runs[next], carried.sizeKey)) {
          carriedBy.delete(network);
          continue;
        }
        passed.add(pass(next, network));
        frontier.push({ id: next, carried });
      }
      if (run.attached !== null || run.reviewDiameterCrossing || !carriedBy.size) continue;
      const carried = carriedBy.get(run.network) ?? (carriedBy.values().next().value as Carried);
      run.dn = carried.dn;
      run.notation = carried.notation;
      run.material = carried.material;
      run.insulated = carried.insulated;
      run.label = carried.label;
      run.attached = "propagated";
      if (carried.mappedBand) mappedBands.set(next, carried.mappedBand);
    }
  }
  completeLegendMaterials(input.legend, model.extraction.groups, runs, result);
  // A mapped tint can be measured before its shared outlines have a network. Now that the component is resolved,
  // keep its centreline where the tint took that same callout, and measure only the tint's uncovered lengths.
  const trimmed = new Map<number, NetworkRun[]>();
  for (const [id, mappedBand] of mappedBands) {
    const run = result[id];
    const tint = runs[id];
    if (tint.network === null || tint.styles.length !== 1 || tint.width > RUN_GAP_PT) continue;
    const tintGroup = model.groupOf[tint.styles[0]];
    const { source } = classes[tintGroup];
    if ((source !== "document" && source !== "user") || !mappedBand.groups.includes(tintGroup)) continue;
    const outlines = neighbours[id].filter((other) => {
      const outline = result[other];
      return component[other] === mappedBand.component && outline.network === run.network && outline.width_pt > 0
        && outline.dn === run.dn && outline.notation === run.notation && outline.material === run.material && outline.insulated === run.insulated;
    }).map((other) => runs[other]);
    const isMappedOutline = (style: number) => {
      const group = model.groupOf[style];
      return classes[group].sharedLabelStyle === true && mappedBand.groups.includes(group);
    };
    const parts = trimEnclosedTint(tint, outlines, model.extraction.groups, tolerance, isMappedOutline);
    if (parts.length !== 1 || parts[0] !== tint) {
      trimmed.set(id, parts.map(part => ({ ...run, segment: runSegment(part), length_pt: part.b - part.a })));
    }
  }
  const edits = measureBranchesAtFaces(runs, result, neighbours, terminals, raw, model.extraction.groups, JOIN_PT, trimmed);
  const measuredRuns = edits.size ? result.flatMap((row, id) => edits.get(id) ?? [row]) : result;
  const totals = new Map<string, MeasuredNetwork>();
  for (const run of measuredRuns) {
    if (run.network === null) continue;
    const key = JSON.stringify([run.network, run.material, run.dn, run.notation ?? null, run.reviewExtent ?? false]);
    const total = totals.get(key) ?? { ...(run.reviewExtent && { reviewExtent: true as const }), network: run.network, material: run.material, dn: run.dn, notation: run.notation ?? null, runs: 0,
      length_pt: 0, length_m: null, insulated_pt: 0, insulated_m: null };
    total.runs += 1;
    if (run.materialLegend && !total.materialLegend) total.materialLegend = run.materialLegend;
    total.length_pt += run.length_pt;
    if (run.insulated) total.insulated_pt += run.length_pt;
    totals.set(key, total);
  }
  const measured = [...totals.values()].map((total) => ({
    ...total, length_pt: Math.round(total.length_pt * 100) / 100, insulated_pt: Math.round(total.insulated_pt * 100) / 100,
    length_m: input.denominator === null ? null : Math.round(pointsToMetres(total.length_pt, input.denominator) * 1000) / 1000,
    insulated_m: input.denominator === null ? null : Math.round(pointsToMetres(total.insulated_pt, input.denominator) * 1000) / 1000,
  })).sort((left, right) => right.length_pt - left.length_pt);
  return {
    ...(scopeReview.size && { scopeReviewNetworks: [...scopeReview].sort() }),
    rule_version: MEASURE_RULE_VERSION, runs: measuredRuns, totals: measured,
    excluded: { legend_boxes: [...input.legend.boxes], diagram_frames: frames, segments: excluded },
    labels: { blocks: input.labels.length, attached: attachedLabels, unattached: input.labels.length - attachedLabels,
      superposed: input.labels.filter((block) => block.superposed).length, incomplete },
  };
}
