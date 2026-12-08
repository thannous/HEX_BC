import { PLAN_TRACE_LIMITS, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { withoutCollinear } from "@/lib/takeoff/plan-traces/drawn-run";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { areaInSquarePoints, fromPagePoint, planTraceShapeProblem, toPagePoint, type PlanPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { simplifyStroke } from "@/lib/takeoff/plan-traces/simplify";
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
 * 1. A planar graph of the strokes round the click. The segments whose box meets a square window round the click
 *    (widened by twice the widest reach, below) are taken whole; the others are not read beyond that scan. Within them:
 *    - ends within `mergePt` (0.01 pt: CAD exports round to the hundredth) are one vertex, and the two segments are
 *      « adjacent »: they already meet, and nothing else is looked for between them (a curve flattened into chords
 *      shorter than the tolerance below stays a curve; it is not folded onto itself);
 *    - a free end (one that meets no other end) within the reach of another segment — `junctionPt` plus half that
 *      segment's stroke width, as drawn-run.ts's reach: a wall stopping a hair short of, or at the edge of, the wall it
 *      meets — joins the nearest one: at its end when the foot lies within `junctionPt` of it (a corner with a
 *      micro-gap), else at a vertex cut on its body (a T). The vertex sits on the body reached, so a T stays straight;
 *    - an end where segments already meet (a polyline's corner) joins a body it touches, within `mergePt`: an outline
 *      drawn against a longer wall;
 *    - segments that cross are cut at their crossing; two cuts of one segment within `mergePt` are one vertex;
 *    - zero-length segments are dropped and the same edge drawn twice is one edge: collinear overlaps (two outlines
 *      over a shared wall) are cut at each other's ends, and their common pieces fold into one;
 *    - a piece of a segment an end of which was moved by joining is cut at every vertex lying on it (within
 *      `mergePt`): the same wall drawn twice a hair apart, both ends of the copy joined onto the original, lies along
 *      it and meets the walls that end on it, instead of overlapping it.
 *    `junctionPt` is 0.5 pt (0.18 mm of paper): with a 1.4 pt stroke the reach is 1.2 pt, 4 cm on site at 1/100,
 *    where the narrowest door opening is 0.6 m (17 pt). A larger gap is not bridged: the zone is not closed, which is
 *    refused. A vertex sits where its surest member says: two free ends joined across a micro-gap at the crossing of
 *    the two walls' axes (when it lies within their reach: a corner), else a cut, a polyline's corner, a free end. The
 *    outline follows the strokes' axes (not the inner edge of a thick wall's stroke), off them by at most the reach
 *    where two walls continue each other across a gap.
 * 2. The zone: the face of that subdivision the click lies in, by its outer boundary. For each connected component of
 *    the graph, the edge nearest the click bounds the component's face round the click on the click's side (nothing of
 *    that component lies between them); its boundary is walked (at each vertex, the next edge clockwise from the one
 *    arrived by, edges sorted by angle), and the closed walk is split at its repeated vertices into simple loops: the
 *    loop that winds positively and holds the click is the face's outer boundary; the others are islands touching it at
 *    one vertex, bridges and dead-end stubs (two-vertex loops), dropped. A component whose walk holds no such loop does
 *    not enclose the click (furniture, a column, a symbol beside it): it is set aside and the next component, by its
 *    distance, is walked. The loops of the components that enclose the click are nested, the nearer inside the
 *    farther: the first found is the smallest zone. Islands inside it are not subtracted: a floor's area includes what
 *    stands on it. A click inside an island returns the island. Chosen over a ray cast because the nearest edge has no
 *    degenerate case (a ray along a wall, through a vertex); a click at distance 0 of a stroke (on a wall, on a corner)
 *    is refused, the same way every time: which side was meant is not known.
 * 3. A window large enough. The window starts at `firstWindowPt` on each side of the click and grows (doubling, or at
 *    once to the zone found) until the zone found lies wholly inside it, or the window covers the page. A segment left
 *    out lies wholly outside the window widened by twice the reach: it cannot cut the zone, cross it nor join a vertex
 *    of it, so the zone is the one the whole page gives. Adding segments only ever cuts a zone further, so a zone that
 *    reaches out of the window is looked for again in the larger one; a micro-face found in a small window stays one.
 * 4. Refused:
 *    - nothing encloses the click once the window covers the page (outside every room, a room open by a door or a wall
 *      missing): `noZone`;
 *    - the zone covers more than `maxPageShare` of the page: the sheet's frame, or the margin between a plan and its
 *      frame, which an open room leaks into: `tooLarge`. A room inside a frame is found first (the smallest zone);
 *    - a face under `minAreaPt2` (a symbol, a sliver between two lines): when its component is a small free-standing
 *      drawing (its box within `symbolBoxPt`, wholly inside the window: nothing outside joins it), it is set aside and
 *      the zone round it is taken; otherwise (attached to the walls: setting it aside could open a room) `tooSmall`.
 *      No edge is ever removed from the graph;
 *    - past a budget of DRAWN_SURFACE_LIMITS: `tooDense`;
 *    - an outline that cannot be kept under PLAN_TRACE_LIMITS.points within `areaBudget`, or that crosses or touches
 *      itself once kept (planTraceShapeProblem): `tooDetailed`; a click that the kept outline no longer holds (a stroke
 *      within the reach of the click): `onStroke`.
 * 5. The outline kept: collinear vertices dropped (drawn-run.ts's withoutCollinear, 0.01 pt); past
 *    PLAN_TRACE_LIMITS.points, simplified with simplify.ts (closed, at the smallest tolerance that fits, doubling from
 *    0.05 pt up to `maxSimplifyPt`), its area within `areaBudget` (1 %) of the drawn outline's, else refused. Every
 *    removed vertex lies within the tolerance of the kept outline, so the area moves by at most tolerance × perimeter;
 *    the budget is checked on the figures themselves. Normalised to [0, 1] (float noise clamped), from its topmost
 *    then leftmost vertex, clockwise as seen on the page, the first point not repeated; planTraceShapeProblem holds.
 *
 * Bounded: every budget counts work, not time, so a refusal is the same on every machine. What it costs, measured in
 * Node on the Mac mini (M5 Pro), a proxy for a tablet 2 to 3 times slower (medians): a room of a plan of 3,000 strokes
 * about 1 ms; a room of a fictional dense A0 sheet of 342,000 strokes (walls across the sheet, every room full of short
 * strokes as text drawn as lines) 4 to 8 ms, of which about 1 ms is each scan of the page's Float32Array (one per
 * round of growth: a box test per segment); a click in an A0 sheet of hatching, refused once the window holds more
 * than `localSegments`: 10 ms for 400,000 parallel strokes, 21 ms for 438,000 strokes crossing each other. One round
 * at the budget (30,000 segments) costs 14 ms of parallel hatching, 42 ms when every segment crosses three others (the
 * worst drawing there is: every end moved, every piece cut); with the smaller rounds before it, a click stays under
 * about 60 ms. No pass is quadratic: pairs, and vertices on pieces, are found through grids (CSR, as drawn-run.ts's
 * index).
 *
 * Not handled: a door opening or a gap wider than the reach (refused, not bridged: the estimator closes it by hand);
 * a room closed only by a filled shape, a hatch's boundary or text (fills and glyphs are no strokes); hatching or
 * dimension lines across a room (they cut it into strips: the zone is a strip, or refused as too small); clip paths
 * (drawn-strokes.ts does not apply them); strokes of hidden layers (already absent); curves (flattened into chords by
 * drawn-strokes.ts); filtering by style or layer (Wave 2's); a door's leaf and swing drawn across its opening (the
 * swing's arc closes the room: the zone reaches the arc); the same wall drawn twice a hair apart and crossed by a third
 * (the two crossings are two vertices a hair apart: the outline may be refused as crossing itself); a large hall on
 * the densest of pages (its window holds more than `localSegments`: refused as too dense). A click in an open area of a
 * dense page reads as too dense, not as open: the search cannot tell an open room from one closed far away without
 * reading that far.
 */

export const DRAWN_SURFACE_RULES = {
  /** Gap a free end may jump to a wall's body, plus half its stroke: 0.18 mm of paper; with a 1.4 pt stroke, 1.2 pt, a seventh of the narrowest door (0.6 m) at 1/200. */
  junctionPt: 0.5,
  /** Ends this close are one point, and an end this close to a body lies on it: CAD exports round to the hundredth. */
  mergePt: 0.01,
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
  /** Side of the pair grid's cells, at least (wider when the window is large: at most 512 cells a side). */
  gridCellPt: 8,
  /** What simplifying a detailed outline may change of its area: 1 %, half what a surface is checked within on site. */
  areaBudget: 0.01,
  /** The largest tolerance simplification may use: about half a millimetre of paper, under a wall's thickness at 1/100. */
  maxSimplifyPt: 1.6,
} as const;

export const DRAWN_SURFACE_LIMITS = {
  /** Segments taken round the click: past it the page is too dense there (hatching, text drawn as lines). A room of 600 pt (10 m at 1/50) on a uniformly dense A0 of 500,000 segments needs about 30,000. */
  localSegments: 30_000,
  /** Pairs of segments compared, cells of the pair grid filled and vertices looked at along moved pieces: tens per segment at the budget above. */
  candidatePairs: 2_000_000,
  /** Cuts (crossings, T-junctions, corners) and candidate junctions: a few per segment at the budget above. */
  cuts: 200_000,
  /** Edges of the graph, after cutting: segments plus cuts. */
  edges: 300_000,
  /** Steps walked along faces' boundaries in one call, every component and every round together. */
  walkSteps: 1_000_000,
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
} as const;

export type DrawnSurfaceRules = { [K in keyof typeof DRAWN_SURFACE_RULES]: number };
export type DrawnSurfaceLimits = { [K in keyof typeof DRAWN_SURFACE_LIMITS]: number };
/** Overrides of the rules and budgets (the tests use small budgets). */
export type DrawnSurfaceOptions = { rules?: Partial<DrawnSurfaceRules>; limits?: Partial<DrawnSurfaceLimits> };

export type DrawnSurfaceResult =
  | { ok: true; shape: { kind: "surface"; points: PlanTracePoint[] }; areaPt2: number; vertexCount: number }
  | { ok: false; reason: string };

type Box = { x0: number; y0: number; x1: number; y1: number };

/** The planar graph round the click: vertices, and half-edges grouped by origin, sorted by angle (CSR). */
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
};

type Face =
  | { kind: "loop"; points: PlanPagePoint[]; area: number; box: Box }
  | { kind: "none" | "onStroke" | "tooSmall" | "dense" };

const DENSE = "dense" as const;
/** A click this close to an edge (page points) is on it. */
const ON_STROKE_PT = 1e-9;

const refuse = (key: keyof typeof DRAWN_SURFACE_REFUSALS): DrawnSurfaceResult => ({ ok: false, reason: DRAWN_SURFACE_REFUSALS[key] });
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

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
  if (!strokes || !(strokes.count > 0) || !strokes.segments) return refuse("noZone");
  const click = toPagePoint(point, size);
  const margin = 2 * (rules.junctionPt + rules.maxHalfWidthPt);
  const budget = { steps: limits.walkSteps };
  let half = rules.firstWindowPt;
  for (let round = 0; round < limits.rounds; round += 1) {
    const window: Box = { x0: click.x - half, y0: click.y - half, x1: click.x + half, y1: click.y + half };
    const covers = window.x0 <= 0 && window.y0 <= 0 && window.x1 >= size.width && window.y1 >= size.height;
    const local = segmentsNear(strokes, window, margin, limits.localSegments);
    if (local === null) return refuse("tooDense");
    const graph = local.length > 0 ? planarGraph(strokes, local, rules, limits) : null;
    if (graph === DENSE) return refuse("tooDense");
    const face: Face = graph ? faceAround(graph, click, window, rules, budget) : { kind: "none" };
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
      case "loop": {
        const { box } = face;
        if (!covers && !(box.x0 >= window.x0 && box.y0 >= window.y0 && box.x1 <= window.x1 && box.y1 <= window.y1)) {
          const needed = Math.max(click.x - box.x0, box.x1 - click.x, click.y - box.y0, box.y1 - click.y);
          half = Math.max(2 * half, needed + rules.firstWindowPt);
          continue;
        }
        if (face.area > rules.maxPageShare * size.width * size.height) return refuse("tooLarge");
        return keptOutline(face.points, click, size, rules);
      }
    }
  }
  return refuse("tooDense");
}

/** The segments whose box meets the window widened by `margin`; null past `limit`. One pass over the page, no allocation per segment. */
function segmentsNear(strokes: DrawnStrokes, window: Box, margin: number, limit: number): Int32Array | null {
  const xy = strokes.segments;
  const count = Math.min(strokes.count, Math.floor(xy.length / 4));
  const x0 = window.x0 - margin, y0 = window.y0 - margin, x1 = window.x1 + margin, y1 = window.y1 + margin;
  const taken: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const ax = xy[4 * i], ay = xy[4 * i + 1], bx = xy[4 * i + 2], by = xy[4 * i + 3];
    if ((ax < x0 && bx < x0) || (ax > x1 && bx > x1) || (ay < y0 && by < y0) || (ay > y1 && by > y1)) continue;
    if (!Number.isFinite(ax + ay + bx + by)) continue;
    if (taken.length >= limit) return null;
    taken.push(i);
  }
  return Int32Array.from(taken);
}

