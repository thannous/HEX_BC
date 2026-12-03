import { z } from "zod";

import { reopenDeducedPlanCandidates } from "@/lib/takeoff/preparation-from-dossier";
import {
  changeTakeoffObjective, getTakeoffObjectives, takeoffPreparationSchema,
  takeoffCombinedObjectiveSchema, takeoffSingleObjectiveSchema, type TakeoffPreparation,
} from "@/lib/takeoff/preparation";

const objective = z.union([takeoffSingleObjectiveSchema, takeoffCombinedObjectiveSchema]);

export const briefTakeoffChoiceSchema = z.strictObject({
  objective,
  explicitDimensions: z.boolean().optional(),
  unit: z.string().trim().min(1).max(40).optional(),
});
export type BriefTakeoffChoice = z.infer<typeof briefTakeoffChoiceSchema>;

export const briefTakeoffFramingSchema = z.strictObject({
  objective,
  conventions: takeoffPreparationSchema.shape.conventions,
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
  return draft;
}

export function buildBriefTakeoffFraming(draft: TakeoffPreparation, choice: BriefTakeoffChoice, preparationRevision: number | null): BriefTakeoffFraming {
  const objectives = getTakeoffObjectives(choice.objective);
  const known = getTakeoffObjectives(draft.objective);
  const same = known.length === objectives.length && known.every((value) => objectives.includes(value));
  const { conventions } = changeTakeoffObjective(draft, choice.objective);
  if (choice.objective === "measure_all") return { objective: choice.objective, conventions, preparationRevision };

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
  return { objective: choice.objective, conventions, preparationRevision };
}

export function applyBriefTakeoffFraming(draft: TakeoffPreparation, framing: BriefTakeoffFraming) {
  return { ...draft, objective: framing.objective, objective_confirmed: true, conventions: framing.conventions };
}
