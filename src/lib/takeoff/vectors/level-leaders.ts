import { distanceToSegment, SegmentIndex, textFrame, type Point, type SegmentGrid } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel, type PageStrokes } from "@/lib/takeoff/vectors/page-model";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// The leader of a level or of a depth (« 51,50 », « -115 ») on a road plan: a text on its landing, as long as the text, then
// one or two slanted legs to a manhole. A sheet draws tens of them in the pen of the network, and they read as short pipes
// with an elbow. A pipe carries its name, its size or its slope; a level alone on a landing cut to its length, that starts
// from nothing and ends soon after, again and again in one pen, is a leader. The branches of a row of flats start from
// their main and go on, whatever figure is printed on them (« 101 », « 0,20 », « 2,50 m »).

/** A level or a depth, alone: a depth under its sign (« -115 »), an altitude to the centimetre, with or without the letters of a lid, an invert, the ground (« 51,50 », « TN 51,50 », « Fe=50.12 »). */
const LEVEL = /^(?:[-+±‐–]\s*\d{2,4}|[-+±‐–]\s*\d{1,4}[.,]\d{1,3}|(?:TN|Tp|T|Fe|FE|Fil d'eau|Rad|R|Z|P|H)\.?\s*[:=]?\s*[-+±‐–]?\s*\d{1,4}[.,]\d{2,3}|\d{2,4}[.,]\d{2,3})(?:\s*NGF)?$/;
/** The points of a leader. */
const POINTS = { least: 3, most: 4 } as const;
/** The text covers this share of the landing, and the landing this share of the text. */
const COVER = 0.6;
/** How far the landing lies under the baseline of its text, and above it, over the height of the text. */
const UNDER = 0.6, OVER = 0.1;
/** Its first leg turns by this at least. */
const TURN = (10 * Math.PI) / 180;
/** How long its legs are at most, over its landing. */
const LEGS = 4;
/** Within this distance of its first point, another stroke of its pen goes on from it: it is no leader. */
const TOUCH_PT = 1;
/** How many of them in one pen: once may be a pipe under a figure. */
const REPEATED = 5;

/** Whether a line starts by the landing of a text and ends soon after it. */
function landsUnder(line: readonly Point[], text: VectorText) {
  const [start, corner, next] = line, [landing, ...legs] = line.slice(1).map((to, k) => Math.hypot(to.x - line[k].x, to.y - line[k].y));
  if (legs.reduce((sum, leg) => sum + leg, 0) > LEGS * landing) return false;
  const { along, up } = textFrame(text.angle), [s, c, n] = [start, corner, next].map(({ x, y }) => ({ along: along(x - text.x, y - text.y), up: up(x - text.x, y - text.y) }));
  if (Math.abs(s.up - c.up) > 0.5 || [s, c].some((end) => end.up > OVER * text.height || end.up < -UNDER * text.height)) return false;
  const lo = Math.min(s.along, c.along), hi = Math.max(s.along, c.along), shared = Math.min(hi, text.width) - Math.max(lo, 0);
  return shared >= COVER * (hi - lo) && shared >= COVER * text.width && Math.abs(Math.atan2(n.up - c.up, Math.abs(n.along - c.along))) >= TURN;
}

/** The strokes of the leaders of levels among the groups `eligible`, by segment of the page model. */
export function levelLeaderStrokes(model: PageModel, eligible: readonly boolean[], allStrokes: PageStrokes): Set<number> {
  const { extraction: { paths, points, texts }, groupOf, pathSegment, segmentStyle } = model, at = readStrokes(model);
  const levels = texts.filter(({ str }) => LEVEL.test(str.trim()) && parsePipeLabel(str).dn === null), byPen = new Map<number, number[]>();
  if (levels.length < REPEATED) return new Set();
  const index = new SegmentIndex(levels.map(({ x, y, width, angle }) => ({ x0: x, y0: y, x1: x + width * Math.cos(angle), y1: y + width * Math.sin(angle) })), 1), tallest = Math.max(...levels.map(({ height }) => height));
  const landed = (line: readonly Point[]) => index.near({ x: (line[0].x + line[1].x) / 2, y: (line[0].y + line[1].y) / 2 }, UNDER * tallest).some((id) => landsUnder(line, levels[id]));
  let page: SegmentGrid | undefined;
  const free = ([start]: readonly Point[], id: number) => !(page ??= allStrokes()).near(start, TOUCH_PT).some((other) => segmentStyle[other] === paths[id].group
    && (other < pathSegment[id] || other >= pathSegment[id] + paths[id].count - 1) && distanceToSegment(start, at(other)) <= TOUCH_PT);
  paths.forEach(({ start, count, closed, group }, id) => {
    if (closed || count < POINTS.least || count > POINTS.most || pathSegment[id] < 0 || !eligible[groupOf[group]]) return;
    const line = Array.from({ length: count }, (_, k): Point => ({ x: points[2 * (start + k)], y: points[2 * (start + k) + 1] }));
    if (![line, [...line].reverse()].some((way) => landed(way) && free(way, id))) return;
    const known = byPen.get(group);
    if (known) known.push(id); else byPen.set(group, [id]);
  });
  return new Set([...byPen.values()].filter((leaders) => leaders.length >= REPEATED).flat().flatMap((id) => Array.from({ length: paths[id].count - 1 }, (_, k) => pathSegment[id] + k)));
}
