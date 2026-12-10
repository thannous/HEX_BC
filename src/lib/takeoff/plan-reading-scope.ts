import { conflict } from "@/lib/http/api-response";
import { changeTakeoffObjective, scopeForSelectedPlans, type TakeoffPreparation } from "./preparation";
import type { PlanReadingChoices } from "./plan-reading-choices";

export function scopePlanReading(
  preparation: TakeoffPreparation,
  ids: readonly string[],
  choices?: PlanReadingChoices,
) {
  if (Object.keys(choices?.pages ?? {}).some((id) => !ids.includes(id))) {
    throw conflict("Des pages appartiennent à un autre plan. Rouvrez les réglages.");
  }
  const sources = preparation.sources.map((source) => {
    if (source.kind !== "plan" || !source.active) return source;
    if (!ids.includes(source.document_id)) return { ...source, active: false };
    const pages = choices?.pages[source.document_id];
    if (!pages) return source;
    const count = source.sealed_page_count ?? source.page_count;
    if (
      pages.some(
        (p) =>
          (count !== null && count !== undefined && p > count) || (source.pages.length && !source.pages.includes(p)),
      )
    ) {
      throw conflict("Une page choisie est hors du périmètre confirmé du plan.");
    }
    return { ...source, pages };
  });
  const result = { ...preparation, sources, scope: scopeForSelectedPlans(preparation.scope, sources) };
  const objective = choices?.objective;
  if (!objective || objective === preparation.objective) return result;
  const scoped = changeTakeoffObjective(result, objective);
  scoped.objective_confirmed = true;
  scoped.conventions.confirmed = true;
  if (objective !== "measure_all") {
    scoped.conventions.unit = { count: "u", measure_length: "m", measure_area: "m²" }[objective];
    scoped.conventions.uncertainty_policy ??= "report_missing";
    if (objective === "count") {
      scoped.conventions.measurement_basis = "documented";
      scoped.conventions.calibration = null;
    } else if (["unknown", "documented"].includes(scoped.conventions.measurement_basis)) {
      scoped.conventions.measurement_basis = "documentary_evidence";
    }
  }
  return scoped;
}
