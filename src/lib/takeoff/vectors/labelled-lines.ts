import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isDarkColor, isPen } from "@/lib/takeoff/vectors/colors";
import { distanceToSegment, orientation, orientationGap, segmentLength, type Point, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { darkLeaderIndex, traceLeaderTips, type LeaderIndex } from "@/lib/takeoff/vectors/label-leaders";
import { beside, inkOf, labelWidth } from "@/lib/takeoff/vectors/label-pens";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { ANGLE_SPAN, LEADER_REACH_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { pageStrokes, readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { besideName } from "@/lib/takeoff/vectors/pipe-names";
import { saysNotToLay } from "@/lib/takeoff/vectors/vocabulary";

// A pen the page does not decide stays « à revoir » as a whole: a black that draws the walls and one pipe, a colour a single
// label names. But a line of such a pen on which a complete label is written (« EU PVC Ø200 », network and size) is that
// pipe, and so is what goes on from it. Only that line is taken: the rest of the pen stays a question, and an answer on the
// pen replaces all of this.
//
// A label only speaks of the line it is written on when it is written in that line's own ink. Without it, the nearest line
// is as often the wall behind the label. Black and greys write and draw everything: there the label also has to fill a gap of
// its line, or the line has to be drawn much heavier than the building. A leader proves nothing here: in an undecided pen,
// what it ends on is nearly always a riser, a wall or its own arrow.
//
// A label may also say that its pipe is there already, or goes away (« EU Ø200 existant », « à déposer »): its line is no pipe
// to lay, whatever else is written on it. It stays a question with its pen. So does every grey line of a sheet whose note says
// that the existing networks are drawn in grey, and every black one where it says black.

/** How far from its line a label is written, what other line is as near, and what line crosses the text or goes on under it, in label heights. */
const REACH = 2.5, RIVAL = 0.4, STRUCK = 0.5, UNDER = 1;
/** How far from the direction of its line a label is written: a line that crosses it at a slant is another one. */
const WRITTEN_ANGLE = (5 * Math.PI) / 180;
/** The least length of a line, over the width of its label: a shorter one is the side of a column or of a frame. */
const LONGER = 1.5;
/** How much heavier than the page's usual black a black line is, to be no wall. */
const HEAVIER = 2;
/** Longest blank inside a line, in points: a short one, or one no longer than the dash before it. */
const BLANK_PT = 6, DASH_BLANK_PT = 20;
/** Room left around a name in the gap of its line, in heights on each side (pipe-names.ts). */
const NAME_ROOM = 2.5;
/** Joins a line goes round at most: a pipe followed further has other labels. */
const MOST_TURNS = 200;

/** `toLay`: false where its label says it is there already, or goes away. `rivals`: the styles of the other lines that run as near its label. */
type Line = { block: LabelBlock; toLay: boolean; network: NetworkCode; style: number; strokes: Set<number>; length: number; rivals: ReadonlySet<number> };

/** A note of the sheet on the ink of the existing networks (« Les réseaux existants sont représentés en gris »). */
const EXISTING_INK = /\bexistants?\b.*\b(?:gris|noir)|\b(?:gris|noir).*\bexistants?\b/i;

const foldedAngle = (angle: number) => ((angle % Math.PI) + Math.PI) % Math.PI;

/** The width half of the grey and black ink of the page is drawn under. */
function usualGreyWidth({ groups }: PageModel) {
  const greys = groups.filter(({ hidden, nearWhite, colors }) => !hidden && !nearWhite && !colors.some(isPen)).sort((left, right) => left.width - right.width);
  let half = greys.reduce((sum, { length_pt }) => sum + length_pt, 0) / 2;
  return greys.find(({ length_pt }) => (half -= length_pt) <= 0)?.width ?? 0;
}

/**
 * Follows a line of one style from its first strokes, both ways: straight on over the blanks of its dashes and the names in
 * its gaps, round a corner where a single stroke leaves it, up to a tee, a crossing at its end, or its end. Null for a line
 * that comes back to its start: the outline of a room is drawn so, and a loop of pipe no more often.
 */
function follow(model: PageModel, page: SegmentGrid, first: readonly number[], names: readonly LabelBlock[]): Pick<Line, "strokes" | "length"> | null {
  const at = readStrokes(model), style = model.segmentStyle[first[0]], strokes = new Set(first);
  let length = 0, closed = false;
  const seed = at(first.reduce((longest, id) => (segmentLength(at(id)) > segmentLength(at(longest)) ? id : longest)));
  // A dash printed as a fill has two edges: the line runs midway between them.
  const size = segmentLength(seed), c = (seed.x1 - seed.x0) / size, s = (seed.y1 - seed.y0) / size;
  const offsets = first.map((id) => { const { x0, y0, x1, y1 } = at(id); return ((y0 + y1) / 2 - seed.y0) * c - ((x0 + x1) / 2 - seed.x0) * s; });
  const low = Math.min(...offsets), high = Math.max(...offsets), half = (high - low) / 2, room = half + RUN_GAP_PT, middle = (low + high) / 2;
  const near = (point: Point, radius: number) => page.near(point, radius).filter((id) => model.segmentStyle[id] === style && !model.segmentNearWhite[id]);
  /** Goes on from `origin` along the unit vector (c, s), over what is drawn on that axis; returns where it ends. */
  const straight = (origin: Point, c: number, s: number) => {
    const along = ({ x, y }: Point) => (x - origin.x) * c + (y - origin.y) * s, across = ({ x, y }: Point) => Math.abs((y - origin.y) * c - (x - origin.x) * s);
    const point = (t: number): Point => ({ x: origin.x + t * c, y: origin.y + t * s });
    let end = 0, dash = 0;
    for (;;) {
      const blank = Math.max(BLANK_PT, Math.min(DASH_BLANK_PT, dash)), here = point(end);
      const name = names.find((block) => across(block.centre) < 0.6 * block.height && along(block.centre) > end
        && along(block.centre) - labelWidth(block) / 2 - end < NAME_ROOM * block.height && orientationGap(foldedAngle(block.angle), foldedAngle(Math.atan2(s, c))) < ANGLE_SPAN);
      const reach = name ? along(name.centre) + labelWidth(name) / 2 + NAME_ROOM * name.height - end : blank;
      let farthest = end;
      for (const id of near(here, reach + room)) {
        const { x0, y0, x1, y1 } = at(id), ends = [{ x: x0, y: y0 }, { x: x1, y: y1 }], [from, to] = ends.map(along).sort((left, right) => left - right);
        if (to < end - reach || from > end + reach || ends.some((one) => across(one) > room)) continue;
        strokes.add(id);
        if (to > farthest) [farthest, dash] = [to, to - from];
      }
      if (farthest <= end + 0.01) return point(end);
      end = farthest;
    }
  };
  const walk = (origin: Point, c: number, s: number) => {
    for (let turns = 0; turns < MOST_TURNS; turns += 1) {
      const end = straight(origin, c, s);
      length += Math.hypot(end.x - origin.x, end.y - origin.y);
      const leaving = near(end, room).flatMap((id) => {
        const { x0, y0, x1, y1 } = at(id), size = Math.hypot(x1 - x0, y1 - y0);
        if (size <= 2 * room) return [];
        const starts = Math.hypot(x0 - end.x, y0 - end.y) <= room, stops = Math.hypot(x1 - end.x, y1 - end.y) <= room;
        if (strokes.has(id)) {
          // The line's own first stroke, met again from its other end: what leaves the axis, unlike the diagonal of a filled dash.
          closed ||= (starts || stops) && Math.abs((y1 - y0) * c - (x1 - x0) * s) > 2 * room;
          return [];
        }
        // A stroke that passes there without ending is a crossing, or the main of a tee.
        return [starts === stops ? null : { id, c: (starts ? 1 : -1) * (x1 - x0) / size, s: (starts ? 1 : -1) * (y1 - y0) / size, x: starts ? x0 : x1, y: starts ? y0 : y1 }];
      });
      const [next] = leaving;
      if (!next || leaving.some((other) => !other || other.c * next.c + other.s * next.s < Math.cos(ANGLE_SPAN))) return;
      strokes.add(next.id);
      [origin, c, s] = [{ x: next.x, y: next.y }, next.c, next.s];
    }
  };
  const start = { x: (seed.x0 + seed.x1) / 2 - middle * s, y: (seed.y0 + seed.y1) / 2 + middle * c };
  walk(start, c, s);
  if (!closed) walk(start, -c, -s);
  return closed ? null : { strokes, length };
}

/** The strokes of undecided pens that a complete label names, each with its network, and the labels that name them. */
export type LabelledLines = { strokes: ReadonlyMap<number, NetworkCode>; labels: ReadonlySet<LabelBlock> };

/** `labels`: those of the drawing, without its legend's. */
export function labelledLines(model: PageModel, classes: readonly GroupClass[], labels: readonly LabelBlock[], allStrokes = pageStrokes(model)): LabelledLines {
  const open = classes.map((entry, group) => entry.class === null && entry.candidates.length === 0 && entry.legendReview !== "non_project"
    && !model.groups[group].hidden && !model.groups[group].nearWhite);
  const { groups: styles } = model.extraction, inks = new Set(styles.flatMap(({ color }, style) => (open[model.groupOf[style]] ? [color] : [])));
  const speaking = labels.filter((block) => block.label.network !== null && !isAirNetwork(block.label.network) && !block.superposed && !block.label.unlistedFluid && inks.has(inkOf(block) ?? ""));
  const notes = model.extraction.texts.filter(({ str }) => EXISTING_INK.test(str)), noted = (tone: RegExp) => notes.some(({ str }) => tone.test(str));
  const greyStays = noted(/\bgris/i), blackStays = noted(/\bnoire?s?\b/i);
  const staying = new Set(speaking.filter((block) => {
    const ink = inkOf(block) ?? "";
    return saysNotToLay(block.text) || (!isPen(ink) && (isDarkColor(ink) ? blackStays : greyStays));
  }));
  // A label that keeps a pipe out needs no size.
  const complete = speaking.filter((block) => block.label.dn !== null || staying.has(block));
  if (staying.size === complete.length) return { strokes: new Map(), labels: new Set() };
  const page = allStrokes(), at = readStrokes(model), heavy = HEAVIER * usualGreyWidth(model);
  const lines: Line[] = [];
  let leaders: LeaderIndex | undefined;
  /** Whether a leader of the label ends on a stroke. */
  const leadsTo = (block: LabelBlock, accepts: (id: number) => boolean) => {
    leaders ??= darkLeaderIndex(model, classes, Math.max(model.extraction.width, 1));
    return traceLeaderTips(block, leaders, "size").some(({ tip }) => page.near(tip, LEADER_REACH_PT).some((id) => accepts(id) && distanceToSegment(tip, at(id)) <= LEADER_REACH_PT));
  };
  for (const block of complete) {
    const network = block.label.network!, toLay = !staying.has(block), ink = inkOf(block), names = complete.filter((other) => other.label.network === network && inkOf(other) === ink);
    const own = (id: number) => styles[model.segmentStyle[id]].color === ink && open[model.segmentGroup[id]] && !model.segmentNearWhite[id];
    const along = page.near(block.centre, REACH * block.height).flatMap((id) => {
      const segment = at(id), place = model.segmentNearWhite[id] ? null : beside(block, segment, REACH);
      return place?.place === 0 ? [{ id, distance: place.distance, written: orientationGap(orientation(segment), foldedAngle(block.angle)) <= WRITTEN_ANGLE }] : [];
    }).sort((one, other) => one.distance - other.distance);
    // In a gap of its line: strokes of one pen end on each side of the text, and none goes on under it.
    const { left, right } = besideName(block, page), ends = [left.filter(own), right.filter(own)];
    const style = ends[0].map((id) => model.segmentStyle[id]).find((one) => ends[1].some((id) => model.segmentStyle[id] === one)
      && !along.some(({ id, distance }) => distance < UNDER && model.segmentStyle[id] === one));
    if (style !== undefined) {
      const line = follow(model, page, ends.flat().filter((id) => model.segmentStyle[id] === style), names);
      if (line) lines.push({ block, toLay, network, style, rivals: new Set(), ...line });
      continue;
    }
    const nearest = along.find(({ id, written }) => written && own(id) && (isPen(ink) || styles[model.segmentStyle[id]].width >= heavy));
    // The label of a pipe the page has decided, beside it or led to it, says nothing of the line next to them.
    const decided = (id: number) => { const entry = classes[model.segmentGroup[id]]; return isMeasuredNetwork(entry) && networksJoin(entry.class, network); };
    if (!nearest || along.some(({ id }) => decided(id)) || leadsTo(block, decided)) continue;
    const line = follow(model, page, [nearest.id], names);
    if (!line || line.length < LONGER * labelWidth(block)) continue;
    // The dashes of its own ink are a line too, however short.
    const others = along.filter(({ id }) => !line.strokes.has(id) && (segmentLength(at(id)) > block.height || styles[model.segmentStyle[id]].color === ink));
    if (others.some(({ distance }) => distance >= STRUCK && distance < nearest.distance - RIVAL)) continue;
    lines.push({ block, toLay, network, style: model.segmentStyle[nearest.id], ...line,
      rivals: new Set(others.filter(({ distance }) => distance < nearest.distance + RIVAL).map(({ id }) => model.segmentStyle[id])) });
  }
  // What runs beside a label may be what it names. A pen is the one of several labels when no other pen runs beside half of
  // them: the page repeats the pen of its pipe, and only by chance a kerb or the edge of a plot.
  const proven = lines.filter(({ style, rivals }) => {
    const same = lines.filter((other) => other.style === style);
    return rivals.size === 0 || [...new Set(same.flatMap((other) => [...other.rivals]))].every((rival) => 2 * same.filter((other) => other.rivals.has(rival)).length < same.length);
  });
  // A line two labels name differently is left to a person, whole; so is one that a single label keeps out.
  const against = (line: Line, other: Line) => !other.toLay || (other.network !== line.network && proven.includes(other));
  const sure = proven.filter((line) => line.toLay && !lines.some((other) => against(line, other) && [...line.strokes].some((id) => other.strokes.has(id))));
  return { strokes: new Map(sure.flatMap(({ strokes, network }) => [...strokes].map((id) => [id, network] as const))), labels: new Set(sure.map(({ block }) => block)) };
}
