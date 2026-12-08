import { PLAN_TRACE_LIMITS, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { withoutCollinear } from "@/lib/takeoff/plan-traces/drawn-run";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { areaInSquarePoints, fromPagePoint, planTraceShapeProblem, toPagePoint, type PlanPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { pointInRing } from "@/lib/takeoff/vectors/geometry";

/**
 * « Remplir une zone »: a click inside a room drawn on a vector plan, turned into the closed outline of the zone under
 * the pointer, as a « tracé » of kind surface whose area the page's scale then gives (values.ts). What a click takes is
 * shown before it is kept, and checked by eye on the plan; when the drawing does not close a zone round the click, the
 * answer is a refusal that says so, never a guess. A pure module: synchronous, deterministic, no DOM, no pdf.js.
 *
 * The rules, in page points (the strokes of drawn-strokes.ts, every style together: filtering by style is the
 * caller's, who may hand in a DrawnStrokes of the walls' pens only):
 *
 * 1. A planar graph of the strokes round the click. No drawn segment ever moves: a junction across a gap is a short
 *    stroke added, a connector. The segments meeting a square window round the click (widened by a margin, rule 3) are
 *    taken, each within that widened window (a range of its parameter: its points are computed from the drawn ends,
 *    the same whatever the window). Zero-length segments (under 2 × `mergePt`) are dropped.
 *    - Ends within `mergePt` (0.01 pt: CAD exports round to the hundredth) are shared: the two segments are adjacent,
 *      and no junction is looked for between them (a curve flattened into chords stays a curve).
 *    - A free end (a drawn end that shares no end and lies on no body) gets a connector to the nearest body within its
 *      reach — `junctionPt` plus half that body's stroke width, as drawn-run.ts's reach: a wall stopping a hair short
 *      of, or at the edge of, the wall it meets — unless its own segment already meets that body (crosses it, or ends
 *      on it) within a connector's length of the end: an overshoot needs nothing. A T: along the end's own axis to the
 *      body when that point lies within the reach (the wall continues straight), else to the foot on the body.
 *    - When the foot lies within `junctionPt` of the body's end and that end is free too, it is a corner across a
 *      micro-gap: each end is extended along its own axis to the crossing of the two axes, when the walls are 11.5° or
 *      more from parallel and that crossing lies within `junctionPt` plus the larger reach of both ends (two connectors
 *      collinear with their walls: once collinear vertices are dropped, the corner is neat); else one connector joins
 *      the two ends. A connector is at most `junctionPt` + the reach, 4 pt with the widest pen counted (6 pt).
 *    - Then the exact arrangement of the segments and the connectors together, `mergePt` its only tolerance: every
 *      crossing is a vertex (a connector may cross a third stroke), every end on a body (within `mergePt`) is a vertex
 *      on it, and all vertices within `mergePt` of each other, step by step, are one (a spatial hash over every
 *      vertex), where its surest member says: a drawn end, a crossing, a connector's end, by kind then place. A vertex
 *      whose members spread further than `knotPt` from its first is a knot of strokes: too dense. A connector never triggers another junction.
 *      The same piece drawn twice is one edge. The outline follows the strokes' axes (not a thick stroke's inner edge).
 *    `junctionPt` is 0.5 pt (0.18 mm of paper): with a 1.4 pt stroke the reach is 1.2 pt, 4 cm on site at 1/100,
 *    where the narrowest door opening is 0.6 m (17 pt). A larger gap is not bridged.
 * 2. The zone: the face of that subdivision the click lies in, by its outer boundary. For each connected component of
 *    the graph, the edge nearest the click bounds the component's face round the click on the click's side (nothing of
 *    that component lies between them); its boundary is walked (at each vertex, the next edge clockwise from the one
 *    arrived by, edges sorted by angle), and the closed walk is split at its repeated vertices into simple loops: the
 *    loop that winds positively and holds the click is the face's outer boundary; the others are islands touching it at
 *    one vertex, bridges and dead-end stubs (two-vertex loops), dropped. A component whose walk holds no such loop does
 *    not enclose the click (furniture, a column, a symbol beside it): it is set aside and the next component, by its
 *    distance, is walked. The loops of the components that enclose the click are nested, the nearer inside the
 *    farther: the first found is the smallest zone. Islands inside it are not subtracted: a floor's area includes what
 *    stands on it. A click inside an island returns the island. A click at distance 0 of an edge (on a wall, on a
 *    corner) is refused, the same way every time: which side was meant is not known.
 * 3. A window large enough. The window W starts at `firstWindowPt` on each side of the click and grows (doubling, or
 *    at once to the zone found) until the zone found lies wholly inside it, or W covers the page. The segments are
 *    taken within W widened by 3 connectors' lengths plus 2 × `knotPt` (12.5 pt). Why a zone wholly inside W is the
 *    one the whole page gives: an edge meeting W is a piece of a segment meeting W (taken) or of a connector meeting
 *    W, whose free end lies within a connector's length of W. A free end's connectors depend on the strokes within a
 *    connector's length of it (the bodies in its reach, whether their ends there are free, where its segment meets
 *    them), and a corner's second connector, on the end's partner within that length again: everything that decides
 *    an edge meeting W lies within 3 connectors' lengths of W, taken whole there; a vertex's members lie within
 *    2 × `knotPt` of each other. So the graph meets W exactly as the page's does: the same edges, the same vertices; a face whose
 *    boundary lies inside W, around the click, is the page's face. A segment beyond the widened window may change a
 *    far end's junction or connector, outside W only. Adding a stroke can take an end's junction (a nearer body, an
 *    end now shared), so a zone is not always cut further by more drawing: the window is grown, never trusted early.
 *    A micro-face (rule 4) is decided from what lies inside W only, and looked for again in a larger W when its
 *    component leaves W. Once W covers the page, only strokes off the page are left out, which a zone leaving the page
 *    would need: such a zone is refused. Tested by a differential over seeded layouts (micro-gaps, overshoots, thick
 *    pens, walls drawn twice a hair apart): the default first window and one larger than the page answer alike.
 * 4. Refused:
 *    - nothing encloses the click once W covers the page (outside every room, a wall missing), or no page or strokes to read: `noZone`; a click off the page: `outsidePage`;
 *    - a zone leaving the page by more than float noise (a room drawn across the crop): `beyondPage`;
 *    - a zone over `maxPageShare` of the page: the sheet's frame, or the margin between a plan and its frame: `tooLarge`;
 *    - a face under `minAreaPt2` (a symbol, a sliver between two lines): when its component is a small free-standing
 *      drawing (its box within `symbolBoxPt`, wholly inside W), it is set aside and the zone round it is taken;
 *      otherwise (attached to the walls: setting it aside could open a room) `tooSmall`;
 *    - past the work budget (DRAWN_SURFACE_LIMITS.work), or past a size bound of its arrays, or a knot: `tooDense`;
 *    - an outline that cannot be kept under PLAN_TRACE_LIMITS.points within `areaBudget`, past the work budget while
 *      simplified or checked, or crossing or touching itself once kept (planTraceShapeProblem): `tooDetailed`;
 *    - a face crossed by a stroke away from its vertices (the graph cuts every crossing, so this never holds; it is
 *      checked anyway): `tooDetailed`. This check is made on the face as walked, before rule 5 simplifies it, never on
 *      the outline kept;
 *    - a click that the kept outline no longer holds (within a simplification's tolerance of it): `onStroke`;
 *    - strokes read on a page of another size than the one given (by more than half a point): `pageMismatch`.
 * 5. The outline kept: collinear vertices dropped (drawn-run.ts's withoutCollinear, 0.01 pt); past
 *    PLAN_TRACE_LIMITS.points, simplified (Ramer–Douglas–Peucker on the ring, at the smallest tolerance that fits,
 *    doubling from 0.05 pt up to `maxSimplifyPt`), its area within `areaBudget` (1 %) of the drawn outline's, else
 *    refused. Every removed vertex lies within the tolerance of the kept outline, so the area moves by at most
 *    tolerance × perimeter; the budget is checked on the figures themselves. The outline returned is never checked
 *    against the strokes again (rule 4's stroke check is the face's): a chord may cut the end of a stroke that met a
 *    removed vertex, within the tolerance. Each collinear vertex dropped lies within 0.01 pt of the edge kept in its
 *    place (drawn-run.ts's sleeve), so an outline of PLAN_TRACE_LIMITS.points or fewer once they are dropped, never
 *    simplified, keeps the face's check within those 0.01 pt. Normalised to [0, 1] (only float noise clamped), from
 *    its topmost then leftmost vertex, clockwise as seen on the page, the first point not repeated;
 *    planTraceShapeProblem holds.
 *
 * Bounded: one budget of work for the whole call, every round together, in units of 1.5 to 3 ns (WORK weighs each
 * kind of inner work), so a refusal is the same on every machine. Some inner loops are quadratic in what one cell, one
 * hash bucket or one outline holds; all are counted, and the budget stops them. Not counted: one pass over the page's
 * Float32Array per call (about 1 ms for 400,000 segments) and, per round of growth, one comparison per segment.
 * Measured in Node on the Mac mini (M5 Pro), warm (best of three), a proxy for a tablet 2 to 3 times slower: a room of
 * an ordinary plan 0.3 ms; a room of a fictional dense A0 sheet of 342,000 strokes 3.5 ms; a hall of 640 × 480 pt on a
 * plan of 85,000 strokes (300 short strokes in each room) 34 ms. Refused at the budget (16 million units) in at most
 * about 50 ms: 400,000 random strokes of mixed pens 40 ms, 7,900 full-width lines 0.3 pt apart 26 to 32 ms, 11,500
 * diagonals across the sheet 29 ms, 6,000 lines through one point 20 to 47 ms, a zigzag room of 15,000 segments
 * 20 to 25 ms. The first call of a fresh process, before the engine has compiled this code, takes up to about 60 ms.
 *
 * Not handled: an open room (a door, a wall missing) is not refused as such: its zone leaks through the opening into
 * whatever closed zone lies beyond it — the next room, a flat, a viewport's frame — returned when under
 * `maxPageShare` of the page (the preview shows it), refused otherwise; no heuristic tells an opening from a wall's fin
 * or a counter standing in a sound room. So does a gap within the reach at an end that is not free (a polyline's
 * corner, a partition of two lines closed by caps, an end a speck touches): only free ends get a connector, lest a
 * curve's chords be joined across it. A gap wider than the reach is not bridged (the estimator closes it by hand); a
 * room closed only by a filled shape, a hatch's boundary or text (fills and glyphs are no strokes); hatching or
 * dimension lines across a room (they cut it into strips: the zone is a strip, or refused as too small); clip paths
 * (drawn-strokes.ts does not apply them); strokes of hidden layers (already absent); curves (flattened into chords by
 * drawn-strokes.ts); filtering by style or layer (Wave 2's); a door's leaf and swing drawn across its opening (the
 * swing's arc closes the room: the zone reaches the arc); a large hall on the densest of pages (refused as too dense).
 * A click in an open area of a dense page reads as too dense, not as open: the search cannot tell an open room from
 * one closed far away without reading that far.
 */

export const DRAWN_SURFACE_RULES = {
  /** Gap a free end may jump to a wall's body, plus half its stroke: 0.18 mm of paper; with a 1.4 pt stroke, 1.2 pt, a seventh of the narrowest door (0.6 m) at 1/200. */
  junctionPt: 0.5,
  /** Points this close are one vertex, and an end this close to a body lies on it: CAD exports round to the hundredth. */
  mergePt: 0.01,
  /** A vertex merged step by step (each point within `mergePt` of the next) whose members spread further than this from its first is a knot of strokes, not a point: too dense. */
  knotPt: 0.25,
  /** Half a stroke's width counted in its reach, at most: a stroke wider than 6 pt (2 mm) is a highlight or a poché, not a line to meet. */
  maxHalfWidthPt: 3,
  /** A face under this (about 2.5 × 2.5 mm of paper; 0.06 m² at 1/100) is a symbol or a sliver, not a room: a shaft or a shower is several times it. */
  minAreaPt2: 50,
  /** A free-standing drawing within this box (8.5 mm of paper) is a symbol: a socket, a light, a section mark. */
  symbolBoxPt: 24,
  /** A zone over this share of the page is the sheet's: a frame 20 mm inside an A4 still covers 63 % of it; a room drawn alone on a detail sheet stays under. */
  maxPageShare: 0.5,
  /** Half the side of the first window round the click: 34 mm of paper, a small room at 1/100. */
  firstWindowPt: 48,
  /** Side of the grid's cells, at least (wider when the window is large: at most 512 cells a side). */
  gridCellPt: 8,
  /** What simplifying a detailed outline may change of its area: 1 %, half what a surface is checked within on site. */
  areaBudget: 0.01,
  /** The largest tolerance simplification may use: about half a millimetre of paper, under a wall's thickness at 1/100. */
  maxSimplifyPt: 1.6,
} as const;

export const DRAWN_SURFACE_LIMITS = {
  /** Units of inner work in one call, every round together (WORK below weighs each kind); past it, too dense (too detailed while simplifying). */
  work: 16_000_000,
  /** Segments taken round the click in one round: sizes the arrays. */
  localSegments: 30_000,
  /** Cuts (crossings, ends on a body), candidate junctions and connectors of one round: sizes the arrays (the edges are at most the strokes and the cuts). */
  cuts: 200_000,
  /** Rounds of growth of the window: from 48 pt, doubling, an A0 sheet is covered from its corner in 8. */
  rounds: 16,
} as const;

export const DRAWN_SURFACE_REFUSALS = {
  noZone: "Aucune zone fermée trouvée autour de ce point : cliquez à l’intérieur d’une pièce dont les murs se rejoignent, ou tracez son contour à la main.",
  tooLarge: "Zone trop grande ou non fermée : la pièce est sans doute ouverte (une porte, un mur manquant). Tracez son contour à la main.",
  tooSmall: "Zone trop petite pour être une surface : cliquez au milieu de la pièce, ou tracez son contour à la main.",
  tooDense: "Plan trop chargé autour de ce point pour trouver la zone d’un clic : tracez son contour à la main.",
  tooDetailed: "Contour trop détaillé ou trop enchevêtré pour être gardé : tracez-le à la main.",
  onStroke: "Ce point est sur un trait du plan : cliquez franchement à l’intérieur de la zone.",
  outsidePage: "Ce point est hors de la page : cliquez à l’intérieur d’une pièce du plan.",
  beyondPage: "La zone sort de la page : tracez son contour à la main.",
  pageMismatch: "Les traits lus ne correspondent pas à cette page : rechargez le plan, puis cliquez de nouveau.",
} as const;

export type DrawnSurfaceRules = { [K in keyof typeof DRAWN_SURFACE_RULES]: number };
export type DrawnSurfaceLimits = { [K in keyof typeof DRAWN_SURFACE_LIMITS]: number };
/** Overrides of the rules and budgets (the tests use small budgets). */
export type DrawnSurfaceOptions = { rules?: Partial<DrawnSurfaceRules>; limits?: Partial<DrawnSurfaceLimits> };

export type DrawnSurfaceResult =
  | { ok: true; shape: { kind: "surface"; points: PlanTracePoint[] }; areaPt2: number; vertexCount: number }
  | { ok: false; reason: string };

/**
 * What a unit of each kind of inner work weighs against DRAWN_SURFACE_LIMITS.work, so that a unit takes about the same
 * time whatever the kind (fitted on measurements: 1.5 to 3 ns in Node on the Mac mini).
 */
const WORK = {
  /** A segment past the page scan's box test: its exact test against the window. */
  segment: 20,
  /** A cell of a grid filled or visited. */
  cell: 2,
  /** An entry of a cell read. */
  entry: 1,
  /** A pair of strokes compared. */
  pair: 8,
  /** A cut (an end on a body) or a candidate junction recorded. */
  cut: 24,
  /** A crossing recorded: a vertex and a cut of each stroke. */
  crossing: 30,
  /** A connector added. */
  connector: 100,
  /** A comparison while sorting a stroke's cuts or a vertex's edges. */
  sort: 2,
  /** A vertex hashed, and each other vertex it is compared with. */
  vertex: 75,
  near: 3,
  /** An edge built, sorted and looked at for the click. */
  edge: 8,
  /** A step along a face's boundary, or of the search round a micro-face. */
  step: 6,
  /** A distance evaluated while simplifying. */
  simplify: 7,
  /** A pair of edges of the kept outline checked for a crossing (planTraceShapeProblem). */
  outlinePair: 3,
} as const;

type Box = { x0: number; y0: number; x1: number; y1: number };
type Work = { left: number };

const DENSE = "dense" as const;
/** A click this close to an edge (page points) is on it. */
const ON_STROKE_PT = 1e-9;
/** Float noise on a normalised coordinate: an outline further out of [0, 1] leaves the page. */
const PAGE_NOISE = 1e-9;
/** How far the page size handed in may differ from the one the strokes were read at (rounding of a viewport). */
const PAGE_SIZE_SLACK_PT = 0.5;

const refuse = (key: keyof typeof DRAWN_SURFACE_REFUSALS): DrawnSurfaceResult => ({ ok: false, reason: DRAWN_SURFACE_REFUSALS[key] });
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
const spend = (work: Work, units: number) => (work.left -= units) < 0;

/**
 * The closed zone of the drawing under a click: `point` normalised on the visible page of `size` points, `strokes` the
 * page's printed segments. A surface tracé's shape with its area in square page points, or the sentence that says why
 * not. Never throws on its input.
 */
export function drawnSurfaceAt(point: PlanTracePoint, size: PlanPageSize, strokes: DrawnStrokes, options: DrawnSurfaceOptions = {}): DrawnSurfaceResult {
  const rules: DrawnSurfaceRules = { ...DRAWN_SURFACE_RULES, ...options.rules };
  const limits: DrawnSurfaceLimits = { ...DRAWN_SURFACE_LIMITS, ...options.limits };
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) {
    return refuse("outsidePage");
  }
  if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height) || !(size.width > 0) || !(size.height > 0)) return refuse("noZone");
  if (!strokes || typeof strokes !== "object") return refuse("noZone");
  const read = strokes.pageSize;
  if (!read || !(Math.abs(read.width - size.width) <= PAGE_SIZE_SLACK_PT) || !(Math.abs(read.height - size.height) <= PAGE_SIZE_SLACK_PT)) {
    return refuse("pageMismatch");
  }
  const xy = strokes.segments;
  const count = xy && typeof xy.length === "number" && Number.isFinite(strokes.count) ? Math.max(0, Math.min(Math.floor(strokes.count), Math.floor(xy.length / 4))) : 0;
  if (count === 0) return refuse("noZone");
  const click = toPagePoint(point, size);
  const work: Work = { left: limits.work };
  // The longest connector (rule 1), and how far beyond the window a segment is taken (rule 3).
  const connectorPt = 2 * rules.junctionPt + rules.maxHalfWidthPt;
  const margin = 3 * connectorPt + 2 * rules.knotPt;
  // The page scan: each segment's box, as its distance from the click along x or y (the larger), once per call.
  const boxGap = new Float64Array(count);
  for (let i = 0; i < count; i += 1) {
    const ax = xy[4 * i], ay = xy[4 * i + 1], bx = xy[4 * i + 2], by = xy[4 * i + 3];
    const gx = Math.max(Math.min(ax, bx) - click.x, click.x - Math.max(ax, bx), 0);
    const gy = Math.max(Math.min(ay, by) - click.y, click.y - Math.max(ay, by), 0);
    // A segment with a coordinate that is no number is never taken.
    boxGap[i] = Number.isFinite(ax + ay + bx + by) ? Math.max(gx, gy) : Infinity;
  }
  const page: PageInput = { xy, count, boxGap, reach: reachOf(strokes, count, rules) };
  let half = rules.firstWindowPt;
  for (let round = 0; round < limits.rounds; round += 1) {
    const window: Box = { x0: click.x - half, y0: click.y - half, x1: click.x + half, y1: click.y + half };
    const covers = window.x0 <= 0 && window.y0 <= 0 && window.x1 >= size.width && window.y1 >= size.height;
    const graph = planarGraph(page, click, half + margin, rules, limits, work);
    if (graph === DENSE) return refuse("tooDense");
    const face: Face = graph ? faceAround(graph, click, window, covers, rules, work) : { kind: "none" };
    if (face.kind === "loop" && graph) return zoneKept(graph, face, click, size, rules, work);
    switch (face.kind) {
      case "onStroke":
      case "tooSmall":
        return refuse(face.kind);
      case "dense":
        return refuse("tooDense");
      case "none":
        if (covers) return refuse("noZone");
        half *= 2;
        continue;
      case "grow":
        // Doubled, or at once to the zone found and a first window beyond it.
        half = Math.max(2 * half, Math.max(click.x - face.box.x0, face.box.x1 - click.x, click.y - face.box.y0, face.box.y1 - click.y) + rules.firstWindowPt);
        continue;
    }
  }
  return refuse("tooDense");
}

