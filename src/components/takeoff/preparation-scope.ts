import { readingRole, roleLabels } from "@/lib/takeoff/brief-document-roles";
import { drawingLabels, drawingPurpose, type DrawingKind } from "@/lib/takeoff/drawing-view";
import { formatPageSelection } from "@/lib/takeoff/page-selection";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { TakeoffPreparation, TakeoffPreparationSource as Source } from "@/lib/takeoff/preparation";
import { outlineTarget } from "@/lib/takeoff/scope-restrictions";

/** Same page precedence as the reading engine, including a manual decision and an accepted triage.
 * Mixed PDFs stay selectable, but a supporting sheet is never offered as a missing outline. */
export function canOutlinePage(plan: Source, page: number) {
  return outlineTarget({ ...plan, pages: [page] }, []).measuring;
}

export function retainedContour(plan: Source, area: TakeoffPlanArea) {
  const count = plan.sealed_page_count ?? plan.page_count;
  return plan.active && plan.document_id === area.document_id && (!count || area.page <= count)
    && (!plan.pages.length || plan.pages.includes(area.page))
    && (!plan.content_hash || plan.content_hash.toLowerCase() === area.source_sha256)
    && canOutlinePage(plan, area.page);
}

/** Use the selected pages, including mixed titles and accepted sheet overrides. */
export function planViews(plan: Source) {
  const count = plan.sealed_page_count ?? plan.page_count;
  const pages = plan.pages.length ? plan.pages : count && count <= 2000
    ? Array.from({ length: count }, (_, i) => i + 1)
    : [1, ...plan.drawing_view?.pages?.map(row => row.page) ?? [], ...plan.page_triage?.pages.map(row => row.page) ?? []];
  const groups = new Map<DrawingKind, number[]>();
  for (const page of new Set(pages)) {
    const kind = drawingPurpose(plan, page) ?? "autre";
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind)!.push(page);
  }
  return Array.from(groups, ([kind, entries]) => ({
    kind, label: drawingLabels[kind] + (groups.size > 1 && (plan.pages.length || (count && count <= 2000))
      ? ` · p. ${formatPageSelection(entries)}` : ""),
  }));
}

export function describePlanRole(plan: Source, scope: TakeoffPreparation["scope"]) {
  const role = readingRole(plan);
  if (!role) return null;
  if (role === "cross_check") return "Recoupement · sans comptage autonome";
  if (role !== "measure") return roleLabels[role];
  const areas = scope.plan_areas?.filter(area => retainedContour(plan, area)) ?? [];
  const { page } = outlineTarget(plan, areas);
  const mixed = planViews(plan).some(view => view.kind === "mixte");
  const status = scope.instruction?.mode === "areas" && page ? `Zone à délimiter · p. ${page}`
    : areas.some(area => area.mode === "include") ? page ? "Mesure · délimitation partielle" : "Zone délimitée"
    : null;
  if (mixed) return [status, "Vues à distinguer avant comptage"].filter(Boolean).join(" · ");
  return status ?? roleLabels[role];
}

export function describePlanSource(plan: Source, scope: TakeoffPreparation["scope"]) {
  const views = planViews(plan).map(view => view.label).join(", ");
  const selection = plan.pages.length ? `p. ${formatPageSelection(plan.pages)}` : "toutes les pages";
  return [plan.document_name, plan.revision && `indice ${plan.revision}`, selection, views, describePlanRole(plan, scope)]
    .filter(Boolean).join(" · ");
}

/** Keep all selected contours in view, with context around small rooms. */
export function contourFrame(areas: TakeoffPlanArea[]) {
  const points = areas.flatMap(entry => entry.outline);
  if (!points.length) return { zoom: 1, x: 0, y: 0 };
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const zoom = Math.max(1, Math.min(8, 0.7 / Math.max(right - left, bottom - top)));
  const shift = (center: number) => Math.min(zoom - 1, Math.max(0, center * zoom - 0.5));
  return { zoom, x: shift((left + right) / 2), y: shift((top + bottom) / 2) };
}
