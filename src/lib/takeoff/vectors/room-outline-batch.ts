import {
  ROOM_OUTLINE_LIMITS,
  type RoomOutlineOverlap,
  type RoomOutlinePoint,
} from "@/lib/takeoff/room-outline-contracts";
import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import type { VectorPageExtraction, VectorText } from "@/lib/takeoff/vectors/extraction";
import {
  distanceToSegment,
  pointInRing,
  pointsToGeometryMetres,
  pointsToMetres,
  ringArea,
  textCentre,
  type Box,
  type Point,
} from "@/lib/takeoff/vectors/geometry";
import { mergeTextLines } from "@/lib/takeoff/vectors/labels";
import {
  type ExistingRoomSurface,
  measureRoomOutlineArea,
  measureRoomOutlineOverlaps,
  ROOM_OUTLINE_MAX_PAGE_SHARE,
  roomOutlineInsidePage,
  roomOutlineIntersectionArea,
} from "@/lib/takeoff/vectors/room-outlines";
import { isSimpleSurfaceOutline } from "@/lib/takeoff/vectors/surface-deductions";
import { visibleClosedPaths } from "@/lib/takeoff/vectors/surfaces";

// Draft rooms of a whole sheet in one pass: every visible closed polygon that
// plausibly is a room not yet measured, with its area, its overlaps with the
// sheet's measured surfaces and a designation and finish mark read from the
// vector texts inside it. A proposal only: the estimator validates each draft.
// The sheet's rings are read as a nesting tree. Each text line belongs to the
// smallest ring around it (its « own » lines). A frame owns nothing and its text
// goes to the ring around it, as a room keeps the label drawn in a box: a ring
// mostly filled by its text (a note box) or too low to leave floor around it (a
// title-block cell). One room per outline, so that no floor is counted twice: a
// ring around a labelled ring is a container (a room around a dressing, the outer
// face of a room's walls, a building outline, a drawing frame) and is never
// proposed; the estimator who wants it points at it alone, and that proposal
// shows the overlap once the inner room is saved. A ring tiled by text cells is
// a table (a title block, a schedule). A ring without text inside a proposed
// room or a table is furniture, a column or a shaft; inside containers only, it
// may be an unlabelled room (a corridor). Two rings that nearly coincide are one
// room drawn twice.

/** A batch proposes rooms, never symbols: below 1 m² a closed shape is a fixture, a hatch cell or a tag. */
export const ROOM_BATCH_MIN_AREA_M2 = 1;
/** No room is narrower than a 0.6 m passage; thinner rings are wall or duct outlines and leaders. */
export const ROOM_BATCH_MIN_SIDE_M = 0.6;
/**
 * Distinct rings entering the quadratic steps (nesting, texts), largest first: a sheet holds far fewer rooms than
 * this. When more pass the size tests, the smallest are never examined and the answer says `truncated`.
 */
export const ROOM_BATCH_MAX_RINGS = 600;
/** A ring no larger than 4 times the text boxes inside it frames that text (as surfaces.ts), a room is mostly floor. */
export const ROOM_BATCH_TEXT_FRAME_FACTOR = 4;
/**
 * A ring whose smaller paper side is at most this many times its tallest text line is a label cell (a title-block
 * row: 7 mm around 7 pt text is 2.8), not a room, which leaves floor around its label: a 0.9 m WC at 1/100 with
 * 2.5 mm text is 3.6. Measured on paper, where text sizes are set, so it holds at any scale.
 */