type PageInput = { xy: ArrayLike<number>; count: number; boxGap: Float64Array; reach: (i: number) => number };

/** Each segment's reach (rule 1), from its style's width; a missing style reads as a hairline. */
function reachOf(strokes: DrawnStrokes, count: number, rules: DrawnSurfaceRules) {
  const styles = Array.isArray(strokes.styles) ? strokes.styles : [];
  const styleOf = strokes.styleOf && typeof strokes.styleOf.length === "number" ? strokes.styleOf : null;
  return (i: number) => {
    const style = styleOf && i < styleOf.length && i < count ? styles[styleOf[i]] : undefined;
    const width = style && typeof style.width === "number" && Number.isFinite(style.width) && style.width > 0 ? style.width : 0;
    return rules.junctionPt + Math.min(rules.maxHalfWidthPt, width / 2);
  };
}

/** The part of a segment inside a box, as its parameter's range [from, to]; null when it misses the box (Liang–Barsky). */
function clipToBox(ax: number, ay: number, bx: number, by: number, x0: number, y0: number, x1: number, y1: number): [number, number] | null {
  let from = 0, to = 1;
  const dx = bx - ax, dy = by - ay;
  const side = (p: number, q: number) => {
    if (p === 0) return q >= 0;
    if (p < 0) from = Math.max(from, q / p);
    else to = Math.min(to, q / p);
    return true;
  };
  if (!side(-dx, ax - x0) || !side(dx, x1 - ax) || !side(-dy, ay - y0) || !side(dy, y1 - ay)) return null;
  return from <= to ? [from, to] : null;
}

