import type { ImageSize } from "@/lib/affaires/plan-revision-overlay";
import {
  changedRegion,
  preservesPhysicalScale,
  projectRevisionShape,
  type RevisionRaster,
  type TransferRow,
} from "@/lib/affaires/revision-transfer";
import type { Affine } from "@/lib/cad/geometry";
import type { MeasurementShape, XY } from "@/lib/takeoff/measurement-shapes";
import type { PlanTraceHandScale, PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import {
  areaInSquarePoints,
  perimeterInPoints,
  planTraceShapeProblem,
  toPagePoint,
  type PlanPagePoint,
  type PlanPageSize,
} from "@/lib/takeoff/plan-traces/geometry";
import {
  HAND_COORDINATE_DECIMALS,
  HAND_MEASURE_SENTENCES,
  SAME_PATH_TOLERANCE_PT,
  samePlanPath,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { overlappedSurfaces, surfaceShares } from "@/lib/takeoff/plan-traces/trace-overlap";
import { PLAN_TRACE_SCALE_REFUSALS } from "@/lib/takeoff/plan-traces/scale";
import { planTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { distanceToSegment, pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

/**
 * Pure geometric projection and classification of manual `takeoff_plan_traces`
 * from Indice A onto Indice B using the confirmed pixel registration and changed-ink mask.
 */

export const HAND_TRACE_TRANSFER_SENTENCES = {
  transferable: "Intact — reportable",
  alreadyPresent: "Déjà présent sur le nouvel indice",
  frozen: "Poste déjà envoyé au devis",
  outOfFrame: "Tracé hors du nouveau cadre.",
  changedRegion: "Modification sur le tracé ou dans la zone.",
  unverifiedScale: "L’échelle physique du nouvel indice reste à vérifier.",
} as const;

export type HandTraceTransferStatus = "transferable" | "already_present" | "frozen" | "review";

export type HandTraceTransferSource = {
  id: string;
  itemId: string;
  itemLabel: string;
  expectedUnit: string | null;
  kind: "length" | "surface";
  origin: "hand" | "drawing";
  points: readonly PlanTracePoint[];
  value: PlanTraceValue;
  sourcePageSize: PlanPageSize;
};

export type ExistingTargetHandTrace = {
  id: string;
  itemId: string;
  kind: "length" | "surface";
  points: readonly PlanTracePoint[];
};

export type ProjectedHandTrace = {
  source: HandTraceTransferSource;
  status: HandTraceTransferStatus;
  statusReason: string;
  /** Geometric/scale review sentence (null when the geometry & physical scale are intact). */
  review: string | null;
  /** Rounded valid target points in [0, 1], ready for `edit_takeoff_plan_traces`; null if out of frame or geometrically invalid. */
  projectedPoints: PlanTracePoint[] | null;
  /** Target shape for PDF rendering & review ledger. */
  projectedShape: MeasurementShape | null;
};

const COORD_SCALE = 10 ** HAND_COORDINATE_DECIMALS;

export function roundTraceCoordinate(value: number): number {
  const rounded = Math.round(value * COORD_SCALE) / COORD_SCALE;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function roundTracePoint(point: PlanTracePoint): PlanTracePoint {
  return { x: roundTraceCoordinate(point.x), y: roundTraceCoordinate(point.y) };
}

function distanceToClosedOutline(point: PlanPagePoint, page: readonly PlanPagePoint[]): number {
  let best = Infinity;
  for (let index = 0; index < page.length; index += 1) {
    const a = page[index];
    const b = page[(index + 1) % page.length];
    best = Math.min(best, distanceToSegment(point, { x0: a.x, y0: a.y, x1: b.x, y1: b.y }));
  }
  return best;
}

/**
 * Whether two closed surface polygons on a page represent the same outline within `tolerance` points,
 * invariant to starting vertex and winding direction.
 */
export function samePlanSurface(
  a: readonly PlanTracePoint[],
  b: readonly PlanTracePoint[],
  size: PlanPageSize,
  tolerance = SAME_PATH_TOLERANCE_PT,
): boolean {
  if (a.length < 3 || b.length < 3) return false;
  const perimeterA = perimeterInPoints(a, size);
  const perimeterB = perimeterInPoints(b, size);
  if (Math.abs(perimeterA - perimeterB) > 2 * tolerance) return false;
  const areaA = areaInSquarePoints(a, size);
  const areaB = areaInSquarePoints(b, size);
  if (Math.abs(areaA - areaB) > tolerance * Math.max(perimeterA, perimeterB, 1)) return false;
  const pageA = a.map((entry) => toPagePoint(entry, size));
  const pageB = b.map((entry) => toPagePoint(entry, size));
  const lies = (from: readonly PlanPagePoint[], on: readonly PlanPagePoint[]) =>
    from.every((point) => distanceToClosedOutline(point, on) <= tolerance);
  return lies(pageA, pageB) && lies(pageB, pageA);
}

function toSourceShape(trace: Pick<HandTraceTransferSource, "kind" | "points">): MeasurementShape {
  const coords = trace.points.map((point): XY => [point.x, point.y]);
  if (trace.kind === "length") {
    return { lines: coords.length ? [coords] : [], polygons: [] };
  }
  // Repeat the first vertex so `changedRegion` checks the closing edge of the surface as well.
  const closedRing = coords.length ? [...coords, coords[0]] : [];
  return { lines: [], polygons: closedRing.length ? [[closedRing]] : [] };
}

function extractProjectedPoints(
  kind: "length" | "surface",
  shape: MeasurementShape,
  vertexCount: number,
): PlanTracePoint[] {
  const raw =
    kind === "length"
      ? (shape.lines[0] ?? [])
      : (shape.polygons[0]?.[0] ?? []).slice(0, vertexCount);
  return raw.map(([x, y]) => ({ x, y }));
}

function shapeFromPoints(kind: "length" | "surface", points: readonly PlanTracePoint[]): MeasurementShape {
  const coords = points.map((point): XY => [point.x, point.y]);
  if (kind === "length") {
    return { lines: [coords], polygons: [] };
  }
  return { lines: [], polygons: [[[...coords, coords[0]]]] };
}

function allPointsFinite(points: readonly PlanTracePoint[]): boolean {
  return points.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
}

function allPointsInUnitFrame(points: readonly PlanTracePoint[]): boolean {
  return points.every(
    (point) =>
      Number.isFinite(point.x) &&
      Number.isFinite(point.y) &&
      point.x >= 0 &&
      point.x <= 1 &&
      point.y >= 0 &&
      point.y <= 1,
  );
}

function sourceSiteSize(trace: Pick<HandTraceTransferSource, "value" | "sourcePageSize">): ImageSize | null {
  if ("refused" in trace.value) return null;
  const denominator = trace.value.scale.denominator;
  if (!(denominator > 0) || !(trace.sourcePageSize.width > 0) || !(trace.sourcePageSize.height > 0)) {
    return null;
  }
  return {
    width: pointsToMetres(trace.sourcePageSize.width, denominator),
    height: pointsToMetres(trace.sourcePageSize.height, denominator),
  };
}

function isAlreadyPresentOnTarget(
  trace: Pick<HandTraceTransferSource, "itemId" | "kind">,
  projectedPoints: readonly PlanTracePoint[],
  existingTargetTraces: readonly ExistingTargetHandTrace[],
  comparisonSize: PlanPageSize,
): boolean {
  const targetItem = trace.itemId.toLowerCase();
  return existingTargetTraces.some((existing) => {
    if (existing.itemId.toLowerCase() !== targetItem || existing.kind !== trace.kind) {
      return false;
    }
    return trace.kind === "length"
      ? samePlanPath(projectedPoints, existing.points, comparisonSize)
      : samePlanSurface(projectedPoints, existing.points, comparisonSize);
  });
}

export type ProjectHandTracesParams = {
  traces: readonly HandTraceTransferSource[];
  source: ImageSize;
  target: ImageSize;
  raster: RevisionRaster;
  registration: Affine;
  changed?: (shape: MeasurementShape) => boolean;
  siteTarget: ImageSize | null;
  targetPageSize?: PlanPageSize | null;
  targetScale?: VectorPageRecord["scale"] | null;
  targetHandScale?: PlanTraceHandScale | null;
  /** When true (target is sealed in DB), require `planTraceValue` on Indice B's scale/handScale so no unmeasurable trace is marked transferable. */
  enforceTargetTraceScale?: boolean;
  /** Scale status from `inspectRevisionScale` for unsealed PDF-only previews. */
  targetInspectStatus?: "verified" | "format" | null;
  existingTargetTraces?: readonly ExistingTargetHandTrace[];
  sentItemIds?: readonly string[];
};

/**
 * Project every source hand trace onto Indice B and classify it as
 * `transferable`, `already_present`, `frozen`, or `review`.
 */
export function projectHandTracesForRevision(params: ProjectHandTracesParams): ProjectedHandTrace[] {
  const validFrames =
    Number.isFinite(params.source.width) &&
    params.source.width > 0 &&
    Number.isFinite(params.source.height) &&
    params.source.height > 0 &&
    Number.isFinite(params.target.width) &&
    params.target.width > 0 &&
    Number.isFinite(params.target.height) &&
    params.target.height > 0;
  if (!validFrames) {
    return params.traces.map((trace) => ({
      source: trace,
      status: "review",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.outOfFrame,
      review: HAND_TRACE_TRANSFER_SENTENCES.outOfFrame,
      projectedPoints: null,
      projectedShape: null,
    }));
  }

  const intersects = params.changed ?? changedRegion(params.raster);
  const existing = params.existingTargetTraces ?? [];
  const surfaces = existing.filter((trace) => trace.kind === "surface");
  const sentSet = new Set((params.sentItemIds ?? []).map((id) => id.toLowerCase()));

  return params.traces.map((trace) => {
    const sourceShape = toSourceShape(trace);
    const projected = projectRevisionShape(
      sourceShape,
      params.source,
      params.target,
      params.raster,
      params.registration,
      intersects,
    );
    const rawPoints = extractProjectedPoints(trace.kind, projected.shape, trace.points.length);
    const finite = allPointsFinite(rawPoints);
    const inFrame = finite && allPointsInUnitFrame(rawPoints);
    const roundedPoints = inFrame ? rawPoints.map(roundTracePoint) : null;

    let review: string | null = !inFrame
      ? HAND_TRACE_TRANSFER_SENTENCES.outOfFrame
      : projected.review;

    let validProjectedPoints: PlanTracePoint[] | null = null;
    if (roundedPoints && allPointsInUnitFrame(roundedPoints)) {
      const minPoints = trace.kind === "length" ? 2 : 3;
      const problem =
        roundedPoints.length < minPoints
          ? HAND_TRACE_TRANSFER_SENTENCES.outOfFrame
          : planTraceShapeProblem({ kind: trace.kind, points: roundedPoints });
      if (problem) {
        review = problem;
      } else {
        validProjectedPoints = roundedPoints;
      }
    }

    const comparisonSize = params.targetPageSize ?? trace.sourcePageSize;

    if (review === null) {
      const siteSource = sourceSiteSize(trace);
      if (params.enforceTargetTraceScale && validProjectedPoints) {
        const targetValue = planTraceValue(
          { kind: trace.kind, points: validProjectedPoints },
          {
            scale: params.targetScale ?? null,
            hand: params.targetHandScale ?? null,
            size: comparisonSize,
          },
        );
        if (!targetValue || "refused" in targetValue) {
          review =
            targetValue && "refused" in targetValue
              ? targetValue.refused
              : HAND_TRACE_TRANSFER_SENTENCES.unverifiedScale;
        } else {
          const effectiveSiteTarget =
            comparisonSize.width > 0 && comparisonSize.height > 0 && targetValue.scale.denominator > 0
              ? {
                  width: pointsToMetres(comparisonSize.width, targetValue.scale.denominator),
                  height: pointsToMetres(comparisonSize.height, targetValue.scale.denominator),
                }
              : params.siteTarget;
          const scalePreserved = Boolean(
            siteSource &&
              effectiveSiteTarget &&
              preservesPhysicalScale(
                params.source,
                params.target,
                siteSource,
                effectiveSiteTarget,
                params.registration,
              ),
          );
          if (!scalePreserved) {
            review = HAND_TRACE_TRANSFER_SENTENCES.unverifiedScale;
          }
        }
      } else if (trace.kind === "length" && params.targetInspectStatus === "format") {
        review = PLAN_TRACE_SCALE_REFUSALS.format_only;
      } else {
        const scalePreserved = Boolean(
          siteSource &&
            params.siteTarget &&
            preservesPhysicalScale(
              params.source,
              params.target,
              siteSource,
              params.siteTarget,
              params.registration,
            ),
        );
        if (!scalePreserved) {
          review = HAND_TRACE_TRANSFER_SENTENCES.unverifiedScale;
        }
      }
    }

    const projectedShape = validProjectedPoints
      ? shapeFromPoints(trace.kind, validProjectedPoints)
      : finite
        ? projected.shape
        : null;

    const alreadyPresent =
      validProjectedPoints !== null &&
      existing.length > 0 &&
      isAlreadyPresentOnTarget(trace, validProjectedPoints, existing, comparisonSize);

    if (alreadyPresent) {
      return {
        source: trace,
        status: "already_present",
        statusReason: HAND_TRACE_TRANSFER_SENTENCES.alreadyPresent,
        review,
        projectedPoints: validProjectedPoints,
        projectedShape,
      };
    }

    if (review !== null) {
      return {
        source: trace,
        status: "review",
        statusReason: review,
        review,
        projectedPoints: validProjectedPoints,
        projectedShape,
      };
    }

    if (sentSet.has(trace.itemId.toLowerCase())) {
      return {
        source: trace,
        status: "frozen",
        statusReason: HAND_TRACE_TRANSFER_SENTENCES.frozen,
        review: null,
        projectedPoints: validProjectedPoints,
        projectedShape,
      };
    }

    if (params.enforceTargetTraceScale && trace.kind === "surface" && validProjectedPoints) {
      // The confirmed batch writes in preview order. A blocked surface must not prevent the other traces from transferring.
      const own = surfaces.filter((other) => other.itemId.toLowerCase() === trace.itemId.toLowerCase());
      if (own.length && overlappedSurfaces(surfaceShares(validProjectedPoints, own, comparisonSize)).length) {
        return { source: trace, status: "review", statusReason: HAND_MEASURE_SENTENCES.fillOverlap,
          review: HAND_MEASURE_SENTENCES.fillOverlap, projectedPoints: validProjectedPoints, projectedShape };
      }
      surfaces.push({ id: trace.id, itemId: trace.itemId, kind: trace.kind, points: validProjectedPoints });
    }
    return {
      source: trace,
      status: "transferable",
      statusReason: HAND_TRACE_TRANSFER_SENTENCES.transferable,
      review: null,
      projectedPoints: validProjectedPoints,
      projectedShape,
    };
  });
}

/**
 * Convert a projected manual hand trace into a `TransferRow` so `makeRevisionTransferPdf`
 * draws it (green when intact, orange when flagged) and records it in `mergeone-report-metre.json`.
 */
export function handTraceToTransferRow(entry: ProjectedHandTrace): TransferRow {
  const quantity =
    "refused" in entry.source.value
      ? null
      : entry.source.value.measure === "length"
        ? Math.round(entry.source.value.metres * 100) / 100
        : Math.round(entry.source.value.squareMetres * 100) / 100;
  const unit = entry.source.kind === "length" ? "m" : "m²";
  const review =
    entry.status === "transferable"
      ? null
      : entry.status === "already_present"
        ? entry.review
        : entry.statusReason;

  return {
    itemId: entry.source.itemId,
    answerId: "",
    label: entry.source.itemLabel,
    quantity,
    unit,
    geometryId: null,
    shape: entry.projectedShape,
    review,
    sourceKind: "hand_trace",
    traceId: entry.source.id,
  };
}