export const ROOM_BATCH_LABEL_CELL_FACTOR = 3.2;
/** Text cells covering at least this share of a ring make it a table (title block, schedule), not a room around labels. */
export const ROOM_BATCH_TABLE_MIN_CELL_SHARE = 0.4;
/** Rings whose box edges all lie within a wall's thickness of each other are one room drawn on both wall faces. */
export const ROOM_BATCH_DUPLICATE_EDGE_M = 0.4;
/** The inner face of a room keeps at least this share of the outer face’s area. */
export const ROOM_BATCH_DUPLICATE_MIN_AREA_RATIO = 0.6;
/** A shared wall or a similar bounding box alone does not make two rooms coincide. */
const ROOM_BATCH_DUPLICATE_MIN_COVERAGE = 0.9;
const LEGEND_HEADING = /^(?:l[ée]gende|legend)\b/iu;
/** A ring already measured over at least half its floor is covered; below that the estimator sees its overlaps. */
export const ROOM_BATCH_COVERED_SHARE = 0.5;
/** Rooms whose centres differ by less than this height are read as one row, left to right. */
export const ROOM_BATCH_ROW_TOLERANCE_M = 0.75;
/** Nested rings share wall lines: a vertex this close to the outer ring's boundary is inside it. */
const CONTAIN_TOLERANCE_M = 0.002;

export type RoomOutlineBatchCandidate = {
  outline: RoomOutlinePoint[];
  area_m2: number;
  designation: string | null;
  finish_tag: string | null;
  overlaps: RoomOutlineOverlap[];
  overlap_m2: number;
};

export type RoomOutlineBatchResult = {
  candidates: RoomOutlineBatchCandidate[];
  total: number;
  truncated: boolean;
};

type Ring = {
  key: number;
  start: number;
  count: number;
  areaPt: number;
  boxPt: Box;
  outline: RoomOutlinePoint[];
  flat: number[];
  areaM2: number;
  box: Box;
};

type Line = { text: VectorText; centre: Point; boxArea: number };

const EMPTY: RoomOutlineBatchResult = { candidates: [], total: 0, truncated: false };

function boxOf(values: ArrayLike<number>, start: number, count: number): Box | null {
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (let index = start; index < start + count; index += 1) {
    const x = values[2 * index], y = values[2 * index + 1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    box.x0 = Math.min(box.x0, x); box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x); box.y1 = Math.max(box.y1, y);
  }
  return box;
}

const boxHolds = (box: Box, point: Point) => point.x >= box.x0 && point.x <= box.x1 && point.y >= box.y0 && point.y <= box.y1;
const boxInside = (inner: Box, outer: Box, margin: number) =>
  inner.x0 >= outer.x0 - margin && inner.y0 >= outer.y0 - margin && inner.x1 <= outer.x1 + margin && inner.y1 <= outer.y1 + margin;

/** Plausible room rings: cheap size tests in page space first (thousands of hatch and symbol paths), then the cap. */
function collectRings(extraction: VectorPageExtraction, denominator: number, pageBoundsM: readonly [number, number]) {
  const metresPerPoint = pointsToMetres(1, denominator);
  const maxAreaM2 = pageBoundsM[0] * pageBoundsM[1] * ROOM_OUTLINE_MAX_PAGE_SHARE;
  const sized: Array<{ start: number; count: number; areaPt: number; boxPt: Box }> = [];
  for (const { start, count } of visibleClosedPaths(extraction, 3)) {
    if (count > ROOM_OUTLINE_LIMITS.vertices + 1) continue;
    const boxPt = boxOf(extraction.points, start, count);
    if (!boxPt || Math.min(boxPt.x1 - boxPt.x0, boxPt.y1 - boxPt.y0) * metresPerPoint < ROOM_BATCH_MIN_SIDE_M) continue;
    const areaPt = ringArea(extraction.points, start, count);
    const areaM2 = areaPt * metresPerPoint ** 2;
    if (areaM2 >= ROOM_BATCH_MIN_AREA_M2 && areaM2 <= maxAreaM2) sized.push({ start, count, areaPt, boxPt });
  }
  sized.sort((left, right) => right.areaPt - left.areaPt || left.start - right.start);
  const rings: Ring[] = [];
  let next = 0;
  for (; next < sized.length && rings.length < ROOM_BATCH_MAX_RINGS; next += 1) {
    const { start, count, areaPt, boxPt } = sized[next];
    const values = extraction.points.subarray(2 * start, 2 * (start + count));
    const outline = polygonPoints(Array.from(values, (value) => pointsToGeometryMetres(value, denominator)));
    if (outline.length < 3 || outline.length > ROOM_OUTLINE_LIMITS.vertices
      || !roomOutlineInsidePage(outline, pageBoundsM) || !isSimpleSurfaceOutline(outline)) continue;
    const areaM2 = measureRoomOutlineArea(outline);
    if (areaM2 < ROOM_BATCH_MIN_AREA_M2 || areaM2 > maxAreaM2) continue;
    const flat = outline.flat();
    const ring = { key: start, start, count, areaPt, boxPt, outline, flat, areaM2, box: boxOf(flat, 0, outline.length)! };
    // Double wall lines and outlines drawn twice take one slot, not two: rings come largest first, so a smaller twin
    // (the floor, the room) replaces the kept one, and only distinct outlines spend the budget.
    const twin = rings.findIndex((kept) => nearDuplicate(ring, kept));
    if (twin < 0) rings.push(ring);
    else if (ring.areaM2 < rings[twin].areaM2) rings[twin] = ring;
  }
  return { rings, unexamined: next < sized.length };
}