function find(parent: Int32Array, item: number) {
  let at = item;
  while (parent[at] !== at) {
    parent[at] = parent[parent[at]];
    at = parent[at];
  }
  return at;
}

function join(parent: Int32Array, a: number, b: number) {
  const ra = find(parent, a), rb = find(parent, b);
  if (ra < rb) parent[rb] = ra;
  else if (rb < ra) parent[ra] = rb;
}

/** A square grid over a box, and the cells along a segment (widened by a margin), written into a buffer. */
type Grid = { x0: number; y0: number; cell: number; columns: number; rows: number; buffer: Int32Array };

function gridOver(x0: number, y0: number, x1: number, y1: number, cellAtLeast: number): Grid {
  const cell = Math.max(cellAtLeast, (x1 - x0) / 512, (y1 - y0) / 512);
  const columns = Math.floor((x1 - x0) / cell) + 1, rows = Math.floor((y1 - y0) / cell) + 1;
  return { x0, y0, cell, columns, rows, buffer: new Int32Array(64) };
}

/** The cells a segment crosses, widened by a margin: in each column, the rows between its heights at the column's edges. Returns their count, in grid.buffer. */
function cellsAlong(grid: Grid, ax: number, ay: number, bx: number, by: number, margin: number) {
  const { x0, y0, cell, columns, rows } = grid;
  const column = (x: number) => Math.min(columns - 1, Math.max(0, Math.floor((x - x0) / cell)));
  const row = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor((y - y0) / cell)));
  const minX = Math.min(ax, bx), maxX = Math.max(ax, bx), dx = bx - ax, dy = by - ay;
  let count = 0;
  for (let c = column(minX - margin), last = column(maxX + margin); c <= last; c += 1) {
    const left = Math.max(minX, x0 + c * cell - margin), right = Math.min(maxX, x0 + (c + 1) * cell + margin);
    const ya = dx === 0 ? ay : ay + ((left - ax) / dx) * dy;
    const yb = dx === 0 ? by : ay + ((right - ax) / dx) * dy;
    const r0 = row(Math.min(ya, yb) - margin), r1 = row(Math.max(ya, yb) + margin);
    if (count + r1 - r0 + 1 > grid.buffer.length) {
      const larger = new Int32Array(2 * (count + r1 - r0 + 1));
      larger.set(grid.buffer.subarray(0, count));
      grid.buffer = larger;
    }
    for (let r = r0; r <= r1; r += 1) grid.buffer[count++] = r * columns + c;
  }
  return count;
}

/** A CSR index of strokes [first, last) in the cells along them (their ends' records 2k, 2k + 1): offsets per cell, then the strokes less `first`. Null past the work budget. */
function indexAlong(grid: Grid, first: number, last: number, endX: Float64Array, endY: Float64Array, margin: number, work: Work): { offsets: Int32Array; entries: Int32Array } | null {
  const cells = grid.columns * grid.rows;
  const offsets = new Int32Array(cells + 1);
  for (let k = first; k < last; k += 1) {
    const count = cellsAlong(grid, endX[2 * k], endY[2 * k], endX[2 * k + 1], endY[2 * k + 1], margin);
    if (spend(work, 2 * count * WORK.cell)) return null;
    for (let q = 0; q < count; q += 1) offsets[grid.buffer[q] + 1] += 1;
  }
  for (let at = 0; at < cells; at += 1) offsets[at + 1] += offsets[at];
  const entries = new Int32Array(offsets[cells]);
  const fill = offsets.slice(0, cells);
  for (let k = first; k < last; k += 1) {
    const count = cellsAlong(grid, endX[2 * k], endY[2 * k], endX[2 * k + 1], endY[2 * k + 1], margin);
    for (let q = 0; q < count; q += 1) entries[fill[grid.buffer[q]]++] = k - first;
  }
  return { offsets, entries };
}

/** murmur3's finaliser: every bit of a number reaches the low bits a table's slot is taken from, so that no lattice of coordinates shares a slot. */
const mix = (h: number) => {
  const a = Math.imul(h ^ (h >>> 16), 0x85ebca6b), b = Math.imul(a ^ (a >>> 13), 0xc2b2ae35);
  return b ^ (b >>> 16);
};

/** A set of undirected edges (u, v), u < v, in the order first added (the same piece drawn twice is one edge). Each slot passed over is a unit of work: past the budget an edge is left out, and the caller refuses. */
function edgeSet(capacity: number, work: Work) {
  const size = 2 ** Math.ceil(Math.log2(2 * capacity + 2));
  const tableU = new Int32Array(size).fill(-1), tableV = new Int32Array(size);
  const set = { u: new Int32Array(capacity), v: new Int32Array(capacity), count: 0, add };
  function add(a: number, b: number) {
    const u = Math.min(a, b), v = Math.max(a, b);
    let slot = mix(Math.imul(u, 0x9e3779b1) ^ mix(v)) & (size - 1);
    while (tableU[slot] >= 0) {
      if ((tableU[slot] === u && tableV[slot] === v) || --work.left < 0) return;
      slot = (slot + 1) & (size - 1);
    }
    tableU[slot] = u; tableV[slot] = v;
    set.u[set.count] = u; set.v[set.count] = v;
    set.count += 1;
  }
  return set;
}

/** Sorts items[from, to) in place: an insertion sort for the few items a vertex or a segment usually has. */
function sortRange(items: Int32Array, from: number, to: number, compare: (a: number, b: number) => number) {
  if (to - from > 16) {
    items.set(Array.from(items.subarray(from, to)).sort(compare), from);
    return;
  }
  for (let i = from + 1; i < to; i += 1) {
    const item = items[i];
    let j = i - 1;
    while (j >= from && compare(items[j], item) > 0) {
      items[j + 1] = items[j];
      j -= 1;
    }
    items[j + 1] = item;
  }
}

