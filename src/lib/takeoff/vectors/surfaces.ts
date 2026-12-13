import type { GroupClass } from "@/lib/takeoff/vectors/classify";
import type { VectorPageExtraction, VectorPath, VectorText } from "@/lib/takeoff/vectors/extraction";
import { FILL_GROUP_ID, fillRooms, type FillRejection } from "@/lib/takeoff/vectors/fill";
import { angleGap, emptyBox, extendBox, pointInRing, returnsToStart, ringArea, squarePointsToSquareMetres, textCentre, type Point } from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines } from "@/lib/takeoff/vectors/labels";
import { groupId, type PageModel } from "@/lib/takeoff/vectors/page-model";

// Room surfaces of a page (TI-662 step 4). The area of the smallest closed
// stroked polygon around the room's printed surface (« Local fictif 13.80m² »,
// or a label line above « 84.95 m² ») × scale² is the measure; the printed
// surface is its control, never the quantity nor its fallback: a room with
// neither a closed polygon nor a valid fill between walls (below) has no
// measured area and is reported. The printed label and surface stay in
// the reading for the control and the report. Text items of one baseline are
// merged first (pdfjs splits a line at font changes); a ring no larger than 4
// times the text's box is its frame, not the room; a label prefix such as
// « S = » or « Surface : » is not the room's name. An outline on a layer hidden
// by the document's default configuration (OFF) is not printed: it bounds no room.
// A polygon is closed by its path (h, s, re) or drawn back to its first point
// and stroked without closePath (within RING_CLOSURE_PT, a CAD export may round
// its last point); an outline left open (a door gap, a missing side) bounds no room.
// A ring that also holds the label of another room (a building envelope, a
// sheet frame) is not this room's outline: one room per outline.
// The polygon taken keeps its group and points (page space, 0.01 pt) for the
// geometry the worker persists (persistence.ts); the bench report leaves them out.
// A room no ring bounds is filled between the page's walls (fill.ts, TI-662
// L3c): its floor's area is the measure and its outline the polygon (group
// FILL_GROUP_ID). A fill rejected (outside the walls, around another room,
// along the frame, far from the printed surface) gives no area: its reason is
// reported, the printed surface stays a control, never the quantity.

export const SURFACE_RULE_VERSION = 5;
const AREA_PATTERN = /(\d{1,5}(?:[.,]\d{1,2})?)\s*m\s*[²2](?![\d])/i;

export type RoomSurface = {
  room: string;
  scale_zone?: number;
  printed_m2: number;
  anchor: Point;
  /** Area of the closed polygon around the anchor, in m² (null: no polygon, or scale not measurable). */
  polygon_m2: number | null;
  polygon_points: number | null;
  /** That polygon: its group id and its x, y pairs in page space (sheet points, y down; the closing point repeats the first). */
  /** Holes (TI-677): what a filled floor leaves out inside its outline (another room, a core), page space. */
  outline: { group: string; points: number[]; holes?: number[][] } | null;
  deviation: number | null;
  /** How the polygon was found: the smallest ring around the label, or the floor filled between walls (null: none). */
  method: "ring" | "fill" | null;
  /** Why the fill between walls gave no area (reported, never measured); null when not filled or measured. */
  fill_rejected: FillRejection | null;
};

const LABEL_PREFIX = /(?:^|\s)(?:s|surf(?:ace)?\.?|aire)\s*[=:]\s*$/i;

// A candidate starts within 3.4 heights in the normal direction, and
// within one line width plus one height along the baseline. Search the
// tighter axis first. Keep original indices to break equal-height ties.
function roomLabelCandidates(lines: readonly VectorText[]) {
  const ids = lines.map((_, id) => id);
  const maxWidth = lines.reduce((width, line) => Math.max(width, line.width), 0);
  const sorted: Partial<Record<"x" | "y", number[]>> = {};
  return (text: VectorText, c: number, s: number) => {
    if (ids.length < 128) return ids;
    const axis = Math.abs(c) < Math.abs(s) ? "x" : "y";
    const order = sorted[axis] ??= ids.toSorted((a, b) => lines[a][axis] - lines[b][axis]);
    const radius = 4 * text.height + (maxWidth + text.height) * Math.min(Math.abs(c), Math.abs(s));
    let first = 0, end = order.length;
    while (first < end) {
      const middle = (first + end) >>> 1;
      if (lines[order[middle]][axis] < text[axis] - radius) first = middle + 1;
      else end = middle;
    }
    while (end < order.length && lines[order[end]][axis] <= text[axis] + radius) end++;
    return order.slice(first, end);
  };
}

/**
 * The label of a surface line: the text before the area in the same line, else the lines of its direction just
 * above it. « Above » and « along » are read in the text's own frame (baseline and its normal), so a page
 * rotated by /Rotate reads as drawn.
 */
function roomLabel(text: VectorText, before: string, texts: readonly VectorText[], candidates: ReturnType<typeof roomLabelCandidates>) {
  const own = before.replace(LABEL_PREFIX, "").trim();
  if (own.length >= 2) return own;
  const h = text.height;
  const c = Math.cos(text.angle), s = Math.sin(text.angle);
  // Offsets from the area's baseline start: along its baseline, and up (towards the top of its glyphs, y down).
  const along = (other: VectorText) => (other.x - text.x) * c + (other.y - text.y) * s;
  const up = (other: VectorText) => (other.x - text.x) * s - (other.y - text.y) * c;
  const above = candidates(text, c, s).filter(id => {
    const other = texts[id];
    return up(other) > 0.5 * h && up(other) < 3.4 * h
      && along(other) < text.width + h && along(other) + other.width > -h
      && other !== text && angleGap(other.angle, text.angle) < 0.02 && !AREA_PATTERN.test(other.str);
  }).sort((a, b) => up(texts[b]) - up(texts[a]) || a - b);
  const kept: VectorText[] = [];
  let bottom = 0;
  for (const id of above.reverse()) {
    const line = texts[id];
    if (up(line) - bottom > 1.7 * h) break;
    kept.unshift(line);
    bottom = up(line);
  }
  return kept.map((line) => line.str.trim()).join(" ").replace(/\s+/g, " ").trim();
}

