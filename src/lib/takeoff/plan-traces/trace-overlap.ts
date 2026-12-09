import { difference, intersection, union } from "polyclip-ts";

import { PLAN_TRACE_LIMITS, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { areaInSquarePoints, planTraceShapeProblem, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import { roomOutlineIntersectionPieces } from "@/lib/takeoff/vectors/room-outlines";

/**
 * Whether a tracé about to be kept measures again what a tracé already kept on the same page measures, for any poste:
 * a run traced twice, a run of one poste laid over another's, a room counted in two postes. Pure: the server runs it on
 * every add before the database's command (authoritative, server.ts), the screen before it sends (HandMeasuresScope).
 *
 * Lengths are compared with lengths, surfaces with surfaces; a run drawn across a room is no double count.
 *
 * - Two runs overlap where one runs within TRACE_OVERLAP.lateralMm of paper of the other over at least
 *   TRACE_OVERLAP.minCommonMm of paper, continuously. Distances are taken on the sheet, not in metres: the tolerance is
 *   what a pen, a finger with the snap or a followed stroke can put on the same printed line, whatever the scale, and a
 *   page without a scale is compared all the same.
 *   · 0,5 mm of paper: two strokes followed on one printed line coincide (0 mm); a vertex laid with the snap sits on the
 *     stroke. Two pipes drawn side by side (EF beside ECS) are drawn at least a line's width plus a gap apart: 5 cm at
 *     1/50 is 1 mm of paper, twice the tolerance. At 1/100 the same 5 cm would be 0,5 mm: such pipes are not drawn that
 *     close at that scale (they would print as one line).
 *   · 10 mm of paper (50 cm at 1/50, 1 m at 1/100): a crossing shares 2 × 0,5 / sin(angle) mm (1 mm square on, 5,8 mm
 *     at 10°); a branch leaving a run, or two runs traced end to end that a finger made meet a few millimetres early,
 *     share less. Shorter double counts are missed on purpose: a warning that cries wolf on every junction is ignored.
 *   The common part of two runs is measured along the new one, beside the other between the perpendiculars at its ends
 *   (cut there, a run keeps every point the other does not measure), stretches less than twice the tolerance apart
 *   joined (a turn of the other run); it is the union of what every tracé covers (two tracés over one stretch count it
 *   once), and a tracé is named only for its own continuous stretches of the minimum.
 * - Two surfaces overlap by the rule of « Remplir une zone » (D88): the pieces they share, a band no thicker than
 *   HAND_FILL_OVERLAP_MIN_THICKNESS_PT left aside (a neighbour traced a few points over the wall), unless that piece holds
 *   most of either; overlapping when one surface shares HAND_FILL_OVERLAP_MIN_SHARE of the smaller area, or the surfaces
 *   together that share of the new one.
 * - A surface over a surface of its own poste is refused, as D88 refuses a zone filled there, whether filled from the
 *   drawing or traced by hand (owner's decision, 2026-12-09): never kept, even « quand même ». Every other overlap (a
 *   length traced twice for one poste, anything over another poste's tracé) is a warning the member decides.
 *
 * Nothing here reaches the plan reader, the assistant or a model: these are the estimator's own measures.
 */
export const TRACE_OVERLAP = {
  /** Two runs closer than this on the paper are on one line (see above). Business value, awaiting the owner's validation. */
  lateralMm: 0.5,
  /** The least continuous common length that counts (see above). Business value, awaiting the owner's validation. */
  minCommonMm: 10,
  /**
   * What is left of a run once its common part is taken out, kept when at least this long: less is a sliver between two
   * common parts or past the other run's end (5 cm at 1/50), never a run of its own.
   */
  trimLeastMm: 1,
} as const;

/**
 * The share of the smaller of two areas (the zone's, a surface's) they must have in common for the zone to overlap that
 * surface, or of the zone the surfaces must cover together: a room traced by hand a few points over its wall into the
 * neighbour shares far less. Business value awaiting the owner's validation (the batch room detection has none to
 * reuse: it lists any overlap from 0,01 m² and leaves out a room covered over half its floor). D88.
 */
export const HAND_FILL_OVERLAP_MIN_SHARE = 0.1;

/**
 * The mean thickness, in page points, a piece shared with a surface must exceed to count (twice its area over its
 * perimeter: a band's depth, half a square's side): about 2 mm of paper, a wall drawn at 1/100, the hand snap's 6 pixels
 * at 1:1. A neighbour traced a few points over the wall lays a thinner band along the zone's edge, which a corridor or
 * a closet would hold as a large share. Business value awaiting the owner's validation. D88.
 */
export const HAND_FILL_OVERLAP_MIN_THICKNESS_PT = 6;

const LATERAL_PT = TRACE_OVERLAP.lateralMm / MM_PER_POINT;
const MIN_COMMON_PT = TRACE_OVERLAP.minCommonMm / MM_PER_POINT;
const TRIM_LEAST_PT = TRACE_OVERLAP.trimLeastMm / MM_PER_POINT;
/** Float noise on lengths along a run, in page points. */
const EPSILON_PT = 1e-6;

export type OverlapKind = "length" | "surface";
/** A tracé already kept on the page (any poste). */
export type OverlapTrace = { id: string; itemId: string; kind: OverlapKind; points: readonly PlanTracePoint[] };
/** A tracé about to be kept, and how it was laid. */
export type OverlapAdd = OverlapTrace & { origin: "hand" | "drawing" };

/** What a tracé about to be kept shares with one tracé already there. */
export type TraceOverlapWith = {
  traceId: string;
  itemId: string;
  samePoste: boolean;
  kind: OverlapKind;
  /** Page points along the new run, or square page points. */
  shared: number;
  /** Where, for the plan: stretches of the new run, or outlines of the shared pieces (normalised points). */
  pieces: PlanTracePoint[][];
};

export type TraceOverlapCheck = {
  /** The add's identity. */
  id: string;
  kind: OverlapKind;
  with: TraceOverlapWith[];
  /** What the add shares with all of them, counted once: page points, or square page points. */
  shared: number;
  /** D88: a surface (filled or traced by hand) over a surface of its own poste. Never kept. */
  refused: boolean;
  /**
   * The add without what it shares (one tracé per piece left), or null when nothing would be left or the shape cannot be
   * cut into plain tracés (a surface around another, which would leave a hole).
   */
  trimmed: PlanTracePoint[][] | null;
};

type Pt = { x: number; y: number };
const onPage = (points: readonly PlanTracePoint[], size: PlanPageSize): Pt[] => points.map((point) => ({ x: point.x * size.width,
  y: point.y * size.height }));
const clampUnit = (value: number) => Math.min(1, Math.max(0, value));
const offPage = (point: Pt, size: PlanPageSize): PlanTracePoint => ({ x: clampUnit(point.x / size.width), y: clampUnit(point.y / size.height) });

/**
 * The part [lo, hi] of a segment (from `a`, along the unit `u`, `length` long) that runs beside the segment q0 q1 within
 * `r` of it: its crossing with the band of half-width `r` along q0 q1, between the perpendiculars at its ends (a convex
 * set: one interval). Not beyond those ends: the common part of two runs stops where the shorter ends, so a run cut of it
 * keeps every point the other does not measure. A point (q0 = q1) holds the disc of radius `r`. Null when it misses.
 */
function bandSpan(a: Pt, u: Pt, length: number, q0: Pt, q1: Pt, r: number): [number, number] | null {
  const spans: Array<[number, number]> = [];
  const span = Math.hypot(q1.x - q0.x, q1.y - q0.y);
  if (!(span > 0)) {
    const dx = a.x - q0.x, dy = a.y - q0.y;
    const half = u.x * dx + u.y * dy;
    const discriminant = half * half - (dx * dx + dy * dy - r * r);
    if (discriminant >= 0) spans.push([-half - Math.sqrt(discriminant), -half + Math.sqrt(discriminant)]);
  } else {
    const v = { x: (q1.x - q0.x) / span, y: (q1.y - q0.y) / span };
    const ax = a.x - q0.x, ay = a.y - q0.y;
    let lo = -Infinity, hi = Infinity;
    // base + slope × t within [min, max]: along q0 q1 within its length, across it within r.
    const keep = (base: number, slope: number, min: number, max: number) => {
      if (Math.abs(slope) < 1e-12) {
        if (base < min || base > max) hi = -Infinity;
        return;
      }
      const t0 = (min - base) / slope, t1 = (max - base) / slope;
      lo = Math.max(lo, Math.min(t0, t1));
      hi = Math.min(hi, Math.max(t0, t1));
    };
    keep(ax * v.x + ay * v.y, u.x * v.x + u.y * v.y, 0, span);
    keep(-ax * v.y + ay * v.x, -u.x * v.y + u.y * v.x, -r, r);
    if (lo <= hi) spans.push([lo, hi]);
  }
  if (!spans.length) return null;
  const lo = Math.max(0, spans[0]![0]);
  const hi = Math.min(length, spans[0]![1]);
  return hi > lo ? [lo, hi] : null;
}

/**
 * Disjoint intervals in order; two closer than twice the tolerance are one: at a turn of the other run, a run beside it
 * on the outer side leaves the band of one leg a little before it enters the next one's.
 */
function merged(intervals: Array<[number, number]>) {
  const sorted = [...intervals].sort((left, right) => left[0] - right[0]);
  const out: Array<[number, number]> = [];
  for (const [lo, hi] of sorted) {
    const last = out[out.length - 1];
    if (last && lo <= last[1] + 2 * LATERAL_PT + EPSILON_PT) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

/** A run's vertices on the page and where each sits along it (page points from its start). */
function along(points: readonly PlanTracePoint[], size: PlanPageSize) {
  const at = onPage(points, size);
  const cumulative = [0];
  for (let index = 1; index < at.length; index += 1) {
    cumulative.push(cumulative[index - 1]! + Math.hypot(at[index]!.x - at[index - 1]!.x, at[index]!.y - at[index - 1]!.y));
  }
  return { at, cumulative, total: cumulative[cumulative.length - 1] ?? 0 };
}

/** The side of a cell of the segment index: 20 mm of paper, a few cells per run's leg. */
const CELL_PT = 20 / MM_PER_POINT;

/** A segment cut into pieces of at most one cell, for the index (a long diagonal costs its length, not its box's area). */
function piecesOf(a: Pt, b: Pt): Array<[Pt, Pt]> {
  const count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / CELL_PT));
  return Array.from({ length: count }, (_, index): [Pt, Pt] => [
    { x: a.x + ((b.x - a.x) * index) / count, y: a.y + ((b.y - a.y) * index) / count },
    { x: a.x + ((b.x - a.x) * (index + 1)) / count, y: a.y + ((b.y - a.y) * (index + 1)) / count },
  ]);
}

/**
 * The legs of the runs already compared with, each listed in the cells its pieces' boxes meet: a leg of a new run meets
 * only the legs of the cells round it, so a page of hundreds of runs costs what lies near the new one.
 */
class SegmentIndex {
  private readonly cells = new Map<string, number[]>();
  readonly legs: Array<{ owner: number; q0: Pt; q1: Pt }> = [];

  add(owner: number, points: readonly Pt[]) {
    for (let index = 1; index < points.length; index += 1) {
      const id = this.legs.push({ owner, q0: points[index - 1]!, q1: points[index]! }) - 1;
      for (const [a, b] of piecesOf(points[index - 1]!, points[index]!)) {
        this.visit(a, b, 0, (key) => {
          const list = this.cells.get(key);
          if (!list) this.cells.set(key, [id]);
          else if (list[list.length - 1] !== id) list.push(id);
        });
      }
    }
  }

  /** The legs within `margin` of the boxes of a leg's pieces. */
  near(a: Pt, b: Pt, margin: number) {
    const found = new Set<number>();
    for (const [p, q] of piecesOf(a, b)) this.visit(p, q, margin, (key) => { for (const id of this.cells.get(key) ?? []) found.add(id); });
    return found;
  }

  private visit(a: Pt, b: Pt, margin: number, each: (key: string) => void) {
    for (let cx = Math.floor((Math.min(a.x, b.x) - margin) / CELL_PT); cx <= Math.floor((Math.max(a.x, b.x) + margin) / CELL_PT); cx += 1) {
      for (let cy = Math.floor((Math.min(a.y, b.y) - margin) / CELL_PT); cy <= Math.floor((Math.max(a.y, b.y) + margin) / CELL_PT); cy += 1) {
        each(`${cx},${cy}`);
      }
    }
  }
}

/**
 * For each run of the index near a run, the stretches of that run (page points along it) that lie within
 * TRACE_OVERLAP.lateralMm of it, each continuous stretch kept when at least TRACE_OVERLAP.minCommonMm long.
 */
function commonStretches(run: ReturnType<typeof along>, index: SegmentIndex) {
  const byOwner = new Map<number, Array<[number, number]>>();
  for (let leg = 1; leg < run.at.length; leg += 1) {
    const a = run.at[leg - 1]!, b = run.at[leg]!;
    const length = run.cumulative[leg]! - run.cumulative[leg - 1]!;
    if (!(length > 0)) continue;
    const u = { x: (b.x - a.x) / length, y: (b.y - a.y) / length };
    for (const id of index.near(a, b, LATERAL_PT)) {
      const { owner, q0, q1 } = index.legs[id]!;
      const span = bandSpan(a, u, length, q0, q1, LATERAL_PT);
      if (!span) continue;
      const list = byOwner.get(owner) ?? [];
      list.push([run.cumulative[leg - 1]! + span[0], run.cumulative[leg - 1]! + span[1]]);
      byOwner.set(owner, list);
    }
  }
  const kept = new Map<number, Array<[number, number]>>();
  for (const [owner, intervals] of byOwner) {
    const stretches = merged(intervals).filter(([lo, hi]) => hi - lo + EPSILON_PT >= MIN_COMMON_PT);
    if (stretches.length) kept.set(owner, stretches);
  }
  return kept;
}

/** The part of a run from `lo` to `hi` page points along it, as normalised points. */
function stretchOf(run: ReturnType<typeof along>, lo: number, hi: number, size: PlanPageSize): PlanTracePoint[] {
  const pointAt = (distance: number): Pt => {
    for (let index = 1; index < run.at.length; index += 1) {
      const start = run.cumulative[index - 1]!, end = run.cumulative[index]!;
      if (distance <= end || index === run.at.length - 1) {
        const share = end > start ? Math.min(1, Math.max(0, (distance - start) / (end - start))) : 0;
        const a = run.at[index - 1]!, b = run.at[index]!;
        return { x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share };
      }
    }
    return run.at[0]!;
  };
  const inside = run.at.filter((_, index) => run.cumulative[index]! > lo + EPSILON_PT && run.cumulative[index]! < hi - EPSILON_PT);
  return [pointAt(lo), ...inside, pointAt(hi)].map((point) => offPage(point, size));
}

/** A run against the runs of the index (`owners`: the tracé each of the index's owners is). */
function lengthCheck(add: OverlapAdd, run: ReturnType<typeof along>, index: SegmentIndex, owners: readonly OverlapTrace[],
  size: PlanPageSize): TraceOverlapCheck | null {
  const found: TraceOverlapWith[] = [];
  const all: Array<[number, number]> = [];
  for (const [owner, stretches] of [...commonStretches(run, index)].sort(([left], [right]) => left - right)) {
    const other = owners[owner]!;
    all.push(...stretches);
    found.push({ traceId: other.id, itemId: other.itemId, samePoste: other.itemId === add.itemId, kind: "length",
      shared: stretches.reduce((sum, [lo, hi]) => sum + hi - lo, 0), pieces: stretches.map(([lo, hi]) => stretchOf(run, lo, hi, size)) });
  }
  if (!found.length) return null;
  const common = merged(all);
  const left: PlanTracePoint[][] = [];
  let from = 0;
  for (const [lo, hi] of [...common, [run.total, run.total] as [number, number]]) {
    if (lo - from >= TRIM_LEAST_PT) left.push(stretchOf(run, from, lo, size));
    from = Math.max(from, hi);
  }
  const trimmed = left.filter((points) => planTraceShapeProblem({ kind: "length", points }) === null);
  return { id: add.id, kind: "length", with: found, shared: common.reduce((sum, [lo, hi]) => sum + hi - lo, 0), refused: false,
    trimmed: trimmed.length ? trimmed : null };
}

type Ring = Array<[number, number]>;
const ringOf = (points: readonly PlanTracePoint[], size: PlanPageSize): Ring => points.map((point): [number, number] =>
  [point.x * size.width, point.y * size.height]);
const boxOf = (ring: Ring) => ring.reduce((box, [x, y]) => ({ x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x),
  y1: Math.max(box.y1, y) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
/** A ring as polyclip gives it (closed: its first point again at the end) back to a tracé's points. */
const openRing = (ring: Ring, size: PlanPageSize) => {
  const last = ring.length > 1 && ring[0]![0] === ring[ring.length - 1]![0] && ring[0]![1] === ring[ring.length - 1]![1]
    ? ring.slice(0, -1) : ring;
  return last.map(([x, y]) => offPage({ x, y }, size));
};
const ringPerimeter = (ring: Ring) => ring.reduce((sum, point, index) => {
  const next = ring[(index + 1) % ring.length]!;
  return sum + Math.hypot(next[0] - point[0], next[1] - point[1]);
}, 0);
const ringArea = (ring: Ring) => Math.abs(ring.reduce((sum, [x, y], index) => {
  const [nx, ny] = ring[(index + 1) % ring.length]!;
  return sum + x * ny - nx * y;
}, 0)) / 2;
// The same relative tolerance as the SQL writer for strict and inclusive thresholds on floating-point areas.
const SURFACE_RELATIVE_EPSILON = 1e-12;
const exceeds = (value: number, threshold: number) => value > threshold * (1 + SURFACE_RELATIVE_EPSILON);
const enoughShare = (shared: number, area: number) =>
  area > 0 && shared >= area * HAND_FILL_OVERLAP_MIN_SHARE * (1 - SURFACE_RELATIVE_EPSILON);

/** A piece of a surface too thin to count: a band no thicker than HAND_FILL_OVERLAP_MIN_THICKNESS_PT. */
const band = (area: number, perimeter: number) => !exceeds(2 * area, HAND_FILL_OVERLAP_MIN_THICKNESS_PT * perimeter);

/**
 * What a zone shares with each surface whose box meets its own, the D88 way: the pieces that count (thicker than a
 * band, or holding most of the surface or of the zone) and their area. A clipping that fails shares nothing.
 */
export function surfaceShares(zone: readonly PlanTracePoint[], surfaces: ReadonlyArray<{ points: readonly PlanTracePoint[] }>,
  size: PlanPageSize) {
  const ring = ringOf(zone, size);
  const zoneBox = boxOf(ring);
  const zoneArea = areaInSquarePoints(zone, size);
  const shares = surfaces.map((surface) => {
    const outline = ringOf(surface.points, size);
    const box = boxOf(outline);
    if (box.x0 >= zoneBox.x1 || box.x1 <= zoneBox.x0 || box.y0 >= zoneBox.y1 || box.y1 <= zoneBox.y0) return { shared: 0, area: 0, rings: [] as Ring[] };
    const area = areaInSquarePoints(surface.points, size);
    try {
      const pieces = roomOutlineIntersectionPieces(ring, outline).filter((piece) => piece.area > 0
        && (!band(piece.area, piece.perimeter) || exceeds(2 * piece.area, Math.min(area, zoneArea))));
      return { shared: pieces.reduce((sum, piece) => sum + piece.area, 0), area, rings: pieces.map((piece) => piece.outline) };
    } catch {
      return { shared: 0, area, rings: [] as Ring[] };
    }
  });
  return { zoneArea, shares };
}

/**
 * Which surfaces a zone overlaps, by their index (D88): those sharing HAND_FILL_OVERLAP_MIN_SHARE of the smaller area;
 * or, when the surfaces together cover that share of the zone, every one that shares a piece that counts.
 */
export function overlappedSurfaces(shares: ReturnType<typeof surfaceShares>) {
  const { zoneArea, shares: list } = shares;
  const alone = list.flatMap((share, index) => {
    const smaller = Math.min(zoneArea, share.area);
    return enoughShare(share.shared, smaller) ? [index] : [];
  });
  const covered = list.reduce((sum, share) => sum + share.shared, 0);
  if (enoughShare(covered, zoneArea)) return list.flatMap((share, index) => (share.shared > 0 ? [index] : []));
  return alone;
}

function surfaceCheck(add: OverlapAdd, others: readonly OverlapTrace[], size: PlanPageSize): TraceOverlapCheck | null {
  const surfaces = others.filter((other) => other.kind === "surface");
  // Refused by its own poste's surfaces alone, as handFillTaken judges a zone: another poste's surface under it adds to the
  // warning, never to the refusal.
  const own = surfaces.filter((other) => other.itemId === add.itemId);
  const refused = own.length > 0 && overlappedSurfaces(surfaceShares(add.points, own, size)).length > 0;
  const shares = surfaceShares(add.points, surfaces, size);
  const hit = overlappedSurfaces(shares);
  if (!hit.length && !refused) return null;
  const found = hit.map((index): TraceOverlapWith => ({ traceId: surfaces[index]!.id, itemId: surfaces[index]!.itemId,
    samePoste: surfaces[index]!.itemId === add.itemId, kind: "surface", shared: shares.shares[index]!.shared,
    pieces: shares.shares[index]!.rings.map((ring) => openRing(ring, size)) }));
  const zone = ringOf(add.points, size);
  const theirs = hit.map((index) => [ringOf(surfaces[index]!.points, size)]);
  let shared = found.reduce((sum, entry) => sum + entry.shared, 0);
  let trimmed: PlanTracePoint[][] | null = null;
  if (refused || !theirs.length) return { id: add.id, kind: "surface", with: found, shared, trimmed, refused };
  try {
    // Counted once where the surfaces overlap each other.
    shared = Math.min(shared, intersection([zone], union(theirs[0]!, ...theirs.slice(1))).reduce((sum, polygon) =>
      sum + polygon.reduce((area, ring, index) => area + (index === 0 ? ringArea(ring as Ring) : -ringArea(ring as Ring)), 0), 0));
    const rest = difference([zone], ...theirs);
    // A piece with a hole (the zone round another surface) is no plain tracé: no cut offered.
    if (rest.every((polygon) => polygon.length === 1)) {
      const kept = rest.map((polygon) => polygon[0] as Ring).filter((ring) => !band(ringArea(ring), ringPerimeter(ring)))
        .map((ring) => openRing(ring, size))
        .filter((points) => points.length >= 3 && points.length <= 1000 && planTraceShapeProblem({ kind: "surface", points }) === null);
      trimmed = kept.length ? kept : null;
    }
  } catch {
    trimmed = null;
  }
  return { id: add.id, kind: "surface", with: found, shared, trimmed, refused };
}

/**
 * The most points a page's tracés and the adds compared with them may hold for the check to run: the page's own bound
 * (PLAN_TRACE_LIMITS.pagePoints), which the database's command enforces on what it keeps. Beyond it the command could not
 * be kept anyway, and the check, bounded by it, is never run on more.
 */
export const TRACE_OVERLAP_MAX_POINTS = PLAN_TRACE_LIMITS.pagePoints;

/** Whether a page's tracés and the adds compared with them hold more points than the check runs on. */
export function overlapCheckTooLarge(adds: ReadonlyArray<{ points: readonly unknown[] }>, live: ReadonlyArray<{ points: readonly unknown[] }>) {
  return [...adds, ...live].reduce((sum, trace) => sum + trace.points.length, 0) > TRACE_OVERLAP_MAX_POINTS;
}

/**
 * Each add that overlaps a tracé kept on its page (`live`, any poste) or an add before it in the same list (a take of
 * several runs), in order; adds that overlap nothing are left out. A tracé with the add's own identity is the same
 * tracé (a command sent again), never an overlap. The runs are indexed by cell, so a page of hundreds of runs costs
 * what lies near each add; the caller keeps the whole under TRACE_OVERLAP_MAX_POINTS (overlapCheckTooLarge).
 */
export function checkTraceOverlaps(adds: readonly OverlapAdd[], live: readonly OverlapTrace[], size: PlanPageSize): TraceOverlapCheck[] {
  const ids = new Set(adds.map((add) => add.id.toLowerCase()));
  const kept = live.filter((trace) => !ids.has(trace.id.toLowerCase()));
  const index = new SegmentIndex();
  const owners: OverlapTrace[] = [];
  const indexed = (trace: OverlapTrace, points: readonly Pt[]) => index.add(owners.push(trace) - 1, points);
  for (const trace of kept) if (trace.kind === "length") indexed(trace, onPage(trace.points, size));
  const surfaces = kept.filter((trace) => trace.kind === "surface");
  const checks: TraceOverlapCheck[] = [];
  for (const add of adds) {
    if (add.kind === "length") {
      const run = along(add.points, size);
      if (!(run.total > 0)) continue;
      const check = lengthCheck(add, run, index, owners, size);
      if (check) checks.push(check);
      indexed(add, run.at);
    } else if (add.points.length >= 3) {
      const check = surfaceCheck(add, surfaces, size);
      if (check) checks.push(check);
      surfaces.push(add);
    }
  }
  return checks;
}
