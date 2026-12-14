import { PLAN_TRACE_LIMITS } from "@/lib/takeoff/plan-traces/contracts";
import { DRAWN_RUN_RULES, fitToLimit, polylineLength, withoutCollinear, type DrawnRun, type DrawnRunCore } from "@/lib/takeoff/plan-traces/drawn-run";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import type { PlanPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_STROKE_LENGTH_BUDGET } from "@/lib/takeoff/plan-traces/simplify";

/**
 * The rules and refusals of the selection tools built on the run index (drawn-selection.ts): page points, as the index.
 * Each threshold is justified where it is used, and pinned by a case of the fictional plans in the tests beside.
 */

export const DRAWN_SELECTION_RULES = {
  /** Runs listed under the pointer, and segments looked at to find them (a pointer on a hatch meets dozens). */
  candidates: { runs: 8, segments: 400 },
  /**
   * A vertex of a run is a turn to snap to when the run turns there by at least this. A flattened arc turns by a few
   * degrees at each chord: its chords are no target; an elbow drawn as one corner, or as two chords of 45°, is.
   */
  snap: { turnDeg: 30 },
  path: {
    /** Other ways listed beside the shortest, and how much longer than it one may be to be listed. */
    alternatives: 3,
    alternativeRatio: 1.5,
    /** Points of passage between the two ends. */
    via: 8,
    /** Junctions one search may leave (each a few runs walked), over the shortest way and its alternatives. */
    expansions: 6_000,
    /** Runs a style's network may keep known between two searches before it is read afresh. */
    cachedRuns: 20_000,
  },
  /** Runs of one style taken together: past it, a refusal (a pen used for hatching or a title block, not a network). */
  sameStyle: { runs: 2_000 },
  axis: {
    /**
     * Distance between the two faces of a pipe drawn as two edges, on the page. Under 1.5 pt (0.5 mm) two strokes of a
     * plan read as one line; past 36 pt (12.7 mm), a DN 600 at 1:50, two parallel lines are a wall or a trench, not
     * the faces of one pipe.
     */
    minWidthPt: 1.5,
    maxWidthPt: 36,
    /** Two faces are parallel within this sine (3.4°): a reducer's slanted faces still pair over a short stretch. */
    parallelSin: 0.06,
    /** A face followed may turn this much from the axis between two probes (the chords of a flattened bend). */
    faceTurnDeg: 40,
    /** A face found again lies within this share of half the width (plus the slack) of where it was expected. */
    widthTolerance: 0.3,
    widthSlackPt: 0.5,
    /** A face may break for an opening (a branch) at most this many widths plus the slack, the other face going on. */
    openingWidths: 3,
    openingSlackPt: 2,
    /** Both faces must run together over at least this many widths (and this length) for a pair to be credible. */
    minPairedWidths: 2,
    minPairedPt: 6,
    /**
     * A stroke of the pen across the pair between its ends, at least this many degrees off the axis and reaching this
     * share of the width beyond it on each side, joins two pipes (a riser between two mains, a branch from one to the
     * other): no pipe has its own pen drawn across its inside, but at its caps.
     */
    rungDeg: 45,
    rungReach: 0.4,
    /** A bend of the two faces: their next legs parallel within this many degrees. */
    elbowParallelDeg: 6,
    /** Probes of one walk, each way. */
    steps: 20_000,
    /** How far past a vertex a probe looks, beyond the single precision the strokes are kept in. */
    epsilonPt: 0.05,
  },
} as const;