function find(parent: Int32Array, item: number) {
  let at = item;
  while (parent[at] !== at) {
    parent[at] = parent[parent[at]];
    at = parent[at];
  }
  return at;
}

/** Joins two sets under the smaller index, so that the result never depends on the order of the joins. */
function join(parent: Int32Array, a: number, b: number) {
  const ra = find(parent, a), rb = find(parent, b);
  if (ra < rb) parent[rb] = ra;
  else if (rb < ra) parent[ra] = rb;
}

/** A grid over a box (cells of side `cell`, clamped at its edges), and the cells along a segment. */
function gridOver(x0: number, y0: number, x1: number, y1: number, cell: number) {
  const columns = Math.floor((x1 - x0) / cell) + 1, rows = Math.floor((y1 - y0) / cell) + 1;
  const column = (x: number) => Math.min(columns - 1, Math.max(0, Math.floor((x - x0) / cell)));
  const row = (y: number) => Math.min(rows - 1, Math.max(0, Math.floor((y - y0) / cell)));
  return {
    columns, rows,
    cellOf: (x: number, y: number) => row(y) * columns + column(x),
    /** The cells a segment crosses, widened by a margin: in each column, the rows between its heights at the column's edges. */
    forEachCellAlong(ax: number, ay: number, bx: number, by: number, margin: number, visit: (cell: number) => void) {
      const minX = Math.min(ax, bx), maxX = Math.max(ax, bx), dx = bx - ax, dy = by - ay;
      for (let c = column(minX - margin); c <= column(maxX + margin); c += 1) {
        const left = Math.max(minX, x0 + c * cell - margin), right = Math.min(maxX, x0 + (c + 1) * cell + margin);
        const ya = dx === 0 ? ay : ay + ((left - ax) / dx) * dy;
        const yb = dx === 0 ? by : ay + ((right - ax) / dx) * dy;
        for (let r = row(Math.min(ya, yb) - margin); r <= row(Math.max(ya, yb) + margin); r += 1) visit(r * columns + c);
      }
    },
  };
}

