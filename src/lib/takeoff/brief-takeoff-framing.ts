import { z } from "zod";

import { reopenDeducedPlanCandidates } from "@/lib/takeoff/preparation-from-dossier";
import {
  changeTakeoffObjective, getTakeoffObjectives, scopeForSelectedPlans, takeoffPreparationSchema,
  takeoffCalibrationReferenceLineSchema, takeoffCombinedObjectiveSchema, takeoffSingleObjectiveSchema, type TakeoffPreparation,
} from "@/lib/takeoff/preparation";

import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { compareDimension, dimensionSpan, toLengthMetres } from "@/lib/takeoff/vectors/scale";

export const briefTakeoffCalibrationSchema = z.strictObject({
  documentId: z.string().uuid(),
  page: z.number().int().positive(),
  referenceLength: z.number().positive(),
  referenceUnit: z.enum(["m", "cm", "mm"]),
  referenceLine: takeoffCalibrationReferenceLineSchema,
  declaredDenominator: z.number().positive().optional(),
});
export type BriefTakeoffCalibration = z.infer<typeof briefTakeoffCalibrationSchema>;
export type BriefTakeoffCalibrationTarget = {
  documentId: string;
  name: string;
  page: number;
  requireSinglePagePdf: boolean;
};

export function checkBriefTakeoffScale(calibration: BriefTakeoffCalibration) {
  const span = dimensionSpan(calibration.referenceLine.points);
  const metres = toLengthMetres(calibration.referenceLength, calibration.referenceUnit);
  const denominator = metres / pointsToMetres(span, 1);
  if (!Number.isFinite(denominator) || denominator <= 0) return null;
  const declared = calibration.declaredDenominator;
  const comparison = declared === undefined ? null
    : compareDimension("", metres, pointsToMetres(span, declared), 0);
  return { span, denominator, comparison };
}

const objective = z.union([takeoffSingleObjectiveSchema, takeoffCombinedObjectiveSchema]);

export const briefTakeoffChoiceSchema = z.strictObject({
  objective,
  explicitDimensions: z.boolean().optional(),
  unit: z.string().trim().min(1).max(40).optional(),
  useSavedPreparation: z.literal(true).optional(),
}).refine(({ unit, explicitDimensions, useSavedPreparation }) =>
  !useSavedPreparation || (unit === undefined && explicitDimensions === undefined));
export type BriefTakeoffChoice = z.infer<typeof briefTakeoffChoiceSchema>;

export const briefTakeoffFramingSchema = z.strictObject({
  choice: briefTakeoffChoiceSchema,
  preparation: takeoffPreparationSchema,
  preparationRevision: z.number().int().positive().nullable(),
});
export type BriefTakeoffFraming = z.infer<typeof briefTakeoffFramingSchema>;

const planUnits = { count: "u", measure_length: "m", measure_area: "m²" } as const;

export function scopeBriefTakeoffDraft(saved: TakeoffPreparation, planIds: readonly string[]) {
  const draft = structuredClone(saved);
  draft.destination = { kind: "analysis_only", estimate_version_id: null, reviewer: null, confirmed: true };
  reopenDeducedPlanCandidates(draft.sources);
  const selected = new Set(planIds);
  draft.sources = draft.sources.filter((source) => source.kind !== "plan" || selected.has(source.document_id));
  for (const plan of draft.sources.filter((source) => source.kind === "plan")) {
    plan.active = true;
    delete plan.alternate_of;
  }
  draft.scope = scopeForSelectedPlans(draft.scope, draft.sources);
  return draft;
}

export function buildBriefTakeoffFraming(draft: TakeoffPreparation, choice: BriefTakeoffChoice, preparationRevision: number | null): BriefTakeoffFraming {
  const objectives = getTakeoffObjectives(choice.objective);
  const known = getTakeoffObjectives(draft.objective);
  const same = known.length === objectives.length && known.every((value) => objectives.includes(value));
  const { conventions } = changeTakeoffObjective(draft, choice.objective);
  if (choice.objective === "measure_all") {
    return { choice, preparation: { ...draft, objective: choice.objective, objective_confirmed: true, conventions }, preparationRevision };
  }

  const geometry = objectives.includes("measure_length") || objectives.includes("measure_area");
  if (choice.explicitDimensions && geometry) {
    conventions.measurement_basis = "dimensioned";
    conventions.calibration = null;
  } else if (!geometry) {
    conventions.measurement_basis = "documented";
    conventions.calibration = null;
  }
  if (!Array.isArray(choice.objective)) {
    const defaultUnit = Object.hasOwn(planUnits, choice.objective) ? planUnits[choice.objective as keyof typeof planUnits] : null;
    conventions.unit = choice.unit ?? (same ? conventions.unit : defaultUnit) ?? defaultUnit;
  }
  conventions.confirmed = true;
  return { choice, preparation: { ...draft, objective: choice.objective, objective_confirmed: true, conventions }, preparationRevision };
}