/** The planar graph round the click: vertices, and half-edges grouped by origin, sorted by angle (CSR); with the strokes it was cut from. */
type Graph = {
  x: Float64Array;
  y: Float64Array;
  /** Half-edges leaving vertex v: [offsets[v], offsets[v + 1]). */
  offsets: Int32Array;
  from: Int32Array;
  to: Int32Array;
  /** The position of the same edge walked the other way. */
  twin: Int32Array;
  angle: Float64Array;
  component: Int32Array;
  /** x0, y0, x1, y1 of each component. */
  boxes: Float64Array;
  components: number;
  /** Whether a component holds a cycle at all: one that does not (a tree) encloses nothing and is not walked. */
  closes: Uint8Array;
  /** Scratch for splitting a walk into loops: a vertex's place on the stack, or -1. */
  mark: Int32Array;
  /** The strokes cut (drawn segments within the window, then connectors) by their ends' records 2k, 2k + 1, and their grids. */
  strokes: { endX: Float64Array; endY: Float64Array; count: number };
  grid: Grid;
  indexes: Array<{ offsets: Int32Array; entries: Int32Array; base: number }>;
};

/** Record kinds, by how surely a record says where its vertex is: a drawn end, a crossing, a connector's end, a window's cut. */
const DRAWN_END = 0, CROSSING = 1, CONNECTOR_END = 2, WINDOW_END = 3;

