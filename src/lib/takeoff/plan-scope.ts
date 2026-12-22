import { reconcileTakeoffPageTriageStatuses } from "./page-triage";
import { MAX_TAKEOFF_PLAN_AREAS, type TakeoffPlanArea } from "./plan-areas";
import type { TakeoffPreparation, TakeoffPreparationSource as Plan } from "./preparation";
import { measurementPages } from "./scope-restrictions";

export type PlanScopeChoice = NonNullable<Plan["plan_scope"]> | "excluded";
export const planScopeLabels = {
  whole: "Plan entier", zone: "Zones et exclusions", reference: "Référence uniquement", excluded: "Exclure du métré",
} satisfies Record<PlanScopeChoice, string>;

/** Natural reference views cannot be turned into measurements by changing their scope. */
export function measurablePlan(plan: Plan) {
  return plan.kind === "plan" && measurementPages({ ...plan, plan_scope: undefined }).length > 0;
}

export function isPdfPlan(plan: Pick<Plan, "mime_type" | "document_name">) {
  return plan.mime_type === "application/pdf" || /\.pdf$/i.test(plan.document_name);
}

export function canDrawPlan(plan: Plan) {
  return measurablePlan(plan) && isPdfPlan(plan);
}

export function planScopeChoice(plan: Plan, scope: TakeoffPreparation["scope"]): PlanScopeChoice {
  if (!plan.active) return "excluded";
  if (!measurementPages(plan).length) return "reference";
  return plan.plan_scope === "zone" || scope.plan_areas?.some(area => area.document_id === plan.document_id)
    ? "zone" : "whole";
}

/** Park outlines with their own PDF while it is excluded, read in full or used as a reference.
 * Restored contours still pass the page and digest checks before a launch. */
export function changePlanScope(draft: TakeoffPreparation, id: string, choice: PlanScopeChoice) {
  const plan = draft.sources.find(source => source.document_id === id);
  if (!plan || plan.kind !== "plan" || (choice === "whole" && !measurablePlan(plan))
    || (choice === "zone" && !canDrawPlan(plan))) return draft;
  const current = draft.scope.plan_areas ?? [];
  const own = current.filter(area => area.document_id === id);
  const active = choice !== "excluded";
  const next = { ...plan, active, confirmed: false };
  if (!active) delete next.alternate_of;
  else next.plan_scope = choice;
  let areas = current;
  if (choice === "zone") {
    if (own.length) delete next.plan_scope;
    else if (plan.saved_plan_areas?.length) {
      const restored = plan.saved_plan_areas.filter(area => area.document_id === id);
      if (current.length + restored.length > MAX_TAKEOFF_PLAN_AREAS) return draft;
      areas = [...current, ...restored];
      delete next.saved_plan_areas;
      // Once drawn, the active contours carry the choice. A reread of another page stays whole.
      if (restored.length) delete next.plan_scope;
    }
  } else if (own.length) {
    areas = current.filter(area => area.document_id !== id);
    next.saved_plan_areas = own;
    if (!active) next.plan_scope = "zone";
  }
  return {
    ...draft, scope: { ...draft.scope, plan_areas: areas, confirmed: false },
    sources: draft.sources.map(source => source === plan ? reconcileTakeoffPageTriageStatuses(next) : source),
  };
}

/** All drawing entry points update the same document choice, including removal of its last contour. */
export function changePlanAreas(draft: TakeoffPreparation, areas: TakeoffPlanArea[]): TakeoffPreparation {
  const before = draft.scope.plan_areas ?? [];
  const changed = new Set([...before.filter(area => !areas.includes(area)), ...areas.filter(area => !before.includes(area))]
    .map(area => area.document_id));
  return { ...draft, scope: { ...draft.scope, plan_areas: areas, confirmed: false },
    sources: draft.sources.map(plan => {
      if (!changed.has(plan.document_id)) return plan;
      const next = { ...plan, confirmed: false };
      const own = areas.filter(area => area.document_id === plan.document_id);
      if (own.length) delete next.plan_scope;
      else next.plan_scope = "whole";
      return next;
    }) };
}