export const DRAWN_SELECTION_REFUSALS = {
  noStart: "Aucun trait dessiné sous le premier point : rapprochez-le d’un trait ou tracez à la main.",
  noEnd: "Aucun trait dessiné sous le dernier point : rapprochez-le d’un trait ou tracez à la main.",
  noVia: "Aucun trait dessiné sous un point de passage : rapprochez-le d’un trait ou retirez-le.",
  tooManyVia: "Trop de points de passage pour un seul chemin : prenez-le en plusieurs fois.",
  notConnected: "Ces points ne sont pas sur un même réseau dessiné d’un même style : prenez chaque trait à part ou tracez à la main.",
  samePoint: "Les deux points tombent au même endroit du réseau : écartez-les.",
  tooFar: "Le chemin entre ces points est trop long à chercher sur ce plan : ajoutez un point de passage ou tracez par morceaux.",
  tooManyRuns: "Trop de traits de ce style sur la page pour les prendre ensemble : prenez-les un par un.",
  overlappingRuns: "Deux parcours se chevauchent. Prenez les tronçons séparément pour éviter de les compter deux fois.",
  incomplete: "Le suivi s’est arrêté avant la fin d’un trait. Tracez-le à la main pour mesurer toute sa longueur.",
  /** A run, an axis or a way that no simplification within PLAN_STROKE_LENGTH_BUDGET brings under the tracé's limit. */
  tooDetailed: "Ce trait est trop détaillé pour être suivi d’un clic : tracez par-dessus.",
  /** Runs of a pen left out of « Tous les traits de ce style » for the same reason; `{count}` filled by the screen. */
  tooDetailedLeftOutOne: "{count} trait de ce style est trop détaillé pour être suivi d’un clic : il n’est pas sélectionné, tracez-le par-dessus.",
  tooDetailedLeftOutMany: "{count} traits de ce style sont trop détaillés pour être suivis d’un clic : ils ne sont pas sélectionnés, tracez-les par-dessus.",
} as const;

/**
 * A point lies on a run's polyline within this: twice the tolerance its collinear vertices were dropped with. A piece of
 * a segment past a tee lies the reach of the tee away from the run that stops there, which is not on it.
 */
export const ON_RUN_PT = 2 * DRAWN_RUN_RULES.collinearPt;

/** What the selection modules share: the index's core, and the strokes it reads. */
export type SelectionContext = { core: DrawnRunCore; strokes: DrawnStrokes; exclusion?: import("./drawn-exclusion").ExclusionReader };

export type FittedPolyline = {
  points: PlanPagePoint[];
  length: number;
  simplified: DrawnRun["simplified"];
  /** No simplification within PLAN_STROKE_LENGTH_BUDGET of the printed length fits the tracé's limit: never offered. */
  unfit: boolean;
};

/**
 * A polyline found by a selection tool, as a run is handed back: collinear vertices dropped, under the tracé's limit,
 * or `unfit`. `lost`: length the runs it is made of already lost to their own fitting; the printed length is the
 * polyline's plus that, and the whole may lose at most PLAN_STROKE_LENGTH_BUDGET of it (two fittings never add up).
 */
export function fitPolyline(points: readonly PlanPagePoint[], strokes: DrawnStrokes, lost = 0): FittedPolyline {
  let kept = withoutCollinear(points, false);
  const length = polylineLength(kept);
  let simplified: DrawnRun["simplified"] = null;
  let unfit = false;
  if (kept.length > PLAN_TRACE_LIMITS.points) {
    const before = kept.length;
    const fitted = fitToLimit(kept, strokes.pageSize);
    if (fitted) {
      kept = fitted;
      simplified = { pointsBefore: before, lengthBefore: length, lengthChange: polylineLength(kept) - length };
      const printed = length + lost;
      unfit = printed - polylineLength(kept) > PLAN_STROKE_LENGTH_BUDGET * printed;
    } else unfit = true;
  }
  return { points: kept, length: polylineLength(kept), simplified, unfit };
}

/** Whether a sorted list of segment ids holds one. */
export function holdsSegment(sorted: readonly number[], segment: number): boolean {
  let low = 0, high = sorted.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (sorted[middle] === segment) return true;
    if (sorted[middle] < segment) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

/**
 * Match all the vertices to a tenth of a point, independent of direction. Two mirror routes can have the same
 * ends, length and middle. Only a second drawing of the same route should disappear from the selection.
 */
export function runKey(run: Pick<DrawnRun, "styleIndex" | "points" | "length">): string {
  const at = (point: PlanPagePoint) => `${Math.round(point.x * 10)},${Math.round(point.y * 10)}`;
  const vertices = run.points.map(at);
  const forward = vertices.join(";");
  const backward = vertices.reverse().join(";");
  return `${run.styleIndex}|${Math.round(run.length * 10)}|${forward < backward ? forward : backward}`;
}
