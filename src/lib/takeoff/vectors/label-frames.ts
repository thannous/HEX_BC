import { isPen } from "@/lib/takeoff/vectors/colors";
import { boxCentre, distance, distanceToSegment, returnsToStart, SegmentIndex, textCentre, type Box, type Point } from "@/lib/takeoff/vectors/geometry";
import { pageStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";

// The frame a drawing tool puts around a label (a multileader with a text frame), drawn with its leader in the pen of the
// network it names: « Robinet du garage » in a blue box, a blue line to the pipe. Neither is pipe. A framed label is sure
// by three signs together: an upright rectangle drawn as one path, texts that fill it, and its leader, the one line that
// ends on its edge, of its pen. A pipe drawn as a rectangle at its width, its size written inside, has no such leader. A
// framed appliance (« Nourrice EF ») has pipes instead: several, whatever their shape and their network, or one that runs
// square to it for long, turns at 45° or slants from its very edge, where a leader lands square and short on the frame,
// then slants. When in doubt the line is pipe, which the reader shows.
// A frame drawn tight around a sentence (« Réseaux radiateurs en dalle ») is sure by itself: no pipe runs that close to its
// name, and a pipe drawn at its width holds a size, not a sentence. The one line that leaves its edge is its leader, slanted
// or short, and lands on something: the pipe of a framed boiler (« Ballon eau chaude sanitaire ») runs square to the frame,
// for long or with an elbow. So is the card of a manhole, three texts at least (« EU n°8, T 51,50, Fe 50,12 »): a sewer plan
// draws hundreds, longer together than its pipes. A card with round corners, in one path or in several, along the sheet or
// along its street, that prints a level and has one leader is no appliance: the leader may be of any shape. Without a level,
// or with several lines, it is as well a manifold (« Nourrice, EF, 5 départs »), and its lines are its pipes.

/** Texts cover this share of a framed label at least. */
const TEXT_SHARE = 0.15;
/** Texts of two words at least that cover this share of a frame are a sentence it is drawn around. */
const TIGHT_SHARE = 0.3, WORDS = /\p{L}{3,}.*[^\p{L}]\p{L}{3,}/u;
/** Texts that cover that share are a card from this many on. */
const CARD_TEXTS = 3;
/** The level of a manhole's lid or invert, in metres to the centimetre: « 51,50 », no flow, power nor pressure (« 0,35 m3/h », « 12,50 kW »). */
const LEVEL = /\d[.,]\d{2}(?!\d|\s*(?:m\s*[²³23/]|[cdhkm]?[lg]\b|[km]?W|k?Pa|m?bars?|[cm]m\b|m?CE|kcal|[°%AV]))/i;
/** A text may cross its frame by this, and a leader stop short of it (pt). */
const EDGE_PT = 0.5;
/** A leader is a line of three legs at most, and this long at most on the sheet (pt): 100 mm, more than any read so far. */
const LEADER_POINTS = 4, LEADER_MAX_PT = 283;
/** A leader lands on its frame by this at most (pt): 10 mm, where the longest landing read so far makes 7.4. */
const LANDING_MAX_PT = 28.4;
/** A leg this close to the frame's axes is square to it, and this close to 45° is a pipe's elbow. */
const LEG_ANGLE = Math.PI / 180;
/** The tip of a leader lies this near the line it lands on (pt), or on its arrow. */
const TIP_PT = 3;

/** The round corner of a frame: how far from the corner of its rectangle it may start, over the short side of the frame. */
const ROUNDING = 0.62;
/** The most points of a frame with round corners, and the most strokes it is drawn in. */
const FRAME_POINTS = 100, FRAME_STROKES = 12;

/** Whether a point is on the edge of a box: on one of its sides, or for a `line` with round corners on the line itself. */
const onEdge = (point: Point, box: Box, line?: readonly Point[]) => (line
  ? line.some((to, k) => k > 0 && distanceToSegment(point, { x0: line[k - 1].x, y0: line[k - 1].y, x1: to.x, y1: to.y }) <= EDGE_PT)
  : !beyond(point, box) && !(point.x > box.x0 + EDGE_PT && point.x < box.x1 - EDGE_PT && point.y > box.y0 + EDGE_PT && point.y < box.y1 - EDGE_PT));
const beyond = ({ x, y }: Point, box: Box) => x < box.x0 - EDGE_PT || x > box.x1 + EDGE_PT || y < box.y0 - EDGE_PT || y > box.y1 + EDGE_PT;

const lengthOf = (line: readonly Point[]) => line.slice(1).reduce((sum, point, k) => sum + distance(line[k], point), 0);

/** A point in the axes of a frame turned by `turn` on the sheet. */
const turnedBack = ({ x, y }: Point, turn: number): Point =>
  (turn === 0 ? { x, y } : { x: x * Math.cos(turn) + y * Math.sin(turn), y: y * Math.cos(turn) - x * Math.sin(turn) });
const boxOf = (line: readonly Point[]): Box => line.reduce(({ x0, y0, x1, y1 }, { x, y }) =>
  ({ x0: Math.min(x0, x), y0: Math.min(y0, y), x1: Math.max(x1, x), y1: Math.max(y1, y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

/**
 * Whether a line drawn from the edge of a frame is a leader: a short landing square to the frame, then slanted legs to its
 * tip; of any shape from a `tight` frame, but for a long run square to it or legs that all are; of any shape at all from a
 * `round` one.
 */
function isLeader(line: readonly Point[], tight: boolean, round: boolean) {
  const legs = line.slice(1).map(({ x, y }, k) => ({ x: Math.abs(x - line[k].x), y: Math.abs(y - line[k].y) }));
  const slants = legs.map((leg) => Math.atan2(Math.min(leg.x, leg.y), Math.max(leg.x, leg.y)));
  if (line.length > LEADER_POINTS || lengthOf(line) > LEADER_MAX_PT || (!round && slants[0] <= LEG_ANGLE && Math.hypot(legs[0].x, legs[0].y) > LANDING_MAX_PT)) return false;
  if (tight && (round || legs.length === 1)) return true;
  return tight ? slants.some((slant) => slant > LEG_ANGLE) : (legs.length > 1 && slants.every((slant, k) => (k === 0 ? slant <= LEG_ANGLE : slant > LEG_ANGLE && slant < Math.PI / 4 - LEG_ANGLE)));
}

/** The corners of the rectangle whose sides a closed line follows but for its round corners; null for any other line. */
function roundedCorners(line: readonly Point[]): Point[] | null {
  const { x0, y0, x1, y1 } = boxOf(line), corners = [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], room = ROUNDING * Math.min(x1 - x0, y1 - y0);
  return room > EDGE_PT && line.every((point) => corners.some((corner) => distance(corner, point) <= room)) ? corners : null;
}

/** An index of points, to read those around a box only. */
function pointIndex(points: readonly Point[], width: number) {
  const index = new SegmentIndex(points.map(({ x, y }) => ({ x0: x, y0: y, x1: x, y1: y })), width);
  return (box: Box) => index.near(boxCentre(box), Math.max(box.x1 - box.x0, box.y1 - box.y0) / 2 + EDGE_PT);
}

/** A framed label: its frame, and its leader from the frame to the pipe. */
export type LabelFrame = { box: Box; leader: readonly Point[]; style: number };

/** A closed line that may frame a label: its paths, its corners in its own axes, how far these turn on the sheet, and the line itself when its corners are round. */
type Outline = { paths: readonly number[]; corners: readonly Point[]; turn: number; round?: readonly Point[] };

/** The strokes of the framed labels of the groups `eligible` with their leaders, and those of the leaders, by segment of the page model. */
export function labelFrameStrokes(model: PageModel, eligible: readonly boolean[], allStrokes = pageStrokes(model)): { strokes: Set<number>; leaders: Set<number>; frames: LabelFrame[] } {
  const { extraction, groups, groupOf, pathSegment } = model;
  const frames: LabelFrame[] = [];
  const { paths, points, texts } = extraction, strokes = new Set<number>(), leaders = new Set<number>();
  const at = (index: number): Point => ({ x: points[2 * index], y: points[2 * index + 1] });
  const lineOf = (id: number) => Array.from({ length: paths[id].count }, (_, k) => at(paths[id].start + k));
  const written = texts.filter(({ str }) => str.trim() !== "").map((text) => ({ text, centre: textCentre(text) }));
  const textsAround = pointIndex(written.map(({ centre }) => centre), extraction.width);
  /** A text in the axes of a frame. */
  const placed = ({ text, centre }: (typeof written)[number], turn: number) => {
    const c = Math.abs(Math.cos(text.angle - turn)), s = Math.abs(Math.sin(text.angle - turn)), { x, y } = turnedBack(centre, turn);
    const width = (c * text.width + s * text.height) / 2, height = (s * text.width + c * text.height) / 2;
    return { str: text.str, color: text.color, x, y, area: text.width * text.height, x0: x - width, x1: x + width, y0: y - height, y1: y + height };
  };
  /**
   * The rectangle of an outline, when texts fill it, and whether it is drawn around a sentence or a card. The texts written
   * in the colour of the frame are its own: a room's name printed under them says nothing of it.
   */
  const framed = ({ corners, turn }: Outline, around: Box, color: string) => {
    const box = boxOf(corners);
    if (corners.some((corner, k) => (Math.abs(corner.x - corners[(k + 1) % 4].x) > EDGE_PT) === (Math.abs(corner.y - corners[(k + 1) % 4].y) > EDGE_PT))) return null;
    const held = textsAround(around).map((id) => placed(written[id], turn)).filter(({ x, y }) => x > box.x0 && x < box.x1 && y > box.y0 && y < box.y1);
    const own = isPen(color) ? held.filter((text) => text.color === color) : [], inside = own.length ? own : held;
    const whole = inside.every((text) => text.x0 > box.x0 - EDGE_PT && text.x1 < box.x1 + EDGE_PT && text.y0 > box.y0 - EDGE_PT && text.y1 < box.y1 + EDGE_PT);
    const share = inside.reduce((sum, { area }) => sum + area, 0) / ((box.x1 - box.x0) * (box.y1 - box.y0));
    if (!whole || share < TEXT_SHARE) return null;
    const card = share >= TIGHT_SHARE && inside.length >= CARD_TEXTS;
    return { box, card, levels: inside.some(({ str }) => LEVEL.test(str)), tight: card || (share >= TIGHT_SHARE && WORDS.test(inside.map(({ str }) => str).join(" "))) };
  };
  const rectangles: Array<Outline & { box: Box; around: Box; tight: boolean; card: boolean; levels: boolean }> = [], open: number[] = [];
  const take = (id: number, set: Set<number>) => { for (let k = 0; k < paths[id].count - 1; k += 1) set.add(pathSegment[id] + k); };
  /** The four strokes, drawn one after the other, that close a rectangle from this one. */
  const sidesFrom = (id: number): number[] | null => {
    const sides = [0, 1, 2, 3].map((k) => id + k);
    return sides.every((side, k) => paths[side]?.count === 2 && pathSegment[side] >= 0 && paths[side].group === paths[id].group
      && distance(at(paths[side].start + 1), at(paths[sides[(k + 1) % 4]]?.start ?? 0)) <= EDGE_PT) ? sides : null;
  };
  /** The strokes, drawn one after the other either way round, that close a line from this one. */
  const loopFrom = (id: number): { paths: number[]; line: Point[] } | null => {
    const line = lineOf(id), loop = [id];
    for (let next = id + 1; loop.length < FRAME_STROKES && line.length <= FRAME_POINTS && paths[next]?.group === paths[id].group && pathSegment[next] >= 0; next += 1) {
      const more = lineOf(next), joins = (end: Point, start: Point) => distance(end, start) <= EDGE_PT;
      // The first stroke may be drawn against the others: only the second one tells.
      if (loop.length === 1 && !joins(line[line.length - 1], more[0]) && !joins(line[line.length - 1], more[more.length - 1])) line.reverse();
      if (!joins(line[line.length - 1], more[0])) more.reverse();
      if (!joins(line[line.length - 1], more[0])) return null;
      line.push(...more);
      loop.push(next);
      if (loop.length > 2 && joins(line[line.length - 1], line[0])) return { paths: loop, line };
    }
    return null;
  };
  /** The outline a path draws, or starts. */
  const outlineFrom = (id: number, shut: boolean): Outline | null => {
    const { count } = paths[id], straight = (sides: number[], corners: Point[]): Outline => ({ paths: sides, corners, turn: 0 });
    if (shut && count === 5) return straight([id], lineOf(id).slice(0, 4));
    const sides = !shut && count === 2 ? sidesFrom(id) : null;
    if (sides) return straight(sides, sides.map((side) => at(paths[side].start)));
    const loop = count > FRAME_POINTS ? null : shut ? { paths: [id], line: lineOf(id) } : loopFrom(id);
    if (!loop || loop.line.length < 6) return null;
    const long = loop.line.slice(1).map((to, k) => ({ from: loop.line[k], to })).reduce((best, leg) => (distance(leg.from, leg.to) > distance(best.from, best.to) ? leg : best));
    const angle = Math.atan2(long.to.y - long.from.y, long.to.x - long.from.x), off = angle - Math.round(angle / (Math.PI / 2)) * (Math.PI / 2), turn = Math.abs(off) <= LEG_ANGLE / 2 ? 0 : off;
    const round = loop.line.map((point) => turnedBack(point, turn)), corners = roundedCorners(round);
    return corners && { paths: loop.paths, corners, turn, round };
  };
  const drawn = new Set<number>(), fills: number[] = [];
  paths.forEach((path, id) => {
    if (pathSegment[id] < 0) return;
    const shut = path.closed || returnsToStart(points, path.start, path.count);
    // A coloured pipe whose network nobody has named yet still shows an appliance; walls and dimensions, in grey, do not.
    const group = groupOf[path.group];
    if (!shut && (eligible[group] || !groups[group].grey)) open.push(id);
    if (!eligible[group] || drawn.has(id)) return;
    if (path.filled) fills.push(id);
    const outline = outlineFrom(id, shut), around = outline && boxOf(outline.paths.flatMap(lineOf)), frame = outline && around && framed(outline, around, extraction.groups[path.group].color);
    const tight = frame !== null && frame.tight;
    if (!frame || (!tight && outline.paths.length > 1)) return;
    rectangles.push({ ...outline, box: frame.box, around, tight, card: tight && frame.card, levels: frame.levels });
    for (const side of outline.paths) drawn.add(side);
  });
  const endsAround = pointIndex(rectangles.length ? open.flatMap((id) => [at(paths[id].start), at(paths[id].start + paths[id].count - 1)]) : [], extraction.width);
  const fillsAround = pointIndex(rectangles.some(({ card }) => card) ? fills.map((id) => at(paths[id].start)) : [], extraction.width);
  /** Whether a line ends on another stroke of the page: a single one that ends on nothing is a pipe that leaves the sheet's part. */
  const lands = (id: number, tip: Point) => {
    const page = allStrokes();
    return page.near(tip, TIP_PT).some((other) => (other < pathSegment[id] || other >= pathSegment[id] + paths[id].count - 1) && distanceToSegment(tip, page.at(other)) <= TIP_PT);
  };
  const layerOf = (id: number) => extraction.groups[paths[id].group].layer;
  for (const { paths: sides, box, around, tight, card, levels, round, turn } of rectangles) {
    // What ends on the frame from outside; a line between two rows of a label stays in it, as the sides of the frame do.
    const near = [...new Set(endsAround(around).map((end) => open[end >> 1]))].filter((id) => !sides.includes(id)), pen = paths[sides[0]].group;
    const ended = near.flatMap((id) => {
      const line = lineOf(id), own = line.map((point) => turnedBack(point, turn));
      if (!onEdge(own[0], box, round) && !onEdge(own[own.length - 1], box, round)) return [];
      if (!own.some((point) => beyond(point, box))) return [];
      return [{ id, ...(onEdge(own[0], box, round) ? { line, own } : { line: line.reverse(), own: own.reverse() }) }];
    });
    // The same line drawn twice is one leader.
    const [first, ...others] = card ? ended.filter(({ line }, k) => !ended.slice(0, k).some((one) => one.line.length === line.length && one.line.every((point, j) => distance(point, line[j]) <= EDGE_PT))) : ended;
    // A card may be framed in another colour than its leader, on one layer.
    const inkOf = (id: number) => paths[id].group === pen || (card && layerOf(id) !== null && layerOf(id) === layerOf(sides[0])), roundCard = card && levels && round !== undefined;
    const led = first && (roundCard ? ended : others.length === 0 ? ended : []).filter(({ id, own, line }) => inkOf(id) && own.slice(1).every((point) => beyond(point, box)) && isLeader(own, tight, roundCard)
      && (roundCard || line.length > 2 || lands(id, line[1])));
    // The same leader drawn twice is one; several are the pipes of an appliance.
    if (led && led.some(({ line }) => distance(line[line.length - 1], led[0].line[led[0].line.length - 1]) > TIP_PT)) led.length = 0;
    if (tight || led?.length) for (const side of sides) take(side, strokes);
    // The lines of its table, and the paint under it.
    const within = (id: number) => lineOf(id).every((point) => !beyond(turnedBack(point, turn), box));
    if (card) for (const id of [...near.filter(inkOf), ...fillsAround(around).map((fill) => fills[fill])]) if (within(id)) take(id, strokes);
    for (const { id, line } of led ?? []) {
      take(id, strokes);
      take(id, leaders);
      if (turn === 0 && !(roundCard && led.length > 1)) frames.push({ box, leader: line, style: pen });
    }
  }
  return { strokes, leaders, frames };
}
