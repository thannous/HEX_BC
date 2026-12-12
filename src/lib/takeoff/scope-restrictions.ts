import { surfaceInside } from "./shared-bands/geometry";
import type { TakeoffPlanArea } from "./plan-areas";
import { drawingPurpose } from "./drawing-view";
import { scopePassage } from "./plan-reading-passages";
import type { TakeoffPreparation, TakeoffPreparationSource } from "./preparation";

export const DEFAULT_DOSSIER_SCOPE_INCLUSION = "Toutes les pages et tous les ouvrages des plans retenus";

function needsOutline(plan: TakeoffPreparationSource, page: number) {
  const view = drawingPurpose(plan, page);
  return view !== "synoptique" && view !== "coupe" && view !== "detail";
}

export function outlineTarget(plan: TakeoffPreparationSource, areas: readonly TakeoffPlanArea[]) {
  const count = plan.sealed_page_count ?? plan.page_count ?? 1;
  const pages = plan.pages.length ? plan.pages : Array.from({ length: Math.min(count, 2000) }, (_, index) => index + 1);
  const included = new Set(areas.filter(area => area.mode === "include" && area.document_id === plan.document_id)
    .map(area => area.page));
  let measuring = false;
  for (const page of pages) {
    if (!needsOutline(plan, page)) continue;
    if (!included.has(page)) return { measuring: true, page };
    measuring = true;
  }
  return { measuring, page: null };
}

const normalize = (label: string) => label.toLocaleLowerCase("fr").normalize("NFD").replace(/\p{M}/gu, "")
  .replace(/[^\p{L}\d]+/gu, " ").trim();

function isRestriction(value: string) {
  const label = normalize(value);
  return label && value !== DEFAULT_DOSSIER_SCOPE_INCLUSION && scopePassage(value)
    && !/^(?:tou[ts]|toutes?)(?: les?| la)?(?: plans?| dossier| ouvrages?| zones?| pages?| reseaux?| lots?| niveaux?| batiments?| mesurer)?$/.test(label);
}

/** A free-text rule never authorizes measuring the entire dossier. Check the actual selection again after sealing. */
export function scopeConflict({ scope, sources }: TakeoffPreparation, dispatchedUnit = false) {
  const rule = scope.instruction;
  if (!rule) return null;
  if (!scopePassage(rule.text)) return "Reformulez la consigne du brief sans prix ni quantité pour la transmettre au métré.";
  const filters = [...scope.buildings ?? [], ...scope.lots, ...scope.networks, ...scope.levels, ...scope.zones, ...scope.inclusions];
  const excluded = new Set(scope.exclusions.map(normalize));
  const included = scope.plan_areas?.filter(area => area.mode === "include") ?? [];
  const subject = normalize(rule.text).replace(/^(?:uniquement|seulement) | (?:uniquement|seulement)$/g, "");
  const clash = [...filters, ...included.map(area => area.label), subject].find(label => excluded.has(normalize(label)));
  if (clash) return "Le périmètre inclut et exclut « " + clash + " ». Corrigez les filtres avant de lancer le métré.";
  for (const area of included) {
    const holes = scope.plan_areas?.filter(other => other.mode === "exclude" && area.page === other.page
      && area.document_id === other.document_id && area.source_sha256 === other.source_sha256) ?? [];
    if (!holes.length) continue;
    const coverage = surfaceInside(area.outline, holes.map(hole => hole.outline), { width: 1, height: 1 });
    if ((coverage.exact && coverage.inside >= coverage.total - 1e-10)
      || holes.some(hole => JSON.stringify(hole.outline) === JSON.stringify(area.outline))) {
      return "La zone à chiffrer « " + area.label + " » est entièrement exclue. Vérifiez les contours du plan.";
    }
  }
  if (rule.mode === "filters") {
    return filters.some(isRestriction) ? null
      : "La consigne du brief restreint le métré. Précisez un lot, un réseau, une zone ou les éléments à relever.";
  }

  let bounded = false;
  for (const plan of sources) {
    if (plan.kind !== "plan" || !plan.active) continue;
    const count = plan.sealed_page_count ?? plan.page_count ?? 1;
    if (!plan.pages.length && count > 2000) return "Sélectionnez les pages à mesurer avant de délimiter le périmètre.";
    const { page, measuring } = outlineTarget(plan, included);
    if (page) {
      return "La consigne du brief limite le métré. Délimitez la zone à chiffrer sur « " + plan.document_name +
        " » (p. " + page + ") ou retirez cette page dans Mes documents.";
    }
    bounded ||= measuring;
  }
  // A sealed launch may be dispatched one PDF at a time, including a supporting view on its own.
  return bounded || dispatchedUnit ? null : "Retenez un plan d’implantation et délimitez la zone à chiffrer. Les vues complémentaires seules ne suffisent pas.";
}