const orient = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** The planar graph of the strokes meeting the window round the click widened to `reachOut`, under rule 1 of the module comment. */
function planarGraph(page: PageInput, click: PlanPagePoint, reachOut: number, rules: DrawnSurfaceRules, limits: DrawnSurfaceLimits, work: Work): Graph | typeof DENSE | null {
  const { junctionPt, mergePt } = rules;
  const merge2 = mergePt * mergePt;
  const { xy } = page;
  const wx0 = click.x - reachOut, wy0 = click.y - reachOut, wx1 = click.x + reachOut, wy1 = click.y + reachOut;

  // Drawn segments meeting the widened window, each kept within it as a range of its parameter: its geometry stays the
  // drawn one, so that every point computed from it is the same whatever the window.
  const taken: number[] = [], takenLo: number[] = [], takenHi: number[] = [];
  for (let i = 0; i < page.count; i += 1) {
    if (page.boxGap[i] > reachOut) continue;
    if (spend(work, WORK.segment)) return DENSE;
    const ax = xy[4 * i], ay = xy[4 * i + 1], bx = xy[4 * i + 2], by = xy[4 * i + 3];
    if (!(Math.hypot(bx - ax, by - ay) > 2 * mergePt)) continue;
    const range = clipToBox(ax, ay, bx, by, wx0, wy0, wx1, wy1);
    if (!range) continue;
    if (taken.length >= limits.localSegments) return DENSE;
    taken.push(i);
    takenLo.push(range[0]);
    takenHi.push(range[1]);
  }
  const n = taken.length;
  if (n === 0) return null;
  let total = n;
  let ax = new Float64Array(n), ay = new Float64Array(n), bx = new Float64Array(n), by = new Float64Array(n);
  let lo = Float64Array.from(takenLo), hi = Float64Array.from(takenHi);
  const len = new Float64Array(n), reach = new Float64Array(n);
  let maxReach = junctionPt;
  for (let k = 0; k < n; k += 1) {
    const i = taken[k];
    ax[k] = xy[4 * i]; ay[k] = xy[4 * i + 1]; bx[k] = xy[4 * i + 2]; by[k] = xy[4 * i + 3];
    len[k] = Math.hypot(bx[k] - ax[k], by[k] - ay[k]);
    reach[k] = page.reach(i);
    maxReach = Math.max(maxReach, reach[k]);
  }
  /** The point at parameter t of stroke k: its drawn end at 0 and 1, exactly. */
  const pointX = (k: number, t: number) => (t === 1 ? bx[k] : ax[k] + t * (bx[k] - ax[k]));
  const pointY = (k: number, t: number) => (t === 1 ? by[k] : ay[k] + t * (by[k] - ay[k]));
  // The ends of the drawn segments within the window: record 2k + e. A drawn end is « real »; a window's cut is not.
  let endX = new Float64Array(2 * n), endY = new Float64Array(2 * n);
  const real = new Uint8Array(2 * n);
  for (let k = 0; k < n; k += 1) {
    endX[2 * k] = pointX(k, lo[k]); endY[2 * k] = pointY(k, lo[k]); real[2 * k] = lo[k] === 0 ? 1 : 0;
    endX[2 * k + 1] = pointX(k, hi[k]); endY[2 * k + 1] = pointY(k, hi[k]); real[2 * k + 1] = hi[k] === 1 ? 1 : 0;
  }
  // Each stroke's box within the window: x0, y0, x1, y1.
  let boxes = new Float64Array(4 * n);
  const boxOf = (k: number) => {
    boxes[4 * k] = Math.min(endX[2 * k], endX[2 * k + 1]); boxes[4 * k + 1] = Math.min(endY[2 * k], endY[2 * k + 1]);
    boxes[4 * k + 2] = Math.max(endX[2 * k], endX[2 * k + 1]); boxes[4 * k + 3] = Math.max(endY[2 * k], endY[2 * k + 1]);
  };
  for (let k = 0; k < n; k += 1) boxOf(k);

  const grid = gridOver(wx0, wy0, wx1, wy1, rules.gridCellPt);
  const segmentIndex = indexAlong(grid, 0, n, endX, endY, maxReach, work);
  if (!segmentIndex) return DENSE;

  // Cuts along strokes: (stroke, parameter, record). A record ≥ 0 is an end (2k + e); below, the crossing -1 - c.
  const cutK: number[] = [], cutT: number[] = [], cutRecord: number[] = [];
  const crossX: number[] = [], crossY: number[] = [];
  let overflow = false;
  const addCut = (k: number, t: number, record: number) => {
    work.left -= WORK.cut;
    if (cutK.length >= limits.cuts) overflow = true;
    else {
      cutK.push(k); cutT.push(t); cutRecord.push(record);
    }
  };
  /** The parameter of the point of stroke k (within its range) nearest (px, py), and the square of its distance. */
  let nearT = 0, nearD2 = 0;
  const nearest = (k: number, px: number, py: number) => {
    const dx = bx[k] - ax[k], dy = by[k] - ay[k], length2 = dx * dx + dy * dy;
    const t = Math.max(lo[k], Math.min(hi[k], ((px - ax[k]) * dx + (py - ay[k]) * dy) / length2));
    const ex = px - pointX(k, t), ey = py - pointY(k, t);
    nearT = t;
    nearD2 = ex * ex + ey * ey;
  };
  /** Whether an end (record) lies on stroke j's body (within `mergePt`): then a cut of j at that end. */
  const touches = (j: number, ex: number, ey: number, record: number) => {
    nearest(j, ex, ey);
    if (nearD2 > merge2) return false;
    addCut(j, nearT, record);
    return true;
  };
  /** Whether strokes i < j cross at a point of both bodies beyond `mergePt` of their ends: then a crossing, cut on both. */
  let crossTi = 0, crossTj = 0;
  const crosses = (i: number, j: number) => {
    const o1 = orient(ax[i], ay[i], bx[i], by[i], ax[j], ay[j]), o2 = orient(ax[i], ay[i], bx[i], by[i], bx[j], by[j]);
    if (!((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0))) return false;
    const o3 = orient(ax[j], ay[j], bx[j], by[j], ax[i], ay[i]), o4 = orient(ax[j], ay[j], bx[j], by[j], bx[i], by[i]);
    if (!((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return false;
    const ti = o3 / (o3 - o4), tj = o1 / (o1 - o2);
    [crossTi, crossTj] = [ti, tj];
    const li = Math.hypot(bx[i] - ax[i], by[i] - ay[i]), lj = Math.hypot(bx[j] - ax[j], by[j] - ay[j]);
    // A crossing within `mergePt` of an end is that end on the other's body: `touches` takes it.
    if ((ti - lo[i]) * li <= mergePt || (hi[i] - ti) * li <= mergePt || (tj - lo[j]) * lj <= mergePt || (hi[j] - tj) * lj <= mergePt) return false;
    work.left -= WORK.crossing;
    const c = crossX.length;
    crossX.push(pointX(i, ti));
    crossY.push(pointY(i, ti));
    addCut(i, ti, -1 - c);
    addCut(j, tj, -1 - c);
    return true;
  };
  const boxesApart = (i: number, j: number, r: number) => boxes[4 * i] - r > boxes[4 * j + 2] || boxes[4 * j] - r > boxes[4 * i + 2] ||
    boxes[4 * i + 1] - r > boxes[4 * j + 3] || boxes[4 * j + 1] - r > boxes[4 * i + 3];
  // Pairs of drawn segments: shared ends, ends on a body, crossings, and candidate junctions of the free ends.
  const shared = new Uint8Array(2 * n), touched = new Uint8Array(2 * n);
  const meetI: number[] = [], meetJ: number[] = [];
  const connectorPt = 2 * junctionPt + rules.maxHalfWidthPt;
  const candRecord: number[] = [], candSegment: number[] = [], candT: number[] = [], candDistance: number[] = [];
  const meetDrawn = (i: number, j: number) => {
    if (boxesApart(i, j, Math.max(reach[i], reach[j]))) return;
    // Ends within `mergePt` are one vertex: the two segments are adjacent, and no junction is looked for between them.
    let sharedHere = 0;
    for (let a = 0; a < 2; a += 1) {
      for (let b = 0; b < 2; b += 1) {
        const ra = 2 * i + a, rb = 2 * j + b;
        if (!real[ra] || !real[rb]) continue;
        const dx = endX[ra] - endX[rb], dy = endY[ra] - endY[rb];
        if (dx * dx + dy * dy > merge2) continue;
        shared[ra] = 1; shared[rb] = 1;
        sharedHere |= (1 << a) | (1 << (2 + b));
      }
    }
    // Where the two already meet, as parameters along each: an end on the other's body, a crossing.
    meetI.length = 0;
    meetJ.length = 0;
    for (let e = 0; e < 2; e += 1) {
      if (!(sharedHere & (1 << e)) && touches(j, endX[2 * i + e], endY[2 * i + e], 2 * i + e)) {
        touched[2 * i + e] = 1;
        meetI.push(e === 0 ? lo[i] : hi[i]);
        meetJ.push(nearT);
      }
      if (!(sharedHere & (1 << (2 + e))) && touches(i, endX[2 * j + e], endY[2 * j + e], 2 * j + e)) {
        touched[2 * j + e] = 1;
        meetJ.push(e === 0 ? lo[j] : hi[j]);
        meetI.push(nearT);
      }
    }
    if (crosses(i, j)) {
      meetI.push(crossTi);
      meetJ.push(crossTj);
    }
    if (sharedHere !== 0) return;
    for (const [k, other, met] of [[i, j, meetI], [j, i, meetJ]] as const) {
      for (let e = 0; e < 2; e += 1) {
        const record = 2 * k + e;
        if (!real[record]) continue;
        // A segment that already meets the other within a connector's length of this end (it overshoots it, or ends on
        // it) needs no junction there. Only that near: whether they meet further on is not the window's to know.
        if (met.some((t) => Math.abs(t - e) * len[k] <= connectorPt)) continue;
        nearest(other, endX[record], endY[record]);
        if (nearD2 > reach[other] * reach[other]) continue;
        if (candRecord.length >= limits.cuts) {
          overflow = true;
          return;
        }
        work.left -= WORK.cut;
        candRecord.push(record); candSegment.push(other); candT.push(nearT); candDistance.push(Math.sqrt(nearD2));
      }
    }
  };
  const seen = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i += 1) {
    const cells = cellsAlong(grid, endX[2 * i], endY[2 * i], endX[2 * i + 1], endY[2 * i + 1], 0);
    if (spend(work, cells * WORK.cell)) return DENSE;
    for (let q = 0; q < cells; q += 1) {
      const at = grid.buffer[q];
      const first: number = segmentIndex.offsets[at], last: number = segmentIndex.offsets[at + 1];
      let met = 0;
      for (let e: number = first; e < last; e += 1) {
        const j = segmentIndex.entries[e];
        if (j <= i || seen[j] === i) continue;
        seen[j] = i;
        met += 1;
        meetDrawn(i, j);
      }
      if (spend(work, (last - first) * WORK.entry + met * WORK.pair) || overflow) return DENSE;
    }
  }
  if (spend(work, 0)) return DENSE;

  // Connectors (rule 1): a free end (a drawn end that meets no other end and lies on no body) reaching the body of a
  // segment it does not meet yet is joined to the nearest one by a short stroke added; no drawn segment moves.
  const best = new Int32Array(2 * n).fill(-1);
  for (let c = 0; c < candRecord.length; c += 1) {
    const record = candRecord[c];
    if (shared[record] || touched[record]) continue;
    const b = best[record];
    if (b < 0 || candDistance[c] < candDistance[b] || (candDistance[c] === candDistance[b] && candSegment[c] < candSegment[b])) best[record] = c;
  }
  const free = (record: number) => real[record] === 1 && shared[record] === 0 && touched[record] === 0;
  /** The free end of the segment reached that the foot lies within `junctionPt` of: a corner across a micro-gap; or -1. */
  const cornerOf = (c: number) => {
    const j = candSegment[c], fx = pointX(j, candT[c]), fy = pointY(j, candT[c]);
    let chosen = -1, chosenD2 = junctionPt * junctionPt;
    for (let b = 0; b < 2; b += 1) {
      const record = 2 * j + b, dx = endX[record] - fx, dy = endY[record] - fy, d2 = dx * dx + dy * dy;
      if (free(record) && d2 <= chosenD2) [chosen, chosenD2] = [record, d2];
    }
    return chosen;
  };
  /** The direction a segment's end points to, away from its other end. */
  const outX = (record: number) => ((record & 1) === 1 ? 1 : -1) * (bx[record >> 1] - ax[record >> 1]);
  const outY = (record: number) => ((record & 1) === 1 ? 1 : -1) * (by[record >> 1] - ay[record >> 1]);
  const connectors: number[] = [];
  const connect = (record: number, x: number, y: number) => {
    const dx = x - endX[record], dy = y - endY[record];
    if (dx * dx + dy * dy <= merge2) return;
    work.left -= WORK.connector;
    if (connectors.length / 5 >= limits.cuts) overflow = true;
    else connectors.push(endX[record], endY[record], x, y, record);
  };
  /** Two free ends across a micro-gap: each extended along its own axis to the crossing of the two axes when it lies within their reach, else one connector between them. */
  const corner = (first: number, second: number) => {
    const p = first >> 1, q = second >> 1;
    const dpx = bx[p] - ax[p], dpy = by[p] - ay[p], dqx = bx[q] - ax[q], dqy = by[q] - ay[q];
    const cross = dpx * dqy - dpy * dqx;
    if (Math.abs(cross) >= 0.2 * len[p] * len[q]) {
      const u = ((ax[q] - ax[p]) * dqy - (ay[q] - ay[p]) * dqx) / cross;
      const cx = ax[p] + u * dpx, cy = ay[p] + u * dpy;
      const limit = junctionPt + Math.max(reach[p], reach[q]);
      const v = ((cx - ax[q]) * dqx + (cy - ay[q]) * dqy) / (len[q] * len[q]);
      const reaches = (record: number, along: number, k: number) => {
        const dx = cx - endX[record], dy = cy - endY[record];
        if (dx * dx + dy * dy > limit * limit) return false;
        // Behind the end, the crossing lies on its own segment's drawn part: nothing to add on that side.
        return dx * outX(record) + dy * outY(record) > 0 || (along >= lo[k] && along <= hi[k]);
      };
      if (reaches(first, u, p) && reaches(second, v, q)) {
        for (const record of [first, second]) {
          if ((cx - endX[record]) * outX(record) + (cy - endY[record]) * outY(record) > 0) connect(record, cx, cy);
        }
        return;
      }
    }
    connect(first, endX[second], endY[second]);
  };
  /** A free end reaching a body away from its ends: along its own axis to the body when that lies within the reach, else to the foot. */
  const tee = (record: number, j: number, t: number) => {
    const ex = endX[record], ey = endY[record], ox = outX(record), oy = outY(record);
    const djx = bx[j] - ax[j], djy = by[j] - ay[j];
    const denominator = ox * djy - oy * djx;
    if (denominator !== 0) {
      const s = ((ax[j] - ex) * djy - (ay[j] - ey) * djx) / denominator;
      const v = ((ax[j] - ex) * oy - (ay[j] - ey) * ox) / denominator;
      if (s > 0 && v >= lo[j] && v <= hi[j]) {
        const x = pointX(j, v), y = pointY(j, v);
        if ((x - ex) ** 2 + (y - ey) ** 2 <= reach[j] * reach[j]) {
          connect(record, x, y);
          return;
        }
      }
    }
    connect(record, pointX(j, t), pointY(j, t));
  };
  for (let record = 0; record < 2 * n; record += 1) {
    const c = best[record];
    if (c < 0) continue;
    if (work.left < 0) return DENSE;
    const other = cornerOf(c);
    if (other < 0) {
      tee(record, candSegment[c], candT[c]);
      continue;
    }
    // The same corner seen from its other end is made once, by the lower record.
    const back = best[other];
    if (back >= 0 && candSegment[back] === record >> 1 && cornerOf(back) === record && other < record) continue;
    corner(Math.min(record, other), Math.max(record, other));
  }
  if (overflow) return DENSE;

  // The connectors join the strokes, after the drawn segments.
  const m = connectors.length / 5;
  if (spend(work, 0)) return DENSE;
  if (m > 0) {
    total = n + m;
    const grow = (source: Float64Array, size = total) => {
      const larger = new Float64Array(size);
      larger.set(source);
      return larger;
    };
    [ax, ay, bx, by, lo, hi, endX, endY] = [grow(ax), grow(ay), grow(bx), grow(by), grow(lo), grow(hi), grow(endX, 2 * total), grow(endY, 2 * total)];
    boxes = grow(boxes, 4 * total);
    for (let q = 0; q < m; q += 1) {
      const k = n + q;
      ax[k] = connectors[5 * q]; ay[k] = connectors[5 * q + 1]; bx[k] = connectors[5 * q + 2]; by[k] = connectors[5 * q + 3];
      lo[k] = 0; hi[k] = 1;
      endX[2 * k] = ax[k]; endY[2 * k] = ay[k]; endX[2 * k + 1] = bx[k]; endY[2 * k + 1] = by[k];
      boxOf(k);
    }
  }
  /** Ends on bodies and crossings between two strokes, no junction looked for: what a connector meets. */
  const meetExact = (i: number, j: number) => {
    if (boxesApart(i, j, mergePt)) return;
    for (let e = 0; e < 2; e += 1) {
      touches(j, endX[2 * i + e], endY[2 * i + e], 2 * i + e);
      touches(i, endX[2 * j + e], endY[2 * j + e], 2 * j + e);
    }
    crosses(i, j);
  };
  const indexes = [{ ...segmentIndex, base: 0 }];
  if (m > 0) {
    const connectorIndex = indexAlong(grid, n, total, endX, endY, mergePt, work);
    if (!connectorIndex) return DENSE;
    indexes.push({ ...connectorIndex, base: n });
    const stamp = new Int32Array(total).fill(-1);
    for (let k = n; k < total; k += 1) {
      const cells = cellsAlong(grid, ax[k], ay[k], bx[k], by[k], 0);
      if (spend(work, cells * WORK.cell)) return DENSE;
      for (let q = 0; q < cells; q += 1) {
        const at = grid.buffer[q];
        let read = 0, met = 0;
        for (const index of indexes) {
          for (let e = index.offsets[at]; e < index.offsets[at + 1]; e += 1) {
            const j = index.base + index.entries[e];
            read += 1;
            if (j === k || stamp[j] === k || (j >= n && j < k)) continue;
            stamp[j] = k;
            met += 1;
            if (j < k) meetExact(j, k);
            else meetExact(k, j);
          }
        }
        if (spend(work, read * WORK.entry + met * WORK.pair) || overflow) return DENSE;
      }
    }
  }
  if (overflow) return DENSE;

  // Vertices: every record (ends, crossings), and all records within `mergePt` of each other are one (a spatial hash).
  const crossings = crossX.length;
  const records = 2 * total + crossings;
  if (spend(work, records * WORK.vertex)) return DENSE;
  const recordOf = (reference: number) => (reference >= 0 ? reference : 2 * total + (-1 - reference));
  const rx = new Float64Array(records), ry = new Float64Array(records), kind = new Uint8Array(records).fill(CROSSING);
  rx.set(endX);
  ry.set(endY);
  rx.set(crossX, 2 * total);
  ry.set(crossY, 2 * total);
  for (let record = 0; record < 2 * total; record += 1) {
    kind[record] = record < 2 * n ? (real[record] ? DRAWN_END : WINDOW_END) : (record & 1 ? CONNECTOR_END : DRAWN_END);
  }
  const parent = new Int32Array(records);
  for (let r = 0; r < records; r += 1) parent[r] = r;
  const tableSize = 2 ** Math.ceil(Math.log2(2 * records + 2));
  const slotX = new Float64Array(tableSize), slotY = new Float64Array(tableSize), slotHead = new Int32Array(tableSize).fill(-1);
  const nextInCell = new Int32Array(records).fill(-1);
  // Each slot passed over is a unit of work: past the budget the slot answered is any, and the check below refuses.
  const slotOf = (cx: number, cy: number) => {
    let slot = mix(Math.imul(cx | 0, 0x9e3779b1) ^ mix(cy | 0)) & (tableSize - 1);
    while (slotHead[slot] >= 0 && (slotX[slot] !== cx || slotY[slot] !== cy) && --work.left >= 0) slot = (slot + 1) & (tableSize - 1);
    return slot;
  };
  for (let r = 0; r < records; r += 1) {
    // Cells of twice `mergePt`: a point within it of this one lies in this cell or the three toward its nearest corner.
    const fx = rx[r] / (2 * mergePt), fy = ry[r] / (2 * mergePt), cx = Math.floor(fx), cy = Math.floor(fy);
    const sx = fx - cx < 0.5 ? -1 : 1, sy = fy - cy < 0.5 ? -1 : 1;
    let compared = 0;
    for (let dx = 0; dx !== 2 * sx; dx += sx) {
      for (let dy = 0; dy !== 2 * sy; dy += sy) {
        for (let q = slotHead[slotOf(cx + dx, cy + dy)]; q >= 0; q = nextInCell[q]) {
          compared += 1;
          const ex = rx[q] - rx[r], ey = ry[q] - ry[r];
          if (ex * ex + ey * ey <= merge2) join(parent, q, r);
        }
      }
    }
    if (spend(work, compared * WORK.near)) return DENSE;
    const slot = slotOf(cx, cy);
    if (work.left < 0) return DENSE;
    slotX[slot] = cx; slotY[slot] = cy;
    nextInCell[r] = slotHead[slot]; slotHead[slot] = r;
  }
  // One vertex per set, where its surest member says (by kind, then leftmost, then topmost: the same whatever the window).
  const vertexOf = new Int32Array(records).fill(-1);
  const vx: number[] = [], vy: number[] = [], vKind: number[] = [], firstX: number[] = [], firstY: number[] = [];
  for (let r = 0; r < records; r += 1) {
    const root = find(parent, r);
    let v = vertexOf[root];
    if (v < 0) {
      v = vertexOf[root] = vx.length;
      vx.push(rx[r]); vy.push(ry[r]); vKind.push(kind[r]);
      firstX.push(rx[r]); firstY.push(ry[r]);
      continue;
    }
    if (kind[r] < vKind[v] || (kind[r] === vKind[v] && (rx[r] < vx[v] || (rx[r] === vx[v] && ry[r] < vy[v])))) {
      vx[v] = rx[r]; vy[v] = ry[r]; vKind[v] = kind[r];
    }
    // A member further than `knotPt` from the set's first: a knot of strokes, not a point.
    if (Math.abs(rx[r] - firstX[v]) > rules.knotPt || Math.abs(ry[r] - firstY[v]) > rules.knotPt) return DENSE;
  }
  const x = Float64Array.from(vx), y = Float64Array.from(vy);
  const vertexAt = (record: number) => vertexOf[find(parent, record)];

  // Edges: each stroke cut at its cuts in order along it; the same piece twice is one edge.
  const cuts = cutK.length;
  if (spend(work, (total + cuts) * WORK.edge)) return DENSE;
  const cutStart = new Int32Array(total + 1);
  for (let c = 0; c < cuts; c += 1) cutStart[cutK[c] + 1] += 1;
  for (let k = 0; k < total; k += 1) cutStart[k + 1] += cutStart[k];
  const byT = new Int32Array(cuts), cutVertex = new Int32Array(cuts);
  const place = cutStart.slice(0, total);
  for (let c = 0; c < cuts; c += 1) {
    byT[place[cutK[c]]++] = c;
    cutVertex[c] = vertexAt(recordOf(cutRecord[c]));
  }
  // Ties along a stroke by the vertices' places, not their numbers: the same order whatever the window.
  const alongStroke = (a: number, b: number) => cutT[a] - cutT[b] || x[cutVertex[a]] - x[cutVertex[b]] || y[cutVertex[a]] - y[cutVertex[b]];
  const edges = edgeSet(total + cuts, work);
  for (let k = 0; k < total; k += 1) {
    const many = cutStart[k + 1] - cutStart[k];
    if (spend(work, many > 1 ? many * Math.log2(many) * WORK.sort : 0)) return DENSE;
    sortRange(byT, cutStart[k], cutStart[k + 1], alongStroke);
    let previous = vertexAt(2 * k);
    for (let e = cutStart[k]; e <= cutStart[k + 1]; e += 1) {
      const v = e < cutStart[k + 1] ? cutVertex[byT[e]] : vertexAt(2 * k + 1);
      if (v !== previous) edges.add(previous, v);
      previous = v;
    }
  }
  return graphOf(x, y, edges, { strokes: { endX, endY, count: total }, grid, indexes }, work);
}

/** The half-edges of a set of edges, sorted round each vertex by angle (CSR), and its connected components. */
function graphOf(x: Float64Array, y: Float64Array, edges: { u: Int32Array; v: Int32Array; count: number }, cut: Pick<Graph, "strokes" | "grid" | "indexes">, work: Work): Graph | typeof DENSE {
  const vertices = x.length, edgeCount = edges.count, edgeU = edges.u, edgeV = edges.v;
  if (spend(work, 2 * edgeCount * WORK.edge)) return DENSE;
  const offsets = new Int32Array(vertices + 1);
  for (let e = 0; e < edgeCount; e += 1) {
    offsets[edgeU[e] + 1] += 1;
    offsets[edgeV[e] + 1] += 1;
  }
  for (let v = 0; v < vertices; v += 1) offsets[v + 1] += offsets[v];
  const halfEdges = offsets[vertices];
  const to0 = new Int32Array(halfEdges), twin0 = new Int32Array(halfEdges);
  const slot = offsets.slice(0, vertices);
  for (let e = 0; e < edgeCount; e += 1) {
    const a = slot[edgeU[e]]++, b = slot[edgeV[e]]++;
    to0[a] = edgeV[e]; to0[b] = edgeU[e];
    twin0[a] = b; twin0[b] = a;
  }
  // Each vertex's half-edges by angle, ties by the target's place.
  const angle0 = new Float64Array(halfEdges), from = new Int32Array(halfEdges);
  for (let v = 0; v < vertices; v += 1) {
    for (let k = offsets[v]; k < offsets[v + 1]; k += 1) {
      from[k] = v;
      angle0[k] = pseudoAngle(x[to0[k]] - x[v], y[to0[k]] - y[v]);
    }
  }
  const order = new Int32Array(halfEdges);
  for (let k = 0; k < halfEdges; k += 1) order[k] = k;
  const byAngle = (a: number, b: number) => angle0[a] - angle0[b] || x[to0[a]] - x[to0[b]] || y[to0[a]] - y[to0[b]];
  for (let v = 0; v < vertices; v += 1) if (offsets[v + 1] - offsets[v] > 1) sortRange(order, offsets[v], offsets[v + 1], byAngle);
  const position = new Int32Array(halfEdges);
  for (let k = 0; k < halfEdges; k += 1) position[order[k]] = k;
  const to = new Int32Array(halfEdges), twin = new Int32Array(halfEdges), angle = new Float64Array(halfEdges);
  for (let k = 0; k < halfEdges; k += 1) {
    to[position[k]] = to0[k];
    twin[position[k]] = position[twin0[k]];
    angle[position[k]] = angle0[k];
  }
  // Connected components, and their boxes.
  const group = new Int32Array(vertices);
  for (let v = 0; v < vertices; v += 1) group[v] = v;
  for (let e = 0; e < edgeCount; e += 1) join(group, edgeU[e], edgeV[e]);
  const component = new Int32Array(vertices).fill(-1), idOf = new Int32Array(vertices).fill(-1);
  const box: number[] = [], cycles: number[] = [];
  let components = 0;
  for (let v = 0; v < vertices; v += 1) {
    const root = find(group, v);
    if (idOf[root] < 0) {
      idOf[root] = components++;
      box.push(Infinity, Infinity, -Infinity, -Infinity);
      cycles.push(0);
    }
    const c = (component[v] = idOf[root]);
    box[4 * c] = Math.min(box[4 * c], x[v]); box[4 * c + 1] = Math.min(box[4 * c + 1], y[v]);
    box[4 * c + 2] = Math.max(box[4 * c + 2], x[v]); box[4 * c + 3] = Math.max(box[4 * c + 3], y[v]);
    // Edges minus vertices: a tree (a stroke alone, a polyline, a cross) ends at -1 and closes nothing.
    cycles[c] += (offsets[v + 1] - offsets[v]) / 2 - 1;
  }
  return { x, y, offsets, from, to, twin, angle, component, boxes: Float64Array.from(box), components,
    closes: Uint8Array.from(cycles, (excess) => (excess >= 0 ? 1 : 0)), mark: new Int32Array(vertices).fill(-1), ...cut };
}

/** A number in (-2, 2] that orders directions as their angle (atan2's, in (-π, π]) does, without a trigonometric call. */
function pseudoAngle(dx: number, dy: number) {
  const norm = Math.abs(dx) + Math.abs(dy);
  if (norm === 0) return 0;
  const r = dx / norm;
  return dy >= 0 ? 1 - r : r - 1;
}

/** The half-edge after `k` round its face: at its end, the next edge clockwise from the one arrived by. */
function nextHalfEdge(graph: Graph, k: number) {
  const v = graph.to[k], back = graph.twin[k];
  return back === graph.offsets[v] ? graph.offsets[v + 1] - 1 : back - 1;
}

/** Twice the signed area of a loop of vertices: positive for a face's outer boundary as walked here (clockwise on the page, y down). */
function twiceArea(graph: Graph, loop: readonly number[]) {
  const ox = graph.x[loop[0]], oy = graph.y[loop[0]];
  let twice = 0;
  for (let index = 0; index < loop.length; index += 1) {
    const a = loop[index], b = loop[(index + 1) % loop.length];
    twice += (graph.x[a] - ox) * (graph.y[b] - oy) - (graph.x[b] - ox) * (graph.y[a] - oy);
  }
  return twice;
}

/** The face boundary from half-edge `start`, split at its repeated vertices into simple loops (stubs and bridges fold into two-vertex loops, dropped). */
function boundaryLoops(graph: Graph, start: number, work: Work): number[][] | typeof DENSE {
  const walk: number[] = [];
  let k = start;
  do {
    if (spend(work, WORK.step)) return DENSE;
    walk.push(graph.from[k]);
    k = nextHalfEdge(graph, k);
  } while (k !== start);
  const { mark } = graph;
  const stack: number[] = [];
  const loops: number[][] = [];
  const visit = (v: number) => {
    const at = mark[v];
    if (at < 0) {
      mark[v] = stack.length;
      stack.push(v);
      return;
    }
    const loop = stack.slice(at);
    for (let q = at + 1; q < stack.length; q += 1) mark[stack[q]] = -1;
    stack.length = at + 1;
    if (loop.length >= 3) loops.push(loop);
  };
  for (const v of walk) visit(v);
  visit(walk[0]);
  for (const v of stack) mark[v] = -1;
  return loops;
}

/** The half-edge that has the click on its left, from the nearest point of a component: on an edge's body, or at a vertex. */
function startTowards(graph: Graph, click: PlanPagePoint, k: number, t: number) {
  const { x, y, from, to, offsets, angle } = graph;
  const u = from[k], v = to[k];
  if (t > 0 && t < 1) {
    const cross = (x[v] - x[u]) * (click.y - y[u]) - (y[v] - y[u]) * (click.x - x[u]);
    return cross > 0 ? k : graph.twin[k];
  }
  // At a vertex: the click lies in the sector after the last edge whose angle is below its own.
  const w = t <= 0 ? u : v;
  const theta = pseudoAngle(click.x - x[w], click.y - y[w]);
  let chosen = offsets[w + 1] - 1;
  for (let q = offsets[w]; q < offsets[w + 1] && angle[q] < theta; q += 1) chosen = q;
  return chosen;
}

const inside = (box: Box, window: Box) => box.x0 >= window.x0 && box.y0 >= window.y0 && box.x1 <= window.x1 && box.y1 <= window.y1;

type Face =
  | { kind: "loop"; loop: number[]; points: PlanPagePoint[]; area: number; box: Box }
  | { kind: "grow"; box: Box }
  | { kind: "none" | "onStroke" | "tooSmall" | "dense" };

/** The face round the click, under rule 2 of the module comment, with the window's rule 3 and the micro-face rule of rule 4. */
function faceAround(graph: Graph, click: PlanPagePoint, window: Box, covers: boolean, rules: DrawnSurfaceRules, work: Work): Face {
  const { x, y, from, to, components } = graph;
  if (spend(work, from.length * WORK.edge)) return { kind: "dense" };
  const bestDistance = new Float64Array(components).fill(Infinity), bestEdge = new Int32Array(components).fill(-1), bestT = new Float64Array(components);
  let nearest = Infinity;
  for (let k = 0; k < from.length; k += 1) {
    const u = from[k], v = to[k];
    if (u > v) continue;
    const dx = x[v] - x[u], dy = y[v] - y[u];
    const length2 = dx * dx + dy * dy;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((click.x - x[u]) * dx + (click.y - y[u]) * dy) / length2));
    const ex = click.x - (x[u] + t * dx), ey = click.y - (y[u] + t * dy);
    const distance = Math.sqrt(ex * ex + ey * ey);
    const c = graph.component[u];
    if (distance < bestDistance[c]) {
      bestDistance[c] = distance;
      bestEdge[c] = k;
      bestT[c] = t;
    }
    nearest = Math.min(nearest, distance);
  }
  if (nearest <= ON_STROKE_PT) return { kind: "onStroke" };
  const order = Array.from({ length: components }, (_, c) => c).filter((c) => bestEdge[c] >= 0 && graph.closes[c] === 1)
    .sort((a, b) => bestDistance[a] - bestDistance[b] || a - b);
  for (const c of order) {
    const loops = boundaryLoops(graph, startTowards(graph, click, bestEdge[c], bestT[c]), work);
    if (loops === DENSE) return { kind: "dense" };
    let chosen: number[] | null = null, chosenArea = Infinity;
    for (const loop of loops) {
      if (spend(work, loop.length * WORK.step)) return { kind: "dense" };
      const area = twiceArea(graph, loop) / 2;
      if (!(area > 0) || area >= chosenArea) continue;
      const flat = loop.flatMap((v) => [x[v], y[v]]);
      if (!pointInRing(click, flat, 0, loop.length)) continue;
      chosen = loop;
      chosenArea = area;
    }
    if (!chosen) continue;
    const points = chosen.map((v) => ({ x: x[v], y: y[v] }));
    const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const point of points) {
      box.x0 = Math.min(box.x0, point.x); box.y0 = Math.min(box.y0, point.y);
      box.x1 = Math.max(box.x1, point.x); box.y1 = Math.max(box.y1, point.y);
    }
    const whole = inside(box, window);
    if (!whole && !covers) return { kind: "grow", box };
    if (whole && chosenArea < rules.minAreaPt2) {
      const verdict = microFace(graph, chosen[0], window, covers, rules, work);
      if (verdict === "symbol") continue;
      if (verdict === "grow") return { kind: "grow", box };
      return { kind: verdict === DENSE ? "dense" : "tooSmall" };
    }
    return { kind: "loop", loop: chosen, points, area: chosenArea, box };
  }
  return { kind: "none" };
}

