import { changeTakeoffObjective, getTakeoffObjectives, type TakeoffObjective,
  type TakeoffPreparation, type TakeoffSpecificObjective } from "@/lib/takeoff/preparation";

const MEASUREMENT_UNITS: Partial<Record<TakeoffSpecificObjective, string>> = { count: "u", measure_length: "m", measure_area: "m²" };

export function preparationObjective(draft: TakeoffPreparation, objective: TakeoffObjective) {
  const next = changeTakeoffObjective(draft, objective);
  const conventions = next.conventions;
  if (objective === "estimate") delete conventions.unit_mode;
  if (objective && objective !== "measure_all" && objective !== "estimate") {
    const geometry = getTakeoffObjectives(objective).some((value) => value === "measure_length" || value === "measure_area");
    conventions.uncertainty_policy = draft.conventions.uncertainty_policy ?? "report_missing";
    if (!Array.isArray(objective)) {
      const unit = MEASUREMENT_UNITS[objective];
      conventions.unit = unit ?? null;
      if (!unit) conventions.unit_mode = "per_item";
    }
    if (!geometry) {
      conventions.measurement_basis = "documented";
      conventions.calibration = null;
    } else if (conventions.measurement_basis === "unknown" || conventions.measurement_basis === "documented") {
      conventions.measurement_basis = "documentary_evidence";
    }
  }
  return next;
}
