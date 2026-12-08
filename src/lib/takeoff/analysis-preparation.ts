import type { TakeoffAnalysisPreparation } from "@/lib/takeoff/analysis-settings-contract";
import { sayTakeoffReason } from "@/lib/takeoff/launch-reason-copy";
import { describeTakeoffLaunchReason, isTakeoffLaunchReason } from "@/lib/takeoff/launch-request";
import {
  evaluateTakeoffPreparation, getTakeoffObjectives, TAKEOFF_PREPARATION_OBJECTIVES, type TakeoffObjective, type TakeoffPreparation,
} from "@/lib/takeoff/preparation";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION } from "@/lib/takeoff/preparation-from-dossier";
import { describeTakeoffRequestPages } from "@/lib/takeoff/request-activity";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { toLengthMetres } from "@/lib/takeoff/vectors/scale";

/**
 * What a reading launched but not started will read, as its preparation says it: the rows of the reading card before any
 * analysis exists. Each value is said as the preparation says it; one the preparation does not hold yet is null, the card
 * then says « À choisir » and leads to the step that holds it.
 */

/** The list of items the reading will read, as stored for the affaire (`takeoff_list_revisions`). */
export type WaitingReadingList = { itemCount: number; sources: unknown } | null;

const SHORT_MEASURES: Partial<Record<string, string>> = {
  count: "comptages", measure_length: "longueurs", measure_area: "surfaces", extract_quantities: "quantités écrites",
  compare_dpgf: "comparaison à la DPGF", prepare_purchase: "quantités d’achat",
};

const plural = (count: number, one: string, many: string) => `${count} ${count > 1 ? many : one}`;