/**
 * A micro-face's component, searched from one of its vertices through the window: a small free-standing drawing wholly
 * inside it (a symbol, set aside), attached to more (refused as too small), or leaving the window (look again wider).
 */
function microFace(graph: Graph, start: number, window: Box, covers: boolean, rules: DrawnSurfaceRules, work: Work): "symbol" | "attached" | "grow" | typeof DENSE {
  const { x, y, offsets, to } = graph;
  const seen = new Uint8Array(x.length);
  const queue = [start];
  seen[start] = 1;
  let x0 = x[start], y0 = y[start], x1 = x[start], y1 = y[start], leaves = false;
  while (queue.length > 0) {
    const v = queue.pop()!;
    if (spend(work, (1 + offsets[v + 1] - offsets[v]) * WORK.step)) return DENSE;
    for (let k = offsets[v]; k < offsets[v + 1]; k += 1) {
      const w = to[k];
      if (seen[w]) continue;
      seen[w] = 1;
      // Beyond the window the graph is not the page's: what lies there is not looked at.
      if (x[w] < window.x0 || x[w] > window.x1 || y[w] < window.y0 || y[w] > window.y1) {
        leaves = true;
        continue;
      }
      x0 = Math.min(x0, x[w]); y0 = Math.min(y0, y[w]); x1 = Math.max(x1, x[w]); y1 = Math.max(y1, y[w]);
      if (x1 - x0 > rules.symbolBoxPt || y1 - y0 > rules.symbolBoxPt) return "attached";
      queue.push(w);
    }
  }
  return !leaves ? "symbol" : covers ? "attached" : "grow";
}

