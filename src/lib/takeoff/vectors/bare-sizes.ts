import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isAirDuct } from "@/lib/takeoff/vectors/air-ducts";
import { marksNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isPen } from "@/lib/takeoff/vectors/colors";
import { distanceToSegment, orientation, orientationGap, segmentLength, SegmentIndex, textFrame, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import { holeSizes, isByBranch, isContradicted } from "@/lib/takeoff/vectors/hole-sizes";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { traceLeaderTips, type LeaderIndex } from "@/lib/takeoff/vectors/label-leaders";
import { beside, inkOf, labelWidth, PARALLEL, pensOfRun, provenPens, strokesBeside } from "@/lib/takeoff/vectors/label-pens";
import { isPipeSizeAlone } from "@/lib/takeoff/vectors/label-writings";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { pathsOfSegments, readStrokes, type PageModel, type PageStrokes } from "@/lib/takeoff/vectors/page-model";
import { specificationsConflict } from "@/lib/takeoff/vectors/pipe-callouts";
import { ON_LINE_PT } from "@/lib/takeoff/vectors/pipe-edges";
import { runSegment } from "@/lib/takeoff/vectors/pipe-strokes";
import type { Attachment } from "@/lib/takeoff/vectors/run-labels";
import { bundle, type RawSegment, type Run } from "@/lib/takeoff/vectors/run-bundling";
import { isDuctSizeAlone, type PipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// A size printed without its network (« Ø200 », « DN 25 », « Ø200 PVC SN8 3 % ») along a pipe whose network is read is that
// pipe's. The network of a label is what keeps it off the neighbour's pipe, a duct, a dimension or a wall; without it, a
// size is only taken where the drawing itself says whose it is:
// - its text prints a pipe's size and nothing else (label-writings.ts isPipeSizeAlone);
// - its colour: a CAD drawing writes a size in the pen of its pipe. Where the page's labels do (label-pens.ts provenPens), a
//   size goes to a pipe of its own colour, at the end of a leader of that colour or along it, or to none: the green « Ø 200 »
//   beside a red pipe is the green duct's;
// - written in another ink, it goes to the pipe its leader ends on, or to the nearest one along it, clearly nearer than any
//   other pipe or coloured line, with no wall nor dimension line between them;
// - that pipe is one to measure: the size printed on one its layer or the legend sets aside is not its neighbour's;
// - it is a size such a pipe is made in, and no other than its drawn width where the page draws its pipes at their width.
// - it is not the size of a hole the pipe goes through, nor one the complete labels of the pipe rule out, nor that of a branch
//   printed at its foot (hole-sizes.ts).
// Lines closer than the size printed beside them are one pipe's, its edges or its axis: each takes it. Where any of these
// does not hold, the pipe keeps no diameter: a missing one is asked, a wrong one is ordered.

/** Reach and margins in label heights, from the label's centre. Measured on the public tuning plans: 0.1 to 1.9. */
const REACH = 2.5, REACH_PLAIN = 2, BESIDE = 1.5, IN_GAP = 0.5, MARGIN = 0.5, BETWEEN = 0.3;
/** A leader of a size without a network ends on its pipe, not near it. */
const TIP_PT = 2;
/** Its line stops where its arrowhead, a mere fill, starts: as long as the text is high, at most, straight ahead. */
const ARROW = 1;
/** The longest leader drawn in the ink of its pipe, in label heights. */
const LEADER_MAX = 15;
const PT_PER_MM = 72 / 25.4;
/** A pipe drawn at its true width: how far its band may be from its nominal size, over the width of a mere line. */
const DRAWN = [0.75, 1.35] as const, DRAWN_MIN_PT = 2;
/** How far from each other the two edges of a pipe are, at most, over its nominal size: its outside diameter and the lines' width. */
const TUBE = 1.25;
/** How far from the middle of its two edges an axis may be, in label heights. */
const EDGE_SLACK = 0.1;

/** The sizes, in millimetres, each kind of network is laid in inside and around a building: [least, most]. */
const RANGES: ReadonlyArray<[networks: ReadonlySet<string>, least: number, most: number]> = [
  [new Set(["EU", "EUG", "EUH", "EUR", "VP"]), 32, 630], [new Set(["EV", "EUV"]), 63, 630], [new Set(["EP"]), 40, 1500],
  [new Set(["COND"]), 16, 125], [new Set(["EF", "EFA", "ECS", "RECS"]), 8, 200], [new Set(["GAZ", "CS", "RIA", "SPK"]), 10, 250],
];
const PIPED = [8, 500] as const;
/** Over it, « Ø » in a building's fluid drawing is a duct: a heating or water pipe of that size is printed « DN ». */
const DUCT_FROM = 80;
const DRAINED = new Set(["EU", "EUG", "EUH", "EUR", "VP", "EV", "EUV", "EP"]);

/** Whether a network's pipe is made in that size, and in that material when the label prints one. */
function plausible(network: NetworkCode, { dn, notation, material }: Pick<PipeLabel, "dn" | "notation" | "material">) {
  const [, least, most] = RANGES.find(([networks]) => networks.has(network)) ?? [null, ...PIPED];
  if (dn === null || dn < least || dn > most) return false;
  return DRAINED.has(network) || network === "COND" || notation === "DN" || material !== null || dn < DUCT_FROM;
}

/** The pipes nobody has to lay (classify.ts marksNetwork), by their strokes: they keep their sizes from the ones beside them. A mark that names no network may be a wall. */
function pipesAside(model: PageModel, classes: readonly GroupClass[], at: (id: number) => Segment): Run[] {
  const strokes: RawSegment[] = [];
  if (classes.some(marksNetwork)) model.segmentGroup.forEach((group, id) => {
    if (marksNetwork(classes[group]) && !model.segmentNearWhite[id] && segmentLength(at(id)) > 1e-6) strokes.push({ segment: at(id), network: null, candidates: [], style: model.segmentStyle[id] });
  });
  return bundle(strokes);
}

export type BareSizes = { attached: Array<{ id: number; entry: Attachment }>; blocks: ReadonlySet<LabelBlock> };

/**
 * The sizes printed without a network, each on the run of the pipe it is written along (see the header). `sized`: the labels
 * already attached to each run, which speak first; a size that repeats one of them is that label printed again.
 */
export function attachBareSizes({ model, classes, allStrokes, runs: measured, labels, leaders, sized, denominator }: {
  model: PageModel; classes: readonly GroupClass[]; allStrokes: PageStrokes; runs: readonly Run[]; labels: readonly LabelBlock[]; leaders: LeaderIndex;
  sized: ReadonlyArray<readonly Attachment[]>; denominator: number | null;
}): BareSizes {
  const taken = new Set(sized.flat().map(({ block }) => block));
  const bare = labels.filter((block) => block.label.network === null && !block.unlistedTarget && !block.superposed && !taken.has(block) && isPipeSizeAlone(block.text));
  const found: BareSizes = { attached: [], blocks: new Set() };
  if (!bare.length || !measured.some((run) => run.network !== null)) return found;
  const at = readStrokes(model), runs = [...measured, ...pipesAside(model, classes, at)], isAside = (id: number) => id >= measured.length;
  // A new pipe may follow the route of the one it replaces: their size is the new one's.
  const behind = (id: number) => (isAside(id) ? ON_LINE_PT : 0);
  const { groups, width } = model.extraction, colorOf = (style: number) => groups[style].color;
  const segments = runs.map(runSegment), axes = new SegmentIndex(segments, width);
  const page = allStrokes();
  const pens = new Set(runs.flatMap((run) => run.styles));
  const strokes = strokesBeside(model, page), inks = provenPens(model, labels.filter((block) => block.label.network !== null || bare.includes(block)), strokes);

  const known = new Map<number, Set<string>>();
  const drawnIn = (id: number, ink: string) => {
    const colors = known.get(id) ?? pensOfRun(runs[id], colorOf);
    known.set(id, colors);
    return colors.has(ink);
  };

  /** The run a leader's tip ends on. */
  const landing = (tip: Point, accepts: (id: number) => boolean) => axes.near(tip, TIP_PT + BAND_MAX_PT / 2)
    .map((id) => ({ id, distance: distanceToSegment(tip, segments[id]) - runs[id].width / 2 + behind(id) }))
    .filter(({ id, distance }) => distance <= TIP_PT && accepts(id)).sort((left, right) => left.distance - right.distance)[0]?.id ?? null;
  /** The run the arrowhead of a leader ends on, when its line stops short of it: the first one straight ahead, across it. */
  const pastArrow = (tip: Point, leg: Segment, reach: number, accepts: (id: number) => boolean) => {
    const back = Math.hypot(leg.x0 - tip.x, leg.y0 - tip.y) > Math.hypot(leg.x1 - tip.x, leg.y1 - tip.y) ? { x: leg.x0, y: leg.y0 } : { x: leg.x1, y: leg.y1 };
    const length = Math.hypot(tip.x - back.x, tip.y - back.y), across = (id: number) => orientationGap(orientation(segments[id]), orientation(leg)) > PARALLEL;
    for (let step = 1; length > 0 && step <= reach; step += 1) {
      const id = landing({ x: tip.x + ((tip.x - back.x) * step) / length, y: tip.y + ((tip.y - back.y) * step) / length }, (run) => across(run) && accepts(run));
      if (id !== null) return id;
    }
    return null;
  };
  // A leader in the ink of its label and of its pipe is, for the reading, one more stroke of that pipe: it starts at an end
  // of the text, at its height, and its other end is on the pipe.
  const { paths } = model.extraction;
  let pathOf: Int32Array | undefined;
  const ownLeader = (block: LabelBlock, ink: string): { id: number | null; tip: Point } | null => {
    pathOf ??= pathsOfSegments(model);
    const text = block.glyphs[0], frame = textFrame(text.angle), h = text.height;
    for (const id of page.near(block.centre, labelWidth(block) / 2 + 1.5 * h)) {
      if (colorOf(model.segmentStyle[id]) !== ink) continue;
      const path = pathOf[id], first = model.pathSegment[path], last = first + paths[path].count - 2;
      if (paths[path].closed || (id !== first && id !== last)) continue;
      const strokes = Array.from({ length: last - first + 1 }, (_, step) => at(first + step));
      if (strokes.reduce((sum, { x0, y0, x1, y1 }) => sum + Math.hypot(x1 - x0, y1 - y0), 0) > LEADER_MAX * h) continue;
      const ends = [{ x: strokes[0].x0, y: strokes[0].y0 }, { x: strokes[strokes.length - 1].x1, y: strokes[strokes.length - 1].y1 }];
      const start = ends.findIndex((end) => {
        const along = frame.along(end.x - text.x, end.y - text.y), up = frame.up(end.x - text.x, end.y - text.y);
        return up >= 0.2 * h && up <= 0.8 * h && ((along >= -1.2 * h && along <= 0.2 * h) || (along >= text.width - 0.2 * h && along <= text.width + 1.2 * h));
      });
      if (start < 0) continue;
      const tip = ends[1 - start];
      const isLeader = (run: number) => [{ x: segments[run].x0, y: segments[run].y0 }, { x: segments[run].x1, y: segments[run].y1 }]
        .every((end) => strokes.some((stroke) => distanceToSegment(end, stroke) <= TIP_PT));
      return { id: landing(tip, (run) => !isLeader(run) && drawnIn(run, ink)), tip };
    }
    return null;
  };

  /** Two lines closer than the size printed beside them are one pipe: its two edges, its axis. */
  const inTube = (block: LabelBlock, across: number, other: number) => denominator !== null && other * across > 0
    && Math.abs(other - across) * block.height <= ((block.label.dn as number) * PT_PER_MM * TUBE) / denominator;
  const pipeOf = (block: LabelBlock): { id: number; at: Point } | null => {
    const ink = inkOf(block), own = isPen(ink) && inks.has(ink) ? ink : null;
    const inInk = (id: number) => own === null || drawnIn(id, own);
    const inline = axes.near(block.centre, REACH * block.height).flatMap((id) => {
      const place = beside(block, segments[id], own === null ? REACH_PLAIN : REACH);
      return place && inInk(id) ? [{ id, ...place, distance: place.distance + behind(id) / block.height }] : [];
    }).sort((left, right) => left.distance - right.distance || Math.abs(left.place) - Math.abs(right.place));
    const [nearest] = inline;
    if (own !== null) {
      // Written in a gap of its pipe, a label has that pipe's strokes at both its ends: they are no leaders.
      if (nearest && nearest.distance <= IN_GAP && (nearest.place === 0 || inline.some(({ distance, place }) => distance <= IN_GAP && place === -nearest.place))) return { id: nearest.id, at: block.centre };
      const led = ownLeader(block, own);
      if (led !== null && led.id !== null) return { id: led.id, at: led.tip };
      if (nearest && nearest.distance <= (led ? BESIDE : REACH_PLAIN)) return { id: nearest.id, at: block.centre };
      if (led) return null;
    }
    const tips = new Map<number, Point>();
    for (const { tip, segments: legs } of traceLeaderTips(block, leaders, "size")) {
      const id = landing(tip, inInk) ?? pastArrow(tip, legs[legs.length - 1], ARROW * block.height, inInk);
      if (id !== null) tips.set(id, tip);
    }
    if (tips.size) {
      // A wall ending by a label may touch another pipe: a leader and a pipe under the label that disagree name neither.
      if (nearest && tips.has(nearest.id)) return { id: nearest.id, at: block.centre };
      const [[id, tip]] = tips;
      return tips.size === 1 && inline.every((line) => isAside(line.id)) ? { id, at: tip } : null;
    }
    if (!nearest) return null;
    if (own !== null) return { id: nearest.id, at: block.centre };
    const wide = labelWidth(block), axis = runs[nearest.id];
    for (const { id, distance, across } of inline.slice(1)) {
      if (inTube(block, nearest.across, across) && networksJoin(runs[id].network, axis.network)) continue;
      const sameAxis = Math.abs(runs[id].u.x * axis.u.x + runs[id].u.y * axis.u.y) > 0.99 && Math.abs(distance - nearest.distance) * block.height <= TIP_PT
        && (isAside(id) || networksJoin(runs[id].network, axis.network));
      if (!sameAxis && distance < nearest.distance + MARGIN) return null;
    }
    const around = strokes(block);
    for (const { style, distance, across, length } of around) {
      if (axis.styles.includes(style)) continue;
      // The two edges of the pipe, drawn on both sides of its axis in another pen.
      if (inTube(block, nearest.across, across) && around.some((other) => Math.abs(other.across + across - 2 * nearest.across) <= EDGE_SLACK)) continue;
      // An underline or a slope's arrow is as long as its text; a coloured line longer than it is another pipe, or a duct.
      if (isPen(colorOf(style)) && !pens.has(style) && length > 1.5 * wide && distance < nearest.distance + MARGIN) return null;
      // A wall between them.
      if (!isPen(colorOf(style)) && length > 3 * wide && distance < nearest.distance - BETWEEN - axis.width / 2 / block.height) return null;
    }
    return { id: nearest.id, at: block.centre };
  };

  const laid = bare.flatMap((block) => {
    const pipe = pipeOf(block);
    if (!pipe || isAside(pipe.id)) return [];
    const run = runs[pipe.id], { label } = block;
    if (isAirDuct(run.network, run.candidates) || isAirNetwork(run.network)) return [];
    if (run.network === null ? isDuctSizeAlone(block) || run.candidates.length === 0 : !plausible(run.network, label)) return [];
    // The size is the pipe's: each line drawn of it, edge or axis, takes it.
    const across = beside(block, segments[pipe.id], REACH)?.across;
    const lines = across === undefined ? [] : axes.near(block.centre, (REACH + 1) * block.height).filter((id) => {
      const place = id !== pipe.id && !isAside(id) && networksJoin(runs[id].network, run.network) ? beside(block, segments[id], REACH + 1) : null;
      return place && inTube(block, across, place.across);
    });
    return [pipe.id, ...lines].map((id) => ({ block, id, at: pipe.at }));
  });
  // Drawn at its true width, a pipe is not another size's. The labels tell whether the page draws them so: a line's thickness,
  // or two lines side by side, is no size.
  const nominal = (pt: number, dn: number) => (pt / PT_PER_MM) * (denominator as number) / dn;
  const drawnOver = (id: number, dn: number) => (denominator === null || runs[id].width <= DRAWN_MIN_PT ? null : nominal(runs[id].width, dn));
  const isDrawn = (ratio: number) => ratio >= DRAWN[0] && ratio <= DRAWN[1];
  const ratios = [...laid.map(({ id, block }) => drawnOver(id, block.label.dn as number)),
    ...sized.flatMap((entries, id) => entries.flatMap(({ block }) => (block.label.dn === null || block.heldTint ? [] : [drawnOver(id, block.label.dn)])))]
    .filter((ratio) => ratio !== null);
  // The arrow of a slope drawn along a pipe widens its band: two of its strokes by the label, as far apart as the size, are its edges.
  const hasEdges = (block: LabelBlock, id: number) => {
    const edges = strokes(block).filter(({ style }) => runs[id].styles.includes(style));
    return edges.some((one) => edges.some((other) => isDrawn(nominal((other.across - one.across) * block.height, block.label.dn as number))));
  };
  const trueWidth = ratios.length >= 3 && ratios.filter(isDrawn).length >= 0.7 * ratios.length;

  const ofHole = holeSizes(model, page, denominator);
  const blocks = new Set<LabelBlock>(), byRun = new Map<number, Attachment[]>();
  for (const { block, ...pipe } of laid) {
    const run = runs[pipe.id], { label } = block, drawn = drawnOver(pipe.id, label.dn as number);
    if (trueWidth && drawn !== null && !isDrawn(drawn) && !hasEdges(block, pipe.id)) continue;
    const t = pipe.at.x * run.u.x + pipe.at.y * run.u.y;
    const printed = sized[pipe.id].filter((entry) => !entry.block.heldTint && entry.block.label.dn !== null);
    // A complete label printed at the same place says what the pipe is.
    if (printed.some((entry) => entry.block.label.dn !== label.dn && Math.abs(entry.t - t) <= (labelWidth(block) + labelWidth(entry.block)) / 2 + 2 * block.height)) continue;
    if (ofHole(block, pipe.at, run, segments[pipe.id])) continue;
    if (isContradicted(pipe.id, t, label.dn, printed, runs, axes)) continue;
    // At the foot of a branch, a size smaller than its main's is the branch's as likely: neither takes it. The main of a drain
    // never shrinks where one joins it; that of a pressure pipe does, and only a complete label says that this one did not.
    const main = [...printed.map((entry) => entry.block), ...(DRAINED.has(run.network ?? "") ? laid.flatMap((other) => (other.id === pipe.id ? [other.block] : [])) : [])];
    if (main.some((other) => (other.label.dn ?? 0) > (label.dn as number)) && isByBranch(pipe.id, block, BESIDE, runs, axes)) continue;
    blocks.add(block);
    const entries = byRun.get(pipe.id);
    if (entries) entries.push({ block, t, ambiguousLeader: false });
    else byRun.set(pipe.id, [{ block, t, ambiguousLeader: false }]);
  }
  for (const [id, entries] of byRun) {
    // One size printed several ways on one pipe (« Ø200 », « Ø200 PVC SN8 ») is one size: the fullest label speaks for all, the
    // nearest first. Not for one that prints something else, copper for steel: there the pipe changes (splitAtLabelChanges).
    const fullest = (own: Attachment) => {
      const same = [...sized[id].filter(({ block }) => !block.heldTint), ...entries].filter(({ block }) => block.label.dn === own.block.label.dn && !specificationsConflict(block.label, own.block.label))
        .sort((one, other) => Math.abs(one.t - own.t) - Math.abs(other.t - own.t));
      return same.find(({ block }) => block.label.network !== null) ?? same.find(({ block }) => block.label.material !== null) ?? own;
    };
    for (const entry of entries) found.attached.push({ id, entry: { ...entry, block: fullest(entry).block } });
  }
  return { attached: found.attached, blocks };
}