/** Whether `small` and `large` nearly coincide: one room drawn on both wall faces, or twice. */
function nearDuplicate(small: Ring, large: Ring) {
  const smallerArea = Math.min(small.areaM2, large.areaM2);
  if (smallerArea < ROOM_BATCH_DUPLICATE_MIN_AREA_RATIO * Math.max(small.areaM2, large.areaM2)
    || Math.abs(small.box.x0 - large.box.x0) > ROOM_BATCH_DUPLICATE_EDGE_M
    || Math.abs(small.box.x1 - large.box.x1) > ROOM_BATCH_DUPLICATE_EDGE_M
    || Math.abs(small.box.y0 - large.box.y0) > ROOM_BATCH_DUPLICATE_EDGE_M
    || Math.abs(small.box.y1 - large.box.y1) > ROOM_BATCH_DUPLICATE_EDGE_M) return false;
  try {
    return roomOutlineIntersectionArea(small.outline, large.outline) >= ROOM_BATCH_DUPLICATE_MIN_COVERAGE * smallerArea;
  } catch {
    // When clipping fails, preserve both candidates.
    return false;
  }
}

/** Whether `inner` lies in `outer`: every vertex inside it or on its boundary (nested rooms share wall lines). */
function nestedIn(inner: Ring, outer: Ring) {
  if (inner.areaM2 >= outer.areaM2 || !boxInside(inner.box, outer.box, CONTAIN_TOLERANCE_M)) return false;
  const count = outer.outline.length;
  return inner.outline.every(([x, y]) => pointInRing({ x, y }, outer.flat, 0, count) || outer.outline.some(([x0, y0], index) => {
    const [x1, y1] = outer.outline[(index + 1) % count];
    return distanceToSegment({ x, y }, { x0, y0, x1, y1 }) <= CONTAIN_TOLERANCE_M;
  }));
}

/** Rows by a sweep on the centre height (anchored on each row's first item), then left to right: deterministic and transitive. */
function readingOrder<T>(items: readonly T[], centre: (item: T) => Point, tolerance: (anchor: T) => number) {
  const sorted = items.map((item, index) => ({ item, index, at: centre(item), row: 0 }))
    .sort((left, right) => left.at.y - right.at.y || left.at.x - right.at.x || left.index - right.index);
  let row = -1, anchor = -Infinity, reach = 0;
  for (const entry of sorted) {
    if (entry.at.y - anchor > reach) {
      row += 1; anchor = entry.at.y; reach = tolerance(entry.item);
    }
    entry.row = row;
  }
  return sorted.sort((left, right) => left.row - right.row || left.at.x - right.at.x || left.index - right.index).map(({ item }) => item);
}