/**
 * Whether a stroke crosses the loop's edges away from its vertices: both of the stroke's ends beyond `mergePt` on either
 * side of an edge, and both of the edge's ends beyond `knotPt` on either side of the stroke. The graph cuts every
 * crossing, so this never holds; it is checked anyway, as a zone whose outline steps over a wall is the worst answer.
 */
function crossesStroke(graph: Graph, loop: readonly number[], rules: DrawnSurfaceRules, work: Work): boolean | typeof DENSE {
  const { x, y, grid, indexes } = graph;
  const { endX, endY } = graph.strokes;
  const stamp = new Int32Array(graph.strokes.count).fill(-1);
  for (let index = 0; index < loop.length; index += 1) {
    const u = loop[index], v = loop[(index + 1) % loop.length];
    const ux = x[u], uy = y[u], vx = x[v], vy = y[v];
    const edgeLength = Math.hypot(vx - ux, vy - uy);
    if (!(edgeLength > 0)) continue;
    const cells = cellsAlong(grid, ux, uy, vx, vy, 0);
    if (spend(work, cells * WORK.cell)) return DENSE;
    for (let q = 0; q < cells; q += 1) {
      const cell = grid.buffer[q];
      let read = 0;
      for (const { offsets, entries, base } of indexes) {
        for (let e = offsets[cell]; e < offsets[cell + 1]; e += 1) {
          const k = base + entries[e];
          read += 1;
          if (stamp[k] === index) continue;
          stamp[k] = index;
          const sx0 = endX[2 * k], sy0 = endY[2 * k], sx1 = endX[2 * k + 1], sy1 = endY[2 * k + 1];
          const strokeLength = Math.hypot(sx1 - sx0, sy1 - sy0);
          if (!(strokeLength > 0)) continue;
          const d0 = orient(ux, uy, vx, vy, sx0, sy0) / edgeLength, d1 = orient(ux, uy, vx, vy, sx1, sy1) / edgeLength;
          if (!((d0 > rules.mergePt && d1 < -rules.mergePt) || (d0 < -rules.mergePt && d1 > rules.mergePt))) continue;
          const du = orient(sx0, sy0, sx1, sy1, ux, uy) / strokeLength, dv = orient(sx0, sy0, sx1, sy1, vx, vy) / strokeLength;
          if ((du > rules.knotPt && dv < -rules.knotPt) || (du < -rules.knotPt && dv > rules.knotPt)) return true;
        }
      }
      if (spend(work, read * WORK.pair)) return DENSE;
    }
  }
  return false;
}