/** A set of undirected edges (u, v), u < v, in the order first added: open addressing, so the same piece drawn twice is one edge. */
function edgeSet(capacity: number) {
  const size = 2 ** Math.ceil(Math.log2(2 * capacity + 2));
  const tableU = new Int32Array(size).fill(-1), tableV = new Int32Array(size);
  const set = { u: new Int32Array(capacity), v: new Int32Array(capacity), count: 0, add };
  const index = new Int32Array(size);
  /** Adds the edge; returns its index (the one it already had when drawn before). */
  function add(a: number, b: number) {
    const u = Math.min(a, b), v = Math.max(a, b);
    let slot = (Math.imul(u, 0x9e3779b1) ^ Math.imul(v, 0x85ebca6b)) & (size - 1);
    while (tableU[slot] >= 0) {
      if (tableU[slot] === u && tableV[slot] === v) return index[slot];
      slot = (slot + 1) & (size - 1);
    }
    tableU[slot] = u;
    tableV[slot] = v;
    index[slot] = set.count;
    set.u[set.count] = u;
    set.v[set.count] = v;
    return set.count++;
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

/**
 * Record kinds, by how surely a record says where its vertex is: the crossing of two walls' axes at a corner closed
 * across a micro-gap, a cut on a body, a polyline's corner, a free end.
 */
const FREE_END = 0, JOINT = 1, CUT = 2, CORNER = 3;

/** The planar graph of the local segments, under rule 1 of the module comment; DENSE past a budget; null when empty. */
function planarGraph(strokes: DrawnStrokes, local: Int32Array, rules: DrawnSurfaceRules, limits: DrawnSurfaceLimits): Graph | typeof DENSE | null {
  const { junctionPt, mergePt } = rules;
  const xy = strokes.segments;
  // The local segments in Float64, zero-length ones dropped.
  const s = new Float64Array(4 * local.length), len = new Float64Array(local.length), reach = new Float64Array(local.length);
  let n = 0;
  let maxReach = junctionPt;
  for (const i of local) {
    const ax = xy[4 * i], ay = xy[4 * i + 1], bx = xy[4 * i + 2], by = xy[4 * i + 3];
    const length = Math.sqrt((bx - ax) * (bx - ax) + (by - ay) * (by - ay));
    if (!(length > 2 * mergePt)) continue;
    s[4 * n] = ax; s[4 * n + 1] = ay; s[4 * n + 2] = bx; s[4 * n + 3] = by;
    len[n] = length;
    const width = strokes.styles[strokes.styleOf[i]]?.width ?? 0;
    reach[n] = junctionPt + Math.min(rules.maxHalfWidthPt, Number.isFinite(width) && width > 0 ? width / 2 : 0);
    maxReach = Math.max(maxReach, reach[n]);
    n += 1;
  }
  if (n === 0) return null;

  // Records: the ends of segment k are 2k and 2k + 1; cuts follow. Each is a point; joined records are one vertex.
  const capacity = 2 * n + limits.cuts;
  const parent = new Int32Array(capacity);
  for (let r = 0; r < capacity; r += 1) parent[r] = r;
  const recX = new Float64Array(capacity), recY = new Float64Array(capacity), kind = new Uint8Array(capacity);
  for (let k = 0; k < n; k += 1) {
    recX[2 * k] = s[4 * k]; recY[2 * k] = s[4 * k + 1]; recX[2 * k + 1] = s[4 * k + 2]; recY[2 * k + 1] = s[4 * k + 3];
  }
  const cutSeg = new Int32Array(limits.cuts), cutT = new Float64Array(limits.cuts);
  let cuts = 0;
  let overflow = false;
  const addCut = (segment: number, t: number) => {
    if (cuts >= limits.cuts) {
      overflow = true;
      return -1;
    }
    const record = 2 * n + cuts;
    // A corner (segment -1) is a vertex of no segment: its caller places it.
    if (segment >= 0) {
      recX[record] = s[4 * segment] + t * (s[4 * segment + 2] - s[4 * segment]);
      recY[record] = s[4 * segment + 1] + t * (s[4 * segment + 3] - s[4 * segment + 1]);
      kind[record] = CUT;
    }
    cutSeg[cuts] = segment;
    cutT[cuts] = t;
    cuts += 1;
    return record;
  };

  // The pair grid (CSR): each segment listed in the cells it crosses, widened by the widest reach.
  let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
  for (let k = 0; k < n; k += 1) {
    bx0 = Math.min(bx0, s[4 * k], s[4 * k + 2]); bx1 = Math.max(bx1, s[4 * k], s[4 * k + 2]);
    by0 = Math.min(by0, s[4 * k + 1], s[4 * k + 3]); by1 = Math.max(by1, s[4 * k + 1], s[4 * k + 3]);
  }
  const cell = Math.max(rules.gridCellPt, (bx1 - bx0) / 512, (by1 - by0) / 512);
  const segmentGrid = gridOver(bx0, by0, bx1, by1, cell);
  const { columns, rows } = segmentGrid;
  const forEachCell = (k: number, margin: number, visit: (cell: number) => void) =>
    segmentGrid.forEachCellAlong(s[4 * k], s[4 * k + 1], s[4 * k + 2], s[4 * k + 3], margin, visit);
  const offsets = new Int32Array(columns * rows + 1);
  let filled = 0;
  for (let k = 0; k < n && filled <= limits.candidatePairs; k += 1) {
    forEachCell(k, maxReach, (at) => {
      offsets[at + 1] += 1;
      filled += 1;
    });
  }
  if (filled > limits.candidatePairs) return DENSE;
  for (let at = 0; at < columns * rows; at += 1) offsets[at + 1] += offsets[at];
  const entries = new Int32Array(offsets[columns * rows]);
  const fill = offsets.slice(0, columns * rows);
  for (let k = 0; k < n; k += 1) forEachCell(k, maxReach, (at) => { entries[fill[at]++] = k; });

  // Pairs: shared ends, ends near a body (candidates, decided once every shared end is known), crossings.
  const candRecord: number[] = [], candSegment: number[] = [], candT: number[] = [], candDistance: number[] = [];
  const near = (i: number, end: 0 | 1, j: number) => {
    const px = s[4 * i + 2 * end], py = s[4 * i + 2 * end + 1];
    const x0 = s[4 * j], y0 = s[4 * j + 1], dx = s[4 * j + 2] - x0, dy = s[4 * j + 3] - y0;
    const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / (len[j] * len[j])));
    const ex = px - (x0 + t * dx), ey = py - (y0 + t * dy);
    const distance2 = ex * ex + ey * ey;
    if (distance2 > reach[j] * reach[j]) return;
    const distance = Math.sqrt(distance2);
    if (candRecord.length >= limits.cuts) {
      overflow = true;
      return;
    }
    candRecord.push(2 * i + end); candSegment.push(j); candT.push(t); candDistance.push(distance);
  };
  const merge2 = mergePt * mergePt;
  /** Whether end a of i and end b of j are one point: then they are one vertex, both a polyline's corner. */
  const shared = (i: number, a: 0 | 1, j: number, b: 0 | 1) => {
    const dx = s[4 * i + 2 * a] - s[4 * j + 2 * b], dy = s[4 * i + 2 * a + 1] - s[4 * j + 2 * b + 1];
    if (dx * dx + dy * dy > merge2) return 0;
    join(parent, 2 * i + a, 2 * j + b);
    kind[2 * i + a] = JOINT;
    kind[2 * j + b] = JOINT;
    return 1;
  };
  const orient = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const meet = (i: number, j: number) => {
    const r = Math.max(reach[i], reach[j]);
    const ix0 = s[4 * i], iy0 = s[4 * i + 1], ix1 = s[4 * i + 2], iy1 = s[4 * i + 3];
    const jx0 = s[4 * j], jy0 = s[4 * j + 1], jx1 = s[4 * j + 2], jy1 = s[4 * j + 3];
    if (Math.min(ix0, ix1) - r > Math.max(jx0, jx1) || Math.min(jx0, jx1) - r > Math.max(ix0, ix1) ||
      Math.min(iy0, iy1) - r > Math.max(jy0, jy1) || Math.min(jy0, jy1) - r > Math.max(iy0, iy1)) return;
    const adjacent = shared(i, 0, j, 0) + shared(i, 0, j, 1) + shared(i, 1, j, 0) + shared(i, 1, j, 1);
    if (adjacent > 0) return;
    near(i, 0, j); near(i, 1, j); near(j, 0, i); near(j, 1, i);
    const o1 = orient(ix0, iy0, ix1, iy1, jx0, jy0), o2 = orient(ix0, iy0, ix1, iy1, jx1, jy1);
    const o3 = orient(jx0, jy0, jx1, jy1, ix0, iy0), o4 = orient(jx0, jy0, jx1, jy1, ix1, iy1);
    if (!((o1 > 0 && o2 < 0) || (o1 < 0 && o2 > 0)) || !((o3 > 0 && o4 < 0) || (o3 < 0 && o4 > 0))) return;
    const ti = o3 / (o3 - o4), tj = o1 / (o1 - o2);
    // A crossing at an end is that end on the other's body: `near` takes it.
    if (Math.min(ti, 1 - ti) * len[i] <= mergePt || Math.min(tj, 1 - tj) * len[j] <= mergePt) return;
    const a = addCut(i, ti), b = addCut(j, tj);
    if (a < 0 || b < 0) return;
    recX[b] = recX[a];
    recY[b] = recY[a];
    join(parent, a, b);
  };
  const seen = new Int32Array(n).fill(-1);
  let pairs = 0;
  for (let i = 0; i < n; i += 1) {
    forEachCell(i, 0, (at) => {
      for (let e = offsets[at]; e < offsets[at + 1]; e += 1) {
        const j = entries[e];
        if (j <= i || seen[j] === i) continue;
        seen[j] = i;
        pairs += 1;
        meet(i, j);
      }
    });
    if (pairs > limits.candidatePairs || overflow) return DENSE;
  }

  // Ends near a body: a corner's end on a body it touches; a free end on the nearest body in its reach (and on any it touches).
  const atCorner = (record: number, other: number) => {
    join(parent, record, other);
    // Two free ends meeting across a micro-gap: the vertex at the crossing of the two walls' axes, when it lies within
    // the reach of both (a corner); two walls continuing each other (within 11.5° of parallel) keep the first end.
    if (kind[record] !== FREE_END || kind[other] !== FREE_END) return;
    const i = record >> 1, j = other >> 1;
    const ix = s[4 * i], iy = s[4 * i + 1], idx = s[4 * i + 2] - ix, idy = s[4 * i + 3] - iy;
    const jdx = s[4 * j + 2] - s[4 * j], jdy = s[4 * j + 3] - s[4 * j + 1];
    const cross = idx * jdy - idy * jdx;
    if (Math.abs(cross) < 0.2 * len[i] * len[j]) return;
    const u = ((s[4 * j] - ix) * jdy - (s[4 * j + 1] - iy) * jdx) / cross;
    const cx = ix + u * idx, cy = iy + u * idy;
    const limit = (junctionPt + Math.max(reach[i], reach[j])) ** 2;
    if ((cx - recX[record]) ** 2 + (cy - recY[record]) ** 2 > limit || (cx - recX[other]) ** 2 + (cy - recY[other]) ** 2 > limit) return;
    const corner = addCut(-1, 0);
    if (corner < 0) return;
    recX[corner] = cx;
    recY[corner] = cy;
    kind[corner] = CORNER;
    join(parent, record, corner);
  };
  const joinOn = (record: number, segment: number, t: number, endSnap: number) => {
    if (t * len[segment] <= endSnap) atCorner(record, 2 * segment);
    else if ((1 - t) * len[segment] <= endSnap) atCorner(record, 2 * segment + 1);
    else {
      const cut = addCut(segment, t);
      if (cut >= 0) join(parent, record, cut);
    }
  };
  const nearest = new Int32Array(2 * n).fill(-1);
  for (let c = 0; c < candRecord.length; c += 1) {
    const record = candRecord[c];
    if (kind[record] === JOINT) {
      if (candDistance[c] <= mergePt) joinOn(record, candSegment[c], candT[c], mergePt);
      continue;
    }
    if (candDistance[c] <= mergePt) joinOn(record, candSegment[c], candT[c], junctionPt);
    const best = nearest[record];
    if (best < 0 || candDistance[c] < candDistance[best] || (candDistance[c] === candDistance[best] && candSegment[c] < candSegment[best])) nearest[record] = c;
  }
  for (let record = 0; record < 2 * n; record += 1) {
    const c = nearest[record];
    if (c >= 0 && candDistance[c] > mergePt) joinOn(record, candSegment[c], candT[c], junctionPt);
  }
  if (overflow) return DENSE;

  // Each segment's cuts in order along it; two within `mergePt` of each other (or of an end) are one vertex.
  const cutStart = new Int32Array(n + 1);
  for (let c = 0; c < cuts; c += 1) if (cutSeg[c] >= 0) cutStart[cutSeg[c] + 1] += 1;
  for (let k = 0; k < n; k += 1) cutStart[k + 1] += cutStart[k];
  const byT = new Int32Array(cutStart[n]);
  const place = cutStart.slice(0, n);
  for (let c = 0; c < cuts; c += 1) if (cutSeg[c] >= 0) byT[place[cutSeg[c]]++] = c;
  for (let k = 0; k < n; k += 1) {
    if (cutStart[k + 1] === cutStart[k]) continue;
    sortRange(byT, cutStart[k], cutStart[k + 1], (a, b) => cutT[a] - cutT[b] || a - b);
    let previousT = 0, previousRecord = 2 * k;
    for (let e = cutStart[k]; e < cutStart[k + 1]; e += 1) {
      const c = byT[e];
      if ((cutT[c] - previousT) * len[k] <= mergePt) join(parent, previousRecord, 2 * n + c);
      previousT = cutT[c];
      previousRecord = 2 * n + c;
    }
    if ((1 - previousT) * len[k] <= mergePt) join(parent, previousRecord, 2 * k + 1);
  }

  // Vertices: one per set of records, where its surest member says.
  const records = 2 * n + cuts;
  const vertexOf = new Int32Array(records).fill(-1);
  const vx: number[] = [], vy: number[] = [], vKind: number[] = [];
  for (let r = 0; r < records; r += 1) {
    const root = find(parent, r);
    let v = vertexOf[root];
    if (v < 0) {
      v = vertexOf[root] = vx.length;
      vx.push(recX[r]); vy.push(recY[r]); vKind.push(kind[r]);
    } else if (kind[r] > vKind[v]) {
      vx[v] = recX[r]; vy[v] = recY[r]; vKind[v] = kind[r];
    }
  }
  const vertices = vx.length;
  const vertexAt = (record: number) => vertexOf[find(parent, record)];

  // Pieces: between consecutive vertices along each segment, each once.
  if (n + cuts > limits.edges) return DENSE;
  const pieces = edgeSet(n + cuts);
  // A piece of a segment an end of which was moved onto another's vertex: it may now lie along another segment.
  const movedPiece = new Uint8Array(n + cuts);
  for (let k = 0; k < n; k += 1) {
    let previous = vertexAt(2 * k);
    const moved = vx[previous] !== s[4 * k] || vy[previous] !== s[4 * k + 1] ||
      vx[vertexAt(2 * k + 1)] !== s[4 * k + 2] || vy[vertexAt(2 * k + 1)] !== s[4 * k + 3];
    for (let e = cutStart[k]; e <= cutStart[k + 1]; e += 1) {
      const v = e < cutStart[k + 1] ? vertexAt(2 * n + byT[e]) : vertexAt(2 * k + 1);
      if (v !== previous && moved) movedPiece[pieces.add(previous, v)] = 1;
      else if (v !== previous) pieces.add(previous, v);
      previous = v;
    }
  }

  // Edges: a moved piece cut at every vertex lying on its body (within `mergePt`). Snapping can lay a segment along a
  // wall that other ends cut (the same wall drawn twice, a hair apart): without this, the two would overlap, not meet.
  const x = Float64Array.from(vx), y = Float64Array.from(vy);
  // Vertices in a grid of half the cell: a piece is short beside the cells of a dense drawing.
  const vertexGrid = gridOver(bx0, by0, bx1, by1, cell / 2);
  const cells = vertexGrid.columns * vertexGrid.rows;
  const vertexStart = new Int32Array(cells + 1);
  for (let v = 0; v < vertices; v += 1) vertexStart[vertexGrid.cellOf(x[v], y[v]) + 1] += 1;
  for (let at = 0; at < cells; at += 1) vertexStart[at + 1] += vertexStart[at];
  const vertexInCell = new Int32Array(vertices);
  const vertexFill = vertexStart.slice(0, cells);
  for (let v = 0; v < vertices; v += 1) vertexInCell[vertexFill[vertexGrid.cellOf(x[v], y[v])]++] = v;
  const splitStart = new Int32Array(pieces.count + 1);
  const splitVertex: number[] = [], splitT: number[] = [];
  const stamp = new Int32Array(vertices).fill(-1);
  let checks = 0;
  for (let e = 0; e < pieces.count; e += 1) {
    const u = pieces.u[e], v = pieces.v[e];
    const dx = x[v] - x[u], dy = y[v] - y[u], length2 = dx * dx + dy * dy;
    if (movedPiece[e] === 1) vertexGrid.forEachCellAlong(x[u], y[u], x[v], y[v], mergePt, (at) => {
      for (let q = vertexStart[at]; q < vertexStart[at + 1]; q += 1) {
        const w = vertexInCell[q];
        if (w === u || w === v || stamp[w] === e) continue;
        stamp[w] = e;
        checks += 1;
        const t = ((x[w] - x[u]) * dx + (y[w] - y[u]) * dy) / length2;
        if (!(t > 0 && t < 1)) continue;
        const ex = x[w] - (x[u] + t * dx), ey = y[w] - (y[u] + t * dy);
        if (ex * ex + ey * ey > merge2) continue;
        splitVertex.push(w);
        splitT.push(t);
      }
    });
    splitStart[e + 1] = splitVertex.length;
    if (checks + pairs > limits.candidatePairs || splitVertex.length + pieces.count > limits.edges) return DENSE;
  }
  const edges = edgeSet(pieces.count + splitVertex.length);
  const along = new Int32Array(splitVertex.length);
  for (let q = 0; q < along.length; q += 1) along[q] = q;
  for (let e = 0; e < pieces.count; e += 1) {
    let previous = pieces.u[e];
    if (splitStart[e + 1] > splitStart[e]) {
      sortRange(along, splitStart[e], splitStart[e + 1], (a, b) => splitT[a] - splitT[b] || splitVertex[a] - splitVertex[b]);
      for (let q = splitStart[e]; q < splitStart[e + 1]; q += 1) {
        edges.add(previous, splitVertex[along[q]]);
        previous = splitVertex[along[q]];
      }
    }
    edges.add(previous, pieces.v[e]);
  }
  const edgeCount = edges.count, edgeU = edges.u, edgeV = edges.v;
  const degree = new Int32Array(vertices + 1);
  for (let e = 0; e < edgeCount; e += 1) {
    degree[edgeU[e] + 1] += 1;
    degree[edgeV[e] + 1] += 1;
  }
  for (let v = 0; v < vertices; v += 1) degree[v + 1] += degree[v];
  const offsetsV = degree;
  const halfEdges = offsetsV[vertices];
  const to0 = new Int32Array(halfEdges), twin0 = new Int32Array(halfEdges);
  const slot = offsetsV.slice(0, vertices);
  for (let e = 0; e < edgeCount; e += 1) {
    const a = slot[edgeU[e]]++, b = slot[edgeV[e]]++;
    to0[a] = edgeV[e]; to0[b] = edgeU[e];
    twin0[a] = b; twin0[b] = a;
  }
  // Each vertex's half-edges by angle, ties by target.
  const angle0 = new Float64Array(halfEdges);
  const from = new Int32Array(halfEdges);
  for (let v = 0; v < vertices; v += 1) {
    for (let k = offsetsV[v]; k < offsetsV[v + 1]; k += 1) {
      from[k] = v;
      angle0[k] = pseudoAngle(x[to0[k]] - x[v], y[to0[k]] - y[v]);
    }
  }
  const order = new Int32Array(halfEdges);
  for (let k = 0; k < halfEdges; k += 1) order[k] = k;
  const byAngle = (a: number, b: number) => angle0[a] - angle0[b] || to0[a] - to0[b];
  for (let v = 0; v < vertices; v += 1) if (offsetsV[v + 1] - offsetsV[v] > 1) sortRange(order, offsetsV[v], offsetsV[v + 1], byAngle);
  const moved = new Int32Array(halfEdges);
  for (let k = 0; k < halfEdges; k += 1) moved[order[k]] = k;
  const to = new Int32Array(halfEdges), twin = new Int32Array(halfEdges), angle = new Float64Array(halfEdges);
  for (let k = 0; k < halfEdges; k += 1) {
    to[moved[k]] = to0[k];
    twin[moved[k]] = moved[twin0[k]];
    angle[moved[k]] = angle0[k];
  }

  // Connected components, and their boxes.
  const group = new Int32Array(vertices);
  for (let v = 0; v < vertices; v += 1) group[v] = v;
  for (let e = 0; e < edgeCount; e += 1) join(group, edgeU[e], edgeV[e]);
  const component = new Int32Array(vertices).fill(-1);
  const idOf = new Int32Array(vertices).fill(-1);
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
    cycles[c] += (offsetsV[v + 1] - offsetsV[v]) / 2 - 1;
  }
  return { x, y, offsets: offsetsV, from, to, twin, angle, component, boxes: Float64Array.from(box), components,
    closes: Uint8Array.from(cycles, (excess) => (excess >= 0 ? 1 : 0)), mark: new Int32Array(vertices).fill(-1) };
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
function boundaryLoops(graph: Graph, start: number, budget: { steps: number }): number[][] | typeof DENSE {
  const walk: number[] = [];
  let k = start;
  do {
    if (--budget.steps < 0) return DENSE;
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

/** The face round the click, under rule 2 of the module comment, with the micro-face rule of rule 4. */
function faceAround(graph: Graph, click: PlanPagePoint, window: Box, rules: DrawnSurfaceRules, budget: { steps: number }): Face {
  const { x, y, from, to, components } = graph;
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
    const loops = boundaryLoops(graph, startTowards(graph, click, bestEdge[c], bestT[c]), budget);
    if (loops === DENSE) return { kind: "dense" };
    let chosen: number[] | null = null, chosenArea = Infinity;
    for (const loop of loops) {
      const area = twiceArea(graph, loop) / 2;
      if (!(area > 0) || area >= chosenArea) continue;
      const flat = loop.flatMap((v) => [x[v], y[v]]);
      if (!pointInRing(click, flat, 0, loop.length)) continue;
      chosen = loop;
      chosenArea = area;
    }
    if (!chosen) continue;
    if (chosenArea < rules.minAreaPt2) {
      const [bx0, by0, bx1, by1] = graph.boxes.subarray(4 * c, 4 * c + 4);
      const symbol = bx1 - bx0 <= rules.symbolBoxPt && by1 - by0 <= rules.symbolBoxPt &&
        bx0 >= window.x0 && by0 >= window.y0 && bx1 <= window.x1 && by1 <= window.y1;
      if (symbol) continue;
      return { kind: "tooSmall" };
    }
    const points = chosen.map((v) => ({ x: x[v], y: y[v] }));
    const box: Box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const point of points) {
      box.x0 = Math.min(box.x0, point.x); box.y0 = Math.min(box.y0, point.y);
      box.x1 = Math.max(box.x1, point.x); box.y1 = Math.max(box.y1, point.y);
    }
    return { kind: "loop", points, area: chosenArea, box };
  }
  return { kind: "none" };
}