// Floor-finish marks (« LVT-1 », « PAR 2 », « SOL-1A »): 2–5 letters, a separator, 1–2 digits and a letter, as a
// token of its own (not the start of « 2.50 »). Room names and numbers share that shape (« WC 1 », « SDB-1 »,
// « RDC-01 »): their abbreviations are never marks. A mark without a hyphen is only taken from a known finish prefix,
// and an unknown prefix only when written in capitals, so « Lot-2 » or « HSP 2 » stay out.
const FINISH_MARK = /(?<![\p{L}\p{N}+])([A-Za-z]{2,5})([-_.]|\s?)(\d{1,2})([A-Za-z]?)(?![\p{L}\p{N}]|[.,]\d)/gu;
const NOT_FINISH_PREFIXES = new Set(("WC CH CHB SDB SDE SE SAM SEJ CUI CUIS BUR BU DGT DEG CIRC CIR DEP PL PLA PLAC DRES CEL "
  + "CELL GAR BUA LT LOC LCL ASC ESC HALL REU SAL BOX VES VEST LING BAIN TECH ARCH STO STK RES ACC ENT SAS CAVE LGT LOG "
  + "APT APP BAT LOT NIV ETG ET RDC SS RS ZONE CAGE PT SAN OFF LAV DCH BUAN DN HSP HSF HT EP EU EV VMC ECS EF EC CF PF EI "
  + "REI TGBT GT BAES RJ SALLE SALON LOCAL LOGT APPT PIECE PCE CHBR ATEL LABO MAG FE FEN PTE PP VR BP").split(" "));
const FINISH_PREFIXES = new Set("CAR CARR CRL CER GRES LVT MOQ PVC PAR PQT SOL LINO BET RSN EPX VIN LAM SPC".split(" "));

function finishMarks(line: string) {
  const marks: Array<{ tag: string; index: number; length: number }> = [];
  for (const match of line.matchAll(FINISH_MARK)) {
    const [whole, prefix, separator, digits, letter] = match;
    const upper = prefix.toUpperCase();
    if (NOT_FINISH_PREFIXES.has(upper)) continue;
    const known = FINISH_PREFIXES.has(upper);
    if (!known && (/^\s?$/.test(separator) || prefix !== upper)) continue;
    marks.push({ tag: `${upper}-${digits}${letter.toUpperCase()}`, index: match.index, length: whole.length });
  }
  return marks;
}

// What a room label prints besides its name: its area (« 12,50 m² », « S = 9 m² »), a label prefix left alone
// (area on the next line), its height (« HSP 2.50 », « h 2,70 m ») and bare dimensions (« 250x120 », « 2.50 »).
const NOT_DESIGNATION = [
  /(?:(?<!\p{L})(?:s|surf(?:ace)?\.?|aire)\s*[=:]\s*)?(?<![\d.,])\d{1,5}(?:[.,]\d{1,3})?\s*m\s*[²2](?!\d)/giu,
  /(?<!\p{L})(?:hsp|hsf|hsfp)\s*[=:]?\s*\d+(?:[.,]\d+)?\s*(?:cm|m)?(?![\p{L}\p{N}])/giu,
  /(?<!\p{L})(?:ht|h)\s*[=:]?\s*\d+[.,]\d+\s*(?:cm|m)?(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}.,])\d+(?:[.,]\d+)?\s*[x×*]\s*\d+(?:[.,]\d+)?(?:\s*(?:cm|m))?(?![\p{L}\p{N}])/giu,
  /(?<![\p{L}\p{N}.,])\d+[.,]\d+\s*(?:cm|m)?(?![\p{L}\p{N}])/giu,
  /(?<!\p{L})(?:s|surf(?:ace)?\.?|aire)\s*[=:](?=\s|$)|(?<!\p{L})(?:hsp|hsf)(?=\s|$)/giu,
];

