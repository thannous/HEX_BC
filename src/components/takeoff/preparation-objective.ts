import { changeTakeoffObjective, getTakeoffObjectives, TAKEOFF_SPECIFIC_OBJECTIVES, type TakeoffObjective,
  type TakeoffPreparation, type TakeoffSpecificObjective } from "@/lib/takeoff/preparation";

const MEASUREMENT_UNITS: Partial<Record<TakeoffSpecificObjective, string>> = { count: "u", measure_length: "m", measure_area: "m²" };

/** One measurement checked or not among the `selected` ones: a single one keeps its own stored shape, none is null. */
export function toggledObjective(selected: readonly string[], value: TakeoffSpecificObjective, checked: boolean): TakeoffObjective {
  const next = TAKEOFF_SPECIFIC_OBJECTIVES.filter(entry => entry === value ? checked : selected.includes(entry));
  return next.length > 1 ? next : next[0] ?? null;
}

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