/** Closed outlines visible in the document's default layer configuration. */
export function visibleClosedPaths(extraction: VectorPageExtraction, minimumPoints: number) {
  const hidden = new Set(extraction.layers.filter((layer) => !layer.visible).map((layer) => layer.id));
  return extraction.paths.filter((path) => path.count >= minimumPoints
    && (path.closed || returnsToStart(extraction.points, path.start, path.count))
    && !hidden.has(extraction.groups[path.group]?.layer ?? ""));
}

type RoomAnchor = { text: VectorText; anchor: Point };

/** A ring belongs to a room only when that room has the sole anchor inside. */
function findRoomRings(rooms: readonly RoomAnchor[], extraction: VectorPageExtraction) {
  const best = rooms.map((): { area: number; path: VectorPath } | null => null);
  if (!rooms.length) return best;
  const byX = rooms.map((room, index) => ({ anchor: room.anchor, index }))
    .sort((left, right) => left.anchor.x - right.anchor.x);
  for (const path of visibleClosedPaths(extraction, 4)) {
    const box = emptyBox();
    for (let i = path.start; i < path.start + path.count; i++) {
      extendBox(box, extraction.points[2 * i], extraction.points[2 * i + 1]);
    }
    let first = 0, end = byX.length;
    while (first < end) {
      const middle = (first + end) >>> 1;
      if (byX[middle].anchor.x < box.x0) first = middle + 1;
      else end = middle;
    }
    let owner = -1;
    for (let i = first; i < byX.length && byX[i].anchor.x <= box.x1; i++) {
      const { anchor, index } = byX[i];
      if (anchor.y < box.y0 || anchor.y > box.y1 || !pointInRing(anchor, extraction.points, path.start, path.count)) continue;
      if (owner !== -1) {
        owner = -1;
        break;
      }
      owner = index;
    }
    if (owner === -1) continue;
    const { text } = rooms[owner];
    const area = ringArea(extraction.points, path.start, path.count);
    const previous = best[owner];
    if (area > 4 * text.width * text.height && (!previous || area < previous.area)) best[owner] = { area, path };
  }
  return best;
}

/**
 * Room surfaces of a page: the smallest ring around each printed area first, else (given the page's groups and
 * classes) the floor filled between its walls.
 */
export function readRoomSurfaces(extraction: VectorPageExtraction, denominator: number | null,
  walls?: { model: PageModel; classes: readonly GroupClass[]; mergedLines?: readonly VectorText[] }): RoomSurface[] {
  const surfaces: RoomSurface[] = [];
  const lines = walls?.mergedLines ?? mergeTextLines(extraction.texts);
  let candidates: ReturnType<typeof roomLabelCandidates> | undefined;
  const rooms = lines.flatMap((text) => {
    const match = AREA_PATTERN.exec(text.str);
    if (!match) return [];
    const printed = Number(match[1].replace(",", "."));
    if (!Number.isFinite(printed) || printed <= 0) return [];
    const room = roomLabel(text, text.str.slice(0, match.index), lines, candidates ??= roomLabelCandidates(lines));
    return room ? [{ text, room, printed, anchor: textCentre(text) }] : [];
  });
  const rings = findRoomRings(rooms, extraction);
  const fills = walls && denominator !== null && rings.some((ring) => ring === null)
    ? fillRooms({ extraction, model: walls.model, classes: walls.classes, denominator,
      rooms: rooms.map(({ text, printed, anchor }, index) => ({ anchor, printed_m2: printed, height: text.height, fill: rings[index] === null })) })
    : null;
  rooms.forEach(({ room, printed, anchor }, index) => {
    const best = rings[index];
    const fill = fills?.[index] ?? null;
    const filled = fill !== null && "area_m2" in fill ? fill : null;
    const polygon = best && denominator !== null ? Math.round(squarePointsToSquareMetres(best.area, denominator) * 100) / 100
      : filled ? Math.round(filled.area_m2 * 100) / 100 : null;
    const outline = best !== null ? {
      group: groupId(extraction.groups[best.path.group]),
      points: Array.from(extraction.points.subarray(2 * best.path.start, 2 * (best.path.start + best.path.count)), (value) => Math.round(value * 100) / 100),
    } : filled ? { group: FILL_GROUP_ID, points: filled.outline, ...(filled.holes.length > 0 ? { holes: filled.holes } : {}) } : null;
    surfaces.push({ room, printed_m2: printed, anchor, polygon_m2: polygon, polygon_points: best ? best.path.count : filled ? filled.outline.length / 2 : null,
      outline, deviation: polygon === null ? null : Math.round(((polygon - printed) / printed) * 10000) / 10000,
      method: best ? "ring" : filled ? "fill" : null, fill_rejected: fill !== null && "rejected" in fill ? fill.rejected : null });
  });
  // Reading order: top to bottom, then left to right.
  return surfaces.sort((left, right) => left.anchor.y - right.anchor.y || left.anchor.x - right.anchor.x);
}