/** Designation and finish mark of a ring from its own lines; the first mark in reading order is the finish. */
function readLabels(lines: readonly Line[]) {
  const tags: string[] = [];
  const parts = readingOrder(lines, (line) => line.centre, (line) => 0.5 * line.text.height).map(({ text }) => {
    const marks = finishMarks(text.str);
    tags.push(...marks.map((mark) => mark.tag));
    const rest = marks.reduceRight((value, mark) => `${value.slice(0, mark.index)} ${value.slice(mark.index + mark.length)}`, text.str);
    return NOT_DESIGNATION.reduce((value, pattern) => value.replace(pattern, " "), rest);
  });
  const joined = parts.join(" ").replace(/\s+/g, " ").replace(/^[\s\-–:=,;/]+|[\s\-–:=,;/]+$/g, "");
  // A room number alone (« 101 ») may as well be a dimension: it is kept only beside a name.
  const designation = /\p{L}/u.test(joined) ? joined.slice(0, ROOM_OUTLINE_LIMITS.designation).trim() : null;
  return { designation, finish_tag: tags.length > 0 ? tags[0].slice(0, ROOM_OUTLINE_LIMITS.finishTag) : null };
}

/** The rings that plausibly are rooms, with their own text lines. */
function roomRings(rings: Ring[], lines: readonly Line[], points: ArrayLike<number>) {
  const inside = lines.map((line) => rings.flatMap((ring, index) =>
    boxHolds(ring.boxPt, line.centre) && pointInRing(line.centre, points, ring.start, ring.count) ? [index] : []));
  const textArea = rings.map(() => 0);
  const tallest = rings.map(() => 0);
  inside.forEach((owners, line) => owners.forEach((ring) => {
    textArea[ring] += lines[line].boxArea;
    tallest[ring] = Math.max(tallest[ring], lines[line].text.height);
  }));
  const frame = rings.map((ring, index) => textArea[index] > 0 && (ring.areaPt <= ROOM_BATCH_TEXT_FRAME_FACTOR * textArea[index]
    || Math.min(ring.boxPt.x1 - ring.boxPt.x0, ring.boxPt.y1 - ring.boxPt.y0) <= ROOM_BATCH_LABEL_CELL_FACTOR * tallest[index]));
  const own: Line[][] = rings.map(() => []);
  inside.forEach((owners, line) => {
    const owner = owners.filter((ring) => !frame[ring])
      .sort((left, right) => rings[left].areaM2 - rings[right].areaM2 || rings[left].key - rings[right].key)[0];
    if (owner !== undefined) own[owner].push(lines[line]);
  });
  const containers = rings.map((ring) => rings.flatMap((other, index) => nestedIn(ring, other) ? [index] : []));
  const descendants: number[][] = rings.map(() => []);
  containers.forEach((outer, ring) => outer.forEach((index) => descendants[index].push(ring)));
  const labelled = (index: number) => !frame[index] && own[index].length > 0;
  const status = rings.map((ring, index) => {
    if (frame[index]) return "frame";
    if (own[index].length >= 3 && own[index].some(({ text }) => LEGEND_HEADING.test(text.str.trim()))) return "table";
    // Proposing a ring and a labelled ring inside it would count the inner floor twice, own text or not.
    if (descendants[index].some(labelled)) return "container";
    const cells = descendants[index].filter((cell) => frame[cell]);
    if (cells.length >= 2
      && cells.reduce((sum, cell) => sum + rings[cell].areaM2, 0) >= ROOM_BATCH_TABLE_MIN_CELL_SHARE * ring.areaM2) return "table";
    return "room";
  });
  // An unlabelled ring inside a proposed ring (or a table) is a fixture of it; inside containers only, it may be an
  // unlabelled room (a corridor of the building).
  return rings.flatMap((ring, index) => status[index] === "room"
    && (own[index].length > 0 || containers[index].every((outer) => status[outer] === "container"))
    ? [{ ring, lines: own[index] }] : []);
}