function ringArea(points: readonly PlanPagePoint[]) {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index], b = points[(index + 1) % points.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return twice / 2;
}

/** The zone found, refused or kept (rules 4 and 5). */
function zoneKept(graph: Graph, face: Extract<Face, { kind: "loop" }>, click: PlanPagePoint, size: PlanPageSize, rules: DrawnSurfaceRules, work: Work): DrawnSurfaceResult {
  const { box } = face;
  if (box.x0 / size.width < -PAGE_NOISE || box.y0 / size.height < -PAGE_NOISE || box.x1 / size.width > 1 + PAGE_NOISE || box.y1 / size.height > 1 + PAGE_NOISE) {
    return refuse("beyondPage");
  }
  if (face.area > rules.maxPageShare * size.width * size.height) return refuse("tooLarge");
  const crossing = crossesStroke(graph, face.loop, rules, work);
  if (crossing === DENSE) return refuse("tooDense");
  if (crossing) return refuse("tooDetailed");
  return keptOutline(face.points, click, size, rules, work);
}

/**
 * Ramer–Douglas–Peucker on a closed ring, split first at its first vertex and the vertex farthest from it; every
 * distance evaluated is counted against the work budget: null past it.
 */
function simplifiedRing(ring: readonly PlanPagePoint[], tolerance: number, limit: number, work: Work): PlanPagePoint[] | "tooMany" | null {
  const count = ring.length;
  if (spend(work, count * WORK.simplify)) return null;
  let far = 1, farthest = -1;
  for (let index = 1; index < count; index += 1) {
    const distance = Math.hypot(ring[index].x - ring[0].x, ring[index].y - ring[0].y);
    if (distance > farthest) [far, farthest] = [index, distance];
  }
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[far] = 1;
  const runs = [0, far, far, count];
  let kept = 2;
  while (runs.length > 0) {
    const last = runs.pop()!, first = runs.pop()!;
    if (last - first < 2) continue;
    if (spend(work, (last - first - 1) * WORK.simplify)) return null;
    const a = ring[first], b = ring[last % count];
    const dx = b.x - a.x, dy = b.y - a.y, chord2 = dx * dx + dy * dy;
    let chosen = -1, distance = -1;
    for (let index = first + 1; index < last; index += 1) {
      const p = ring[index];
      const t = chord2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / chord2));
      const gap = Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
      // Ties to the middle of the run: a regular zigzag is split in halves, not one tooth at a time.
      if (gap > distance || (gap === distance && Math.abs(2 * index - first - last) < Math.abs(2 * chosen - first - last))) [chosen, distance] = [index, gap];
    }
    if (distance <= tolerance) continue;
    keep[chosen] = 1;
    if (++kept > limit) return "tooMany";
    runs.push(first, chosen, chosen, last);
  }
  return ring.filter((_, index) => keep[index] === 1);
}

/** A ring of more than PLAN_TRACE_LIMITS.points vertices brought under it within the area budget (rule 5); null when none does. */
function fitOutline(ring: readonly PlanPagePoint[], rules: DrawnSurfaceRules, work: Work): PlanPagePoint[] | null {
  const drawn = Math.abs(ringArea(ring));
  for (let tolerance = 0.05; tolerance <= rules.maxSimplifyPt + 1e-9; tolerance *= 2) {
    const kept = simplifiedRing(ring, tolerance, PLAN_TRACE_LIMITS.points, work);
    if (!kept) return null;
    if (kept === "tooMany") continue;
    return Math.abs(Math.abs(ringArea(kept)) - drawn) <= rules.areaBudget * drawn ? kept : null;
  }
  return null;
}

/** The zone's loop as the shape kept (rule 5), checked as a tracé is. */
function keptOutline(loop: readonly PlanPagePoint[], click: PlanPagePoint, size: PlanPageSize, rules: DrawnSurfaceRules, work: Work): DrawnSurfaceResult {
  let ring = withoutCollinear(loop, true);
  const [first, last] = [ring[0], ring[ring.length - 1]];
  if (ring.length > 1 && first.x === last.x && first.y === last.y) ring = ring.slice(0, -1);
  if (ring.length < 3) return refuse("tooSmall");
  if (ring.length > PLAN_TRACE_LIMITS.points) {
    const fitted = fitOutline(ring, rules, work);
    if (!fitted) return refuse("tooDetailed");
    ring = fitted;
  }
  // Clockwise on the page (y down), from the topmost then leftmost vertex.
  if (ringArea(ring) < 0) ring = [...ring].reverse();
  let start = 0;
  ring.forEach((point, index) => {
    if (point.y < ring[start].y || (point.y === ring[start].y && point.x < ring[start].x)) start = index;
  });
  ring = [...ring.slice(start), ...ring.slice(0, start)];
  const points: PlanTracePoint[] = [];
  for (const point of ring) {
    // Within the page (checked before): only float noise is clamped.
    const normal = fromPagePoint(point, size);
    const kept = { x: clamp01(normal.x), y: clamp01(normal.y) };
    const previous = points[points.length - 1];
    if (!previous || previous.x !== kept.x || previous.y !== kept.y) points.push(kept);
  }
  if (points.length > 1 && points[0].x === points[points.length - 1].x && points[0].y === points[points.length - 1].y) points.pop();
  if (points.length < 3) return refuse("tooSmall");
  const shape = { kind: "surface" as const, points };
  if (points.length > PLAN_TRACE_LIMITS.points) return refuse("tooDetailed");
  // planTraceShapeProblem compares every pair of the outline's edges: counted, as the rest.
  if (spend(work, ((points.length * points.length) / 2) * WORK.outlinePair)) return refuse("tooDetailed");
  if (planTraceShapeProblem(shape) !== null) return refuse("tooDetailed");
  const flat = points.flatMap((point) => [point.x * size.width, point.y * size.height]);
  if (!pointInRing(click, flat, 0, points.length)) return refuse("onStroke");
  return { ok: true, shape, areaPt2: areaInSquarePoints(points, size), vertexCount: points.length };
}
