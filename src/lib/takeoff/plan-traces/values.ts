import type { PlanTraceHandScale, PlanTraceMeasureShape, PlanTracePoint, PlanTraceShape } from "@/lib/takeoff/plan-traces/contracts";
import { areaInSquarePoints, lengthInPoints, planTraceShapeProblem, surfaceWithTip, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { planTraceScale, planTraceScaleLabel, type PlanTraceScale } from "@/lib/takeoff/plan-traces/scale";
import { pointsToMetres, squarePointsToSquareMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { plural } from "@/lib/text/plural";

/**
 * The value of a tracé: derived, every time, from its points, the page's size in points and the scale it may use.
 * Nothing lets a caller state one. A refusal carries its sentence; a value its scale's provenance.
 */

export type PlanTraceMeasure = "length" | "surface";
type UsableScale = Extract<PlanTraceScale, { usable: true }>;

export type PlanTraceValue =
  | { measure: "length"; metres: number; scale: UsableScale }
  | { measure: "surface"; squareMetres: number; scale: UsableScale }
  | { measure: PlanTraceMeasure; refused: string };

export type PlanTraceValueContext = { scale: VectorPageRecord["scale"] | null; hand: PlanTraceHandScale | null; size: PlanPageSize };

/** A length's metres or a surface's square metres; null for ink and notes, which carry no value. */
export function planTraceValue(shape: PlanTraceShape, context: PlanTraceValueContext): PlanTraceValue | null {
  if (shape.kind !== "length" && shape.kind !== "surface") return null;
  const problem = planTraceShapeProblem(shape);
  if (problem) return { measure: shape.kind, refused: problem };
  return measureValue(shape, context);
}

/** A moving tip can change the scale zone. Reuse only the open path check, never the scale or the value. */
export function previewSurface(laid: readonly PlanTracePoint[], context: PlanTraceValueContext) {
  const outline = surfaceWithTip(laid);
  return (tip: PlanTracePoint | null) => {
    const points = outline(tip);
    return points ? measureValue({ kind: "surface", points }, context) : null;
  };
}

function measureValue(shape: PlanTraceMeasureShape, context: PlanTraceValueContext): PlanTraceValue {
  const scale = planTraceScale({ ...context, shape });
  if (!scale.usable) return { measure: shape.kind, refused: scale.sentence };
  return valueAt(shape, context.size, scale);
}

/**
 * The value of a shape at a scale already answered: what a stroke in progress shows under the pen (its scale asked once
 * at its start, its points growing). A shape still too short to mean anything reads zero.
 */
export function valueAt(shape: PlanTraceMeasureShape, size: PlanPageSize, scale: UsableScale): PlanTraceValue {
  if (shape.kind === "length") return { measure: "length", metres: pointsToMetres(lengthInPoints(shape.points, size), scale.denominator), scale };
  return { measure: "surface", squareMetres: squarePointsToSquareMetres(areaInSquarePoints(shape.points, size), scale.denominator), scale };
}

const FIGURE = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** « 12,45 m », « 36,20 m² »; a refused value reads « — ». */
export function formatPlanTraceValue(value: PlanTraceValue) {
  if ("refused" in value) return "—";
  return value.measure === "length" ? `${FIGURE.format(value.metres)} m` : `${FIGURE.format(value.squareMetres)} m²`;
}

/** A value with its scale in words, for a list a screen reader reads: « 12,45 m, page vérifiée · 1/50 ». */
export function describePlanTraceValue(value: PlanTraceValue) {
  return "refused" in value ? `sans valeur : ${value.refused}` : `${formatPlanTraceValue(value)}, ${planTraceScaleLabel(value.scale)}`;
}

const provenanceKey = (scale: UsableScale) => planTraceScaleLabel(scale);

export type PlanTraceSum =
  | { measure: PlanTraceMeasure; total: number; counted: number; leftOut: number; provenances: string[]; mixed: boolean;
      note: string | null }
  | { refused: string };

export const PLAN_TRACE_SUM_REFUSALS = {
  empty: "Sélectionnez des longueurs ou des surfaces pour en faire la somme.",
  units: "Des longueurs et des surfaces ne s’additionnent pas : sélectionnez des tracés d’une seule sorte.",
  none: "Aucun des tracés sélectionnés n’a de valeur : posez l’échelle avant d’en faire la somme.",
} as const;

/**
 * The sum of a set of lengths or of surfaces: one unit; the values whose scale was refused are left out and counted;
 * values at scales of different provenance are added but the sum says it mixes them (a value posed by hand beside a
 * verified one is not as sure as either).
 */
export function sumPlanTraceValues(values: readonly PlanTraceValue[]): PlanTraceSum {
  if (values.length === 0) return { refused: PLAN_TRACE_SUM_REFUSALS.empty };
  const measures = new Set(values.map((value) => value.measure));
  if (measures.size > 1) return { refused: PLAN_TRACE_SUM_REFUSALS.units };
  const measure = values[0].measure;
  const valued = values.flatMap((value) => ("refused" in value ? [] : [value]));
  if (valued.length === 0) return { refused: PLAN_TRACE_SUM_REFUSALS.none };
  const total = valued.reduce((sum, value) => sum + (value.measure === "length" ? value.metres : value.measure === "surface" ? value.squareMetres : 0), 0);
  const provenances = [...new Set(valued.map((value) => provenanceKey(value.scale)))];
  const leftOut = values.length - valued.length;
  const notes = [
    provenances.length > 1 ? `Somme de mesures à des échelles différentes : ${provenances.join(" ; ")}.` : null,
    leftOut > 0 ? `${plural(leftOut, "tracé sans valeur n’est pas compté", "tracés sans valeur ne sont pas comptés")}.` : null,
  ].filter((note): note is string => note !== null);
  return { measure, total, counted: valued.length, leftOut, provenances, mixed: provenances.length > 1, note: notes.length ? notes.join(" ") : null };
}