/** « a, b et c »: the last two joined by « et ». */
function joinWords(words: readonly string[]) {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} et ${words.at(-1)}`;
}

function capitalise(text: string) {
  return text.charAt(0).toLocaleUpperCase("fr") + text.slice(1);
}

/** « Comptages et longueurs », « Tout mesurer ». */
export function describePreparedMeasures(objective: TakeoffObjective) {
  if (!objective) return null;
  if (objective === "measure_all" || objective === "estimate") return TAKEOFF_PREPARATION_OBJECTIVES[objective];
  const words = getTakeoffObjectives(objective).flatMap((value) => SHORT_MEASURES[value] ?? []);
  return words.length ? capitalise(joinWords(words)) : null;
}

/** The scale a pointed cote gives, « 1:50 », when its two lengths say one. */
function pointedScale(calibration: NonNullable<TakeoffPreparation["conventions"]["calibration"]>) {
  const { reference_length: length, reference_unit: unit, measured_span: span, measured_span_unit: spanUnit } = calibration;
  if (!length || !unit || !span || !spanUnit) return null;
  const paperMetres = spanUnit === "pdf_points" ? pointsToMetres(span, 1) : span / 1000;
  const denominator = Math.round(toLengthMetres(length, unit) / paperMetres);
  return Number.isFinite(denominator) && denominator > 0 ? `1:${denominator}` : null;
}

const UNCERTAINTY = { report_missing: "quantité incertaine signalée", allow_estimates: "quantité incertaine estimée" } as const;

/** « Échelles des feuilles · quantité incertaine signalée », « Cote pointée 1:50, page 3 », « Preuves du dossier ». */
export function describePreparedMethod(conventions: TakeoffPreparation["conventions"]) {
  const { calibration } = conventions;
  let basis: string | null;
  switch (conventions.measurement_basis) {
    case "dimensioned": basis = "Échelles des feuilles"; break;
    case "documentary_evidence": basis = "Preuves du dossier"; break;
    case "documented": basis = "Quantités documentaires"; break;
    case "calibrated": {
      const scale = calibration ? pointedScale(calibration) : null;
      basis = calibration?.page ? `Cote pointée${scale ? ` ${scale}` : ""}, page ${calibration.page}` : null;
      break;
    }
    default: basis = null;
  }
  if (!basis) return null;
  const policy = conventions.uncertainty_policy;
  return policy ? `${basis} · ${UNCERTAINTY[policy]}` : basis;
}

/** « Tous les ouvrages des plans retenus », « Lot plomberie · R+1, sauf Local technique »: the preparation's own words. */
export function describePreparedScope(scope: TakeoffPreparation["scope"]) {
  const defaultInclusion = scope.inclusions.length === 1 && scope.inclusions[0] === DEFAULT_DOSSIER_SCOPE_INCLUSION;
  const said = [[...(scope.buildings ?? []), ...scope.lots, ...scope.networks, ...scope.levels, ...scope.zones,
    ...(defaultInclusion ? [] : scope.inclusions)].join(" · ") || "tous les ouvrages des plans retenus",
  scope.exclusions.length ? `sauf ${scope.exclusions.join(" · ")}` : ""].filter(Boolean).join(", ");
  return said.charAt(0).toLocaleUpperCase("fr") + said.slice(1);
}

/** « 11 plans », « 1 plan · pages 3, 4 », « 11 plans, dont 2 sur certaines pages ». */
export function describePreparedPlans(preparation: TakeoffPreparation, selectedPlanIds: ReadonlySet<string> | null) {
  const plans = preparation.sources.filter((source) => source.kind === "plan" && source.active
    && (!selectedPlanIds || selectedPlanIds.has(source.document_id)));
  if (plans.length === 0) return null;
  const restricted = plans.filter((source) => source.pages.length > 0);
  if (restricted.length === 0) return plural(plans.length, "plan", "plans");
  if (plans.length === 1) return `1 plan · ${describeTakeoffRequestPages(restricted[0].pages)}`;
  return `${plural(plans.length, "plan", "plans")}, dont ${restricted.length} sur certaines pages`;
}

/** The readiness codes of a point still to decide: the server's own rule says which open points stop a launch. */
const UNDECIDED_POINT = new Set(["unknown_unresolved", "reservation_decision_required"]);

/** « 2 réponses retenues · 1 réserve »; null while a point the launch waits on is still to decide. */
export function describePreparedPoints(preparation: TakeoffPreparation) {
  if (evaluateTakeoffPreparation(preparation).blockers.some(({ code }) => UNDECIDED_POINT.has(code))) return null;
  const { unknowns } = preparation;
  const count = (status: TakeoffPreparation["unknowns"][number]["status"]) =>
    unknowns.filter((unknown) => unknown.status === status).length;
  const said = [
    [count("answered"), "réponse retenue", "réponses retenues"],
    [count("accepted"), "réserve", "réserves"],
    [count("excluded"), "point exclu", "points exclus"],
  ] as const;
  return said.filter(([value]) => value > 0).map(([value, one, many]) => plural(value, one, many)).join(" · ")
    || "Aucun point ouvert";
}

/** « Gabarit Plomberie v3 · 38 postes », « DPGF du dossier · 12 postes », « Liste proposée depuis les plans · 9 postes ». */
export function describePreparedList(list: WaitingReadingList) {
  if (!list) return null;
  const source = list.sources && typeof list.sources === "object" ? list.sources as Record<string, unknown> : {};
  const items = plural(list.itemCount, "poste", "postes");
  if (source.kind === "template" && typeof source.title === "string" && typeof source.version === "number") {
    return `Gabarit ${source.title} v${source.version} · ${items}`;
  }
  if (source.kind === "dpgf") return `DPGF du dossier · ${items}`;
  if (source.kind === "dossier") return `Liste proposée depuis les plans · ${items}`;
  if (source.kind === "pending") return null;
  return `Liste de l’affaire · ${items}`;
}

/** Why the reading waits, phrased for a reading whose preparation is shown beside it; null without a recorded reason. */
export function describeWaitingReason(reasonCode: string | null) {
  if (!reasonCode || !isTakeoffLaunchReason(reasonCode)) return null;
  if (reasonCode === "ITEM_LIST_TO_PREPARE") return sayTakeoffReason("startsOnceItemsChosen");
  // No piece is named here: the reason's sentence names none (the activity names them to whoever may read them).
  return describeTakeoffLaunchReason(reasonCode);
}

export function describeWaitingReading(input: {
  preparation: TakeoffPreparation;
  /** The plans the request chose (its sealed selection), or null when it reads the preparation's active plans. */
  selectedPlanIds: ReadonlySet<string> | null;
  /** The list the reading will read; absent when the request seals a free extraction (no list read). */
  list?: WaitingReadingList;
  reasonCode: string | null;
}): TakeoffAnalysisPreparation {
  const { preparation, reasonCode } = input;
  const readsList = input.list !== undefined || reasonCode === "ITEM_LIST_TO_PREPARE";
  return {
    plans: describePreparedPlans(preparation, input.selectedPlanIds),
    measures: describePreparedMeasures(preparation.objective),
    method: describePreparedMethod(preparation.conventions),
    scope: describePreparedScope(preparation.scope),
    // The list cannot be sealed yet: whatever the affaire stores, the items are still to choose.
    ...(readsList && { items: reasonCode === "ITEM_LIST_TO_PREPARE" ? null : describePreparedList(input.list ?? null) }),
    points: describePreparedPoints(preparation),
    waiting: describeWaitingReason(reasonCode),
  };
}