function existingBox(surface: ExistingRoomSurface) {
  const polygon = surface.geometry.polygon_m;
  return polygon && polygon.length >= 6 ? boxOf(polygon, 0, polygon.length / 2) : null;
}

/**
 * Draft rooms of one sheet: every visible closed polygon that plausibly is a room not yet measured, in reading order,
 * at most `limit` (labelled ones first, then the largest, when there are more).
 */
export function proposeRoomOutlineBatch(
  extraction: VectorPageExtraction,
  denominator: number,
  pageBoundsM: readonly [number, number],
  existing: readonly ExistingRoomSurface[],
  options: {
    limit?: number;
    accept?: (outline: readonly RoomOutlinePoint[]) => boolean;
  } = {},
): RoomOutlineBatchResult {
  if (!(denominator > 0) || !Number.isFinite(denominator) || !(pageBoundsM[0] > 0) || !(pageBoundsM[1] > 0)) return EMPTY;
  const requested = options.limit === undefined || !Number.isFinite(options.limit) ? ROOM_OUTLINE_LIMITS.batchCandidates : Math.floor(options.limit);
  const limit = Math.min(ROOM_OUTLINE_LIMITS.batchCandidates, Math.max(1, requested));
  const { rings, unexamined } = collectRings(extraction, denominator, pageBoundsM);
  if (rings.length === 0) return EMPTY;
  const lines = mergeTextLines(extraction.texts).flatMap((text) => {
    const centre = textCentre(text);
    return Number.isFinite(centre.x) && Number.isFinite(centre.y) ? [{ text, centre, boxArea: Math.abs(text.width * text.height) }] : [];
  });
  const boxes = existing.map(existingBox);
  const plausible = roomRings(rings, lines, extraction.points).flatMap(({ ring, lines: own }) => {
    if (options.accept && !options.accept(ring.outline)) return [];
    const nearby = existing.filter((_, index) => {
      const box = boxes[index];
      return box === null || (box.x0 <= ring.box.x1 && box.x1 >= ring.box.x0 && box.y0 <= ring.box.y1 && box.y1 >= ring.box.y0);
    });
    let measured: ReturnType<typeof measureRoomOutlineOverlaps>;
    try {
      measured = measureRoomOutlineOverlaps(ring.outline, nearby);
    } catch {
      // Overlaps that cannot be computed cannot be shown to the estimator: no proposal rather than an unchecked one.
      return [];
    }
    if (measured.overlap_m2 >= ROOM_BATCH_COVERED_SHARE * ring.areaM2) return [];
    const labels = readLabels(own);
    return [{ ring, candidate: { outline: ring.outline, area_m2: ring.areaM2, ...labels, ...measured } }];
  });
  const centre = ({ ring }: (typeof plausible)[number]) => ({ x: (ring.box.x0 + ring.box.x1) / 2, y: (ring.box.y0 + ring.box.y1) / 2 });
  const ordered = readingOrder(plausible, centre, () => ROOM_BATCH_ROW_TOLERANCE_M);
  // Over the ceiling, a labelled room is the likelier room, then the larger floor; the kept ones stay in reading order.
  const unlabelled = ({ candidate }: (typeof plausible)[number]) => (candidate.designation === null && candidate.finish_tag === null ? 1 : 0);
  const priority = ordered.map((entry, index) => ({ entry, index }))
    .sort((left, right) => unlabelled(left.entry) - unlabelled(right.entry)
      || right.entry.ring.areaM2 - left.entry.ring.areaM2 || left.index - right.index);
  const kept = new Set(priority.slice(0, limit).map(({ entry }) => entry));
  const candidates = ordered.filter((entry) => kept.has(entry)).map(({ candidate }) => candidate);
  // Rings left unexamined may hold rooms that `total` cannot count: the list is then incomplete too.
  return { candidates, total: ordered.length, truncated: unexamined || ordered.length > candidates.length };
}
