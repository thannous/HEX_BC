import { distance, distanceToSegment, orientation, orientationGap, segmentLength, SegmentIndex, textCentre, type Point, type Segment } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { BAND_MAX_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import { wideLines } from "@/lib/takeoff/vectors/pipe-outlines";

// A riser is often drawn as a slanted arrow leaving its pipe, in the pen of its network: « EU » at 60° beside a drain. It
// is a symbol, as long as its author wished, never a length of pipe. An arrow is a short slanted stroke with, at an end,
// - a head of its ink on its axis: a narrow triangle, outlined, filled or in three strokes apart, pointing either way, or
//   two barbs, or
// - the name of a network printed on its axis just past it, along it (the head is then a fill the extraction does not read).
//   A name printed level past a slanted end is the callout of a branch.
// An arrow has a free end. The slanted leg that joins a drain to the pipe that turns at its end has none: it is pipe, with a
// flow arrow on it or its size written by its elbow.
// The symbol is only sure as a habit of the sheet: ARROW_TWINS arrows at least share its direction and its length, and the
// network's other strokes hardly run that way. A single slanted pipe with an arrow, a wing whose pipes are slanted, or the
// branches of a drain, each as long as its place asks, their size written at their end, are kept.
// Once the symbol is known, a stroke with a head as long and as slanted as ARROW_TWINS of its arrows is one of them, whatever
// its ends happen to touch, unless its own ink goes on from both: it is then the leg of a pipe, with its flow arrow.
// Its strokes are left out of the measure; its shaft still leads the name written along it to the pipe (label-leaders.ts).

/** The name past an arrow is written along it, to this much: the barbs of its head, read alone, open about it by 14°. */
const NAME_ANGLE = Math.PI / 12;
/** Length of an arrow on the sheet, in points: 30 mm at most, where the longest one read so far makes 22 mm. */
const ARROW_MIN_PT = 5, ARROW_MAX_PT = 85;
/** An arrow is slanted: this far at least from the sheet's horizontals and verticals. */
const SLANT_MIN = (5 * Math.PI) / 180;
/** Sides of a head, in points, and its base over its sides. */
const HEAD_MIN_PT = 1.2, HEAD_MAX_PT = 20, HEAD_BASE_MIN = 0.12, HEAD_BASE_MAX = 1.05;
/** Largest difference between a head's two sides, over the longer. */
const HEAD_SKEW = 0.12;
const HEAD_ANGLE = (4 * Math.PI) / 180;
/** A shaft is at least this many times longer than its head. */
const SHAFT_HEAD_RATIO = 1.5;
/** From this many heads long, a shaft whose head meets its pipe is a branch, and the head tells which way it flows. */
const FLOW_SHAFT_RATIO = 5;
/** Two barbs meet their shaft, and maybe a pipe: a point where more short strokes than this end is no arrow's. */
const TIP_STROKES = 6;
/**
 * An end is not free when a stroke that touches it goes on past it by this much (pt), turned this far at least from the
 * shaft, or straight on in its ink, past its head too: the strokes of a head come back along the shaft, or lie in the
 * head, and the arrows of two networks may stand one after the other.
 */
const PAST_MIN_PT = 5, PAST_ANGLE = Math.PI / 9;
/** Arrows sharing one direction (within ARROW_ANGLE) and one length (within this share) that make it the sheet's symbol, apart from one another. */
const ARROW_TWINS = 3, ARROW_APART_PT = 6, ARROW_LENGTH = 0.1;
/** A symbol is drawn at one length: its copies differ by the rounding of the sheet alone, over their length. */
const COPY_LENGTH = 0.02;
const ARROW_ANGLE = (1.5 * Math.PI) / 180;
/** The twin arrows of a direction are at least this many times longer, in all, than the other strokes running that way. */
const ARROW_SHARE = 3;
/** A direction whose arrows seldom have twins, less than this share of them, is one of branches. */
const TWIN_SHARE = 2 / 3;

/** A head's triangle: the middle of its base, its tip and half its base. */
type Head = { base: Point; tip: Point; half: number };
type Shaft = { id: number; middle: Point; angle: number; length: number; heads: Head[] };

/** The head whose tip and other two corners these are, or null when they make no narrow isosceles triangle. */
function headOf(tip: Point, a: Point, b: Point): Head | null {
  const left = distance(tip, a), right = distance(tip, b), long = Math.max(left, right), base = distance(a, b);
  if (long < HEAD_MIN_PT || long > HEAD_MAX_PT || Math.abs(left - right) > HEAD_SKEW * long
    || base < HEAD_BASE_MIN * long || base > HEAD_BASE_MAX * long) return null;
  return { base: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, tip, half: base / 2 };
}

type Stroke = { id: number; segment: Segment; ink: string };
/** An end of a short stroke, and its other end. */
type Tip = { stroke: Stroke; end: Point; far: Point };

/** The corners of the triangles that strokes of one ink, drawn apart, close three by three. */
function looseTriangles(strokes: readonly Stroke[]) {
  const linked = new Map<string, Map<string, Point & { ink: string }>>(), triangles: Array<{ corners: Point[]; ink: string }> = [];
  for (const { segment, ink } of strokes) {
    const [start, end] = endsOf(segment), [one, two] = [start, end].map(({ x, y }) => `${ink}:${Math.round(10 * x)}:${Math.round(10 * y)}`);
    for (const [from, to, point] of [[one, two, end], [two, one, start]] as const) linked.set(from, (linked.get(from) ?? new Map()).set(to, { ...point, ink }));
  }
  for (const [one, others] of linked) for (const [two, b] of others) {
    if (one >= two) continue;
    // The third corner is looked for from the corner where the fewest strokes meet: a fan of strokes costs no more than a line.
    const next = linked.get(two)!, [few, many] = others.size <= next.size ? [others, next] : [next, others];
    for (const [three, c] of few) if (two < three && many.has(three)) triangles.push({ corners: [next.get(one)!, b, c], ink: b.ink });
  }
  return triangles;
}

/** The triangles of the page that may be heads, outlined, filled or drawn in three of the `strokes`, with their ink. */
function readTriangles({ extraction, pathSegment }: PageModel, inkOf: (style: number) => string, strokes: readonly Stroke[]) {
  const { points } = extraction, triangles = looseTriangles(strokes);
  extraction.paths.forEach((path, id) => {
    if (pathSegment[id] < 0 || path.count < 4 || path.count > 6 || !path.closed) return;
    const corners: Point[] = [];
    for (let k = path.start; k < path.start + path.count; k += 1) {
      const point = { x: points[2 * k], y: points[2 * k + 1] };
      if (corners.every((other) => distance(other, point) > 0.05)) corners.push(point);
    }
    if (corners.length === 3) triangles.push({ corners, ink: inkOf(path.group) });
  });
  return triangles.flatMap(({ corners, ink }) => {
    const facing = [0, 1, 2].map((k) => distance(corners[(k + 1) % 3], corners[(k + 2) % 3]));
    const tip = facing.indexOf(Math.min(...facing)), head = headOf(corners[tip], corners[(tip + 1) % 3], corners[(tip + 2) % 3]);
    return head ? [{ ...head, ink }] : [];
  });
}

/** Position of a point in a head: along its axis from its base, across it, and the axis's length. */
function inHead({ base, tip }: Head, point: Point) {
  const long = Math.max(distance(base, tip), 1e-6), ux = (tip.x - base.x) / long, uy = (tip.y - base.y) / long;
  const dx = point.x - base.x, dy = point.y - base.y;
  return { along: dx * ux + dy * uy, across: Math.abs(dy * ux - dx * uy), long };
}

const endsOf = ({ x0, y0, x1, y1 }: Segment): [Point, Point] => [{ x: x0, y: y0 }, { x: x1, y: y1 }];
const axisOf = ({ base, tip }: Head): Segment => ({ x0: base.x, y0: base.y, x1: tip.x, y1: tip.y });
const slanted = (angle: number) => Math.min(orientationGap(angle, 0), orientationGap(angle, Math.PI / 2)) >= SLANT_MIN;

/** The strokes, among `read`, of the slanted arrows a sheet draws at its risers, and those of them that are shafts. */
export function riserArrowStrokes(model: PageModel, read: readonly number[], labels: readonly LabelBlock[]): { strokes: Set<number>; shafts: Set<number> } {
  const strokes = new Set<number>(), shafts = new Set<number>();
  const drawn = readStrokes(model), width = Math.max(model.extraction.width, 1), styles = model.extraction.groups;
  // A shaft printed as a wide line is read on its axis, and needs its head: a wide line that ends by a name is a pipe.
  const wide = new Map(wideLines(model, BAND_MAX_PT).flatMap((line) => line.sides.map((id) => [id, line] as const)));
  const at = (id: number) => wide.get(id)?.axis ?? drawn(id);
  const inks = styles.map(({ color, layer }) => `${color}:${layer}`), inkOf = (style: number) => inks[style];
  const slants = read.filter((id) => segmentLength(at(id)) >= ARROW_MIN_PT && slanted(orientation(at(id))));
  if (slants.length < ARROW_TWINS) return { strokes, shafts };
  const ink = new SegmentIndex(read.map(at), width), inkAt = (other: number) => inkOf(model.segmentStyle[read[other]]);

  const short = read.filter((id) => segmentLength(at(id)) <= HEAD_MAX_PT).map((id): Stroke => ({ id, segment: at(id), ink: inkOf(model.segmentStyle[id]) }));
  const triangles = readTriangles(model, inkOf, short), triangleIndex = new SegmentIndex(triangles.map(axisOf), width);
  // The end of a shaft lies on the axis of its head, or beside it by less than 2 pt.
  const triangleAt = (id: number, end: Point) => triangleIndex.near(end, 2).map((head) => triangles[head]).find((head) => {
    if (head.ink !== inkOf(model.segmentStyle[id]) || orientationGap(orientation(axisOf(head)), orientation(at(id))) > HEAD_ANGLE) return false;
    const { along, across, long } = inHead(head, end);
    return segmentLength(at(id)) >= SHAFT_HEAD_RATIO * long && along >= -1 && along <= long + 1 && across <= Math.min(head.half, 1) + 0.5;
  });
  /** The ends of the short strokes, by square point of the sheet. */
  const tips = new Map<string, Tip[]>();
  for (const stroke of short) {
    const [start, stop] = endsOf(stroke.segment);
    for (const [end, far] of [[start, stop], [stop, start]]) {
      const key = `${Math.floor(end.x)}:${Math.floor(end.y)}`, there = tips.get(key);
      if (there) there.push({ stroke, end, far });
      else tips.set(key, [{ stroke, end, far }]);
    }
  }
  /** The short strokes of a shaft's ink that leave a point, one drawn several times over counted once: none where too many meet. */
  const leaving = (id: number, end: Point): Tip[] => {
    const own = inkOf(model.segmentStyle[id]), found: Tip[] = [];
    for (const x of new Set([-0.5, 0.5].map((step) => Math.floor(end.x + step)))) for (const y of new Set([-0.5, 0.5].map((step) => Math.floor(end.y + step)))) {
      for (const tip of tips.get(`${x}:${y}`) ?? []) {
        if (tip.stroke.id === id || tip.stroke.ink !== own || distance(tip.end, end) > 0.5 || distance(tip.far, end) < HEAD_MIN_PT * (1 - HEAD_SKEW)) continue;
        if (found.some(({ far }) => distance(far, tip.far) < 0.02)) continue;
        if (found.push(tip) > TIP_STROKES) return [];
      }
    }
    return found;
  };
  /** Two strokes of the shaft's ink leaving its end backwards, evenly on each side of it; `base`: where they must meet the shaft. */
  const barbsAt = (id: number, end: Point, base?: Point): Head | undefined => {
    const far = leaving(id, end).map((tip) => tip.far);
    for (let one = 0; one < far.length; one += 1) for (let two = one + 1; two < far.length; two += 1) {
      const head = headOf(end, far[one], far[two]);
      if (!head || (base && distance(head.base, base) > 0.5) || segmentLength(at(id)) < SHAFT_HEAD_RATIO * distance(head.base, end)) continue;
      if (orientationGap(orientation(axisOf(head)), orientation(at(id))) > HEAD_ANGLE) continue;
      // The head lies on its shaft, not beyond it.
      const middle = { x: (at(id).x0 + at(id).x1) / 2, y: (at(id).y0 + at(id).y1) / 2 };
      if (distance(head.base, middle) < distance(end, middle)) return head;
    }
    return undefined;
  };

  /** Whether a stroke, of the shaft's ink only or of any, goes on past an end of a shaft, and past its `heads`: this end is not free. */
  const goesOn = (id: number, end: Point, start: Point, own: boolean, heads: readonly Head[] = []) => ink.near(end, 0.5).some((other) => {
    const segment = ink.segments[other], turn = orientationGap(orientation(segment), orientation(at(id))), same = inkAt(other) === inkOf(model.segmentStyle[id]);
    if (read[other] === id || (own && !same) || distanceToSegment(end, segment) > 0.5) return false;
    return (turn > PAST_ANGLE || (same && turn < ARROW_ANGLE)) && endsOf(segment).some((far) => {
      const past = distance(far, end), ahead = (far.x - end.x) * (end.x - start.x) + (far.y - end.y) * (end.y - start.y);
      return past > PAST_MIN_PT && ahead > -0.1 * past * distance(start, end) && (turn > PAST_ANGLE || heads.every((head) => {
        const { along, long } = inHead(head, far);
        return along < -1 || along > long + 1;
      }));
    });
  });

  /** Whether the pipe interrupted by a flow arrow goes on from the other end of its head, on the shaft's axis. */
  const resumes = (id: number, { base, tip }: Head, end: Point, start: Point) => {
    const far = distance(tip, start) > distance(base, start) ? tip : base, own = inkOf(model.segmentStyle[id]);
    if (distance(far, start) <= distance(end, start) + 0.5) return false;
    return ink.near(far, 0.5).some((other) => read[other] !== id && inkAt(other) === own
      && orientationGap(orientation(ink.segments[other]), orientation(at(id))) < ARROW_ANGLE
      && endsOf(ink.segments[other]).some((point) => distance(point, far) <= 0.5)
      && endsOf(ink.segments[other]).some((point) => distance(point, start) > distance(far, start) + PAST_MIN_PT));
  };

  // A name with a size is a pipe's own label, not a riser's name.
  const names = labels.filter((block) => block.label.network !== null && block.label.dn === null && block.glyphs.length === 1);
  const nameCentres = names.map((block) => textCentre(block.glyphs[0]));
  const nameIndex = new SegmentIndex(nameCentres.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), width);
  const reach = names.reduce((most, block) => Math.max(most, 2.5 * block.height + block.glyphs[0].width / 2), 0);
  const namedAt = (id: number, end: Point, start: Point) => nameIndex.near(end, reach).some((name) => {
    const { height, width: long } = names[name].glyphs[0], length = distance(start, end);
    const ux = (end.x - start.x) / length, uy = (end.y - start.y) / length;
    const from = ({ x, y }: Point) => ({ along: (x - end.x) * ux + (y - end.y) * uy, across: Math.abs((y - end.y) * ux - (x - end.x) * uy) });
    const { along, across } = from(nameCentres[name]);
    if (orientationGap(names[name].angle, orientation(at(id))) > NAME_ANGLE) return false;
    if (along <= 0 || along > 2.5 * height + long / 2 || across > 1.2 * height || goesOn(id, end, start, true)) return false;
    // A pipe goes on past the name written in its gap (« — EF — »): no arrow.
    const past = along + long / 2 + 2.5 * height, own = inkOf(model.segmentStyle[id]);
    return !ink.near({ x: end.x + (ux * past) / 2, y: end.y + (uy * past) / 2 }, past / 2 + height).some((other) =>
      read[other] !== id && inkAt(other) === own && endsOf(ink.segments[other]).map(from).some((point) =>
        point.along > 0.5 && point.along <= past && point.across <= 0.6 * height));
  });

  /** A head outlined by halves, on the end of the shaft: the stroke they share goes on along the shaft, from its base to its tip. */
  const halvesAt = (id: number, end: Point): Head | undefined => {
    for (const { stroke, far: tip } of leaving(id, end)) {
      if (orientationGap(orientation(stroke.segment), orientation(at(id))) > HEAD_ANGLE) continue;
      const head = barbsAt(id, tip, end);
      if (head) return head;
    }
    return undefined;
  };

  const arrows: Shaft[] = [], slanting: Shaft[] = [];
  for (const id of slants) {
    const segment = at(id), length = segmentLength(segment), angle = orientation(segment), [a, b] = endsOf(segment);
    const tipped = length > ARROW_MAX_PT ? [] : ([[a, b], [b, a]] as const).flatMap(([end, start]) => {
      const head = halvesAt(id, end) ?? triangleAt(id, end) ?? barbsAt(id, end);
      return head ? [{ head, end, start }] : [];
    });
    const heads = tipped.map(({ head }) => head), shaft = { id, middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, angle, length, heads };
    // The head of a riser may point at its pipe too, but then its shaft is a few heads long: on a longer one it tells the flow.
    const flows = tipped.every(({ head, end, start }) => resumes(id, head, end, start)
      || (length >= FLOW_SHAFT_RATIO * distance(head.base, head.tip) && goesOn(id, end, start, false, heads)));
    if (heads.length > 0 ? !flows && !(goesOn(id, a, b, false, heads) && goesOn(id, b, a, false, heads)) : length <= ARROW_MAX_PT && !wide.has(id) && (namedAt(id, a, b) || namedAt(id, b, a))) {
      arrows.push(shaft);
    } else slanting.push(shaft);
  }
  /** The strokes of an arrow's head: those that lie in its triangle. */
  const headStrokes = ({ id, heads }: Shaft) => heads.flatMap((head) => ink.near(head.base, HEAD_MAX_PT).filter((other) =>
    inkAt(other) === inkOf(model.segmentStyle[id]) && endsOf(ink.segments[other]).every((point) => {
      const { along, across, long } = inHead(head, point);
      return along >= -0.5 && along <= long + 0.5 && across <= head.half * (1 - along / long) + 0.5;
    })).map((other) => read[other]));
  // The stroke two half heads share runs the way of their shaft, and is no pipe that does.
  const inHeads = new Set(arrows.flatMap(headStrokes)), others = slanting.filter(({ id }) => !inHeads.has(id));
  // A direction is judged once: its arrows with twins, against its other arrows and the other strokes running that way.
  const total = (entries: readonly { length: number }[]) => entries.reduce((sum, { length }) => sum + length, 0);
  const habits = new Map<number, ReadonlySet<Shaft>>();
  const habitOf = (key: number): ReadonlySet<Shaft> => {
    const alike = ({ angle }: { angle: number }) => orientationGap(angle, key * ARROW_ANGLE) <= ARROW_ANGLE;
    const along = arrows.filter(alike), sizes = new Map<number, boolean>();
    const twins = along.filter((arrow) => {
      const size = Math.round(arrow.length), known = sizes.get(size);
      if (known !== undefined) return known;
      const apart: Point[] = [];
      for (const { middle, length } of along) {
        if (Math.abs(length - size) <= ARROW_LENGTH * size && apart.length < ARROW_TWINS && apart.every((point) => distance(point, middle) > ARROW_APART_PT)) apart.push(middle);
      }
      sizes.set(size, apart.length >= ARROW_TWINS);
      return apart.length >= ARROW_TWINS;
    });
    return new Set(twins.length >= TWIN_SHARE * along.length && ARROW_SHARE * total(others.filter(alike)) <= total(twins) ? twins : []);
  };
  /** The arrows of the sheet's habit in the direction of a stroke. */
  const habitAlong = ({ angle }: Shaft) => {
    const key = Math.round(angle / ARROW_ANGLE), habit = habits.get(key) ?? habitOf(key);
    habits.set(key, habit);
    return habit;
  };
  const isCopy = (stroke: Shaft) => {
    const { id, heads, angle, length } = stroke, [a, b] = endsOf(at(id));
    if (!heads.length || (goesOn(id, a, b, true, heads) && goesOn(id, b, a, true, heads))) return false;
    return [...habitAlong(stroke)].filter((arrow) => orientationGap(arrow.angle, angle) <= ARROW_ANGLE && Math.abs(arrow.length - length) <= COPY_LENGTH * length).length >= ARROW_TWINS;
  };
  for (const arrow of [...arrows.filter((one) => habitAlong(one).has(one)), ...slanting.filter(isCopy)]) {
    shafts.add(arrow.id);
    for (const id of wide.get(arrow.id)?.segments ?? [arrow.id]) strokes.add(id);
    for (const id of headStrokes(arrow)) strokes.add(id);
  }
  return { strokes, shafts };
}