function ringArea(points: readonly PlanPagePoint[]) {
  let twice = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index], b = points[(index + 1) % points.length];
    twice += a.x * b.y - b.x * a.y;
  }
  return twice / 2;
}

/** A ring of more than PLAN_TRACE_LIMITS.points vertices brought under it within the area budget (rule 5); null when none does. */
function fitOutline(ring: readonly PlanPagePoint[], size: PlanPageSize, rules: DrawnSurfaceRules): PlanPagePoint[] | null {
  const drawn = Math.abs(ringArea(ring));
  const normalised = ring.map((point) => fromPagePoint(point, size));
  // At scale 1 a pixel is a point: the tolerance reads in page points. The area is the measure: no budget on lengths.
  for (let tolerancePx = 0.05; tolerancePx <= rules.maxSimplifyPt + 1e-9; tolerancePx *= 2) {
    const kept = simplifyStroke(normalised, { size, scale: 1, tolerancePx, closed: true, lengthBudget: 1e9 });
    if (kept.length > PLAN_TRACE_LIMITS.points) continue;
    const page = kept.map((point) => toPagePoint(point, size));
    return Math.abs(Math.abs(ringArea(page)) - drawn) <= rules.areaBudget * drawn ? page : null;
  }
  return null;
}

/** The zone's loop as the shape kept (rule 5), checked as a tracé is. */
function keptOutline(loop: readonly PlanPagePoint[], click: PlanPagePoint, size: PlanPageSize, rules: DrawnSurfaceRules): DrawnSurfaceResult {
  let ring = withoutCollinear(loop, true);
  const [first, last] = [ring[0], ring[ring.length - 1]];
  if (ring.length > 1 && first.x === last.x && first.y === last.y) ring = ring.slice(0, -1);
  if (ring.length < 3) return refuse("tooSmall");
  if (ring.length > PLAN_TRACE_LIMITS.points) {
    const fitted = fitOutline(ring, size, rules);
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
    const normal = fromPagePoint(point, size);
    const kept = { x: clamp01(normal.x), y: clamp01(normal.y) };
    const previous = points[points.length - 1];
    if (!previous || previous.x !== kept.x || previous.y !== kept.y) points.push(kept);
  }
  if (points.length > 1 && points[0].x === points[points.length - 1].x && points[0].y === points[points.length - 1].y) points.pop();
  if (points.length < 3) return refuse("tooSmall");
  const shape = { kind: "surface" as const, points };
  if (points.length > PLAN_TRACE_LIMITS.points || planTraceShapeProblem(shape) !== null) return refuse("tooDetailed");
  const flat = points.flatMap((point) => [point.x * size.width, point.y * size.height]);
  if (!pointInRing(click, flat, 0, points.length)) return refuse("onStroke");
  return { ok: true, shape, areaPt2: areaInSquarePoints(points, size), vertexCount: points.length };
}
