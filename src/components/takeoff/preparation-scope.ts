import { readingRole, roleLabels } from "@/lib/takeoff/brief-document-roles";
import { drawingLabels, drawingPurpose, type DrawingKind } from "@/lib/takeoff/drawing-view";
import { formatPageSelection } from "@/lib/takeoff/page-selection";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import type { TakeoffPreparation, TakeoffPreparationSource as Source } from "@/lib/takeoff/preparation";
import { canOutlinePage, measurementPages } from "@/lib/takeoff/scope-restrictions";
import { scaleBook } from "@/lib/takeoff/sheet-zones";

export { canOutlinePage };

export const complementaryViewsHelp = "Le métré croise le plan, les coupes, les détails et la 3D pour compter chaque ouvrage une seule fois.";

function currentSheets(plan: Source) {
  const book = scaleBook(plan);
  return !plan.content_hash || plan.content_hash === book?.sha256 ? book?.sheets : undefined;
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
  const combined = new Set(currentSheets(plan)?.filter(sheet => sheet.reading === "combined").map(sheet => sheet.page));
  const pages = plan.pages.length ? plan.pages : count && count <= 2000
    ? Array.from({ length: count }, (_, i) => i + 1)
    : [1, ...plan.reviewed_views?.map(row => row.page) ?? [], ...plan.drawing_view?.pages?.map(row => row.page) ?? [], ...plan.page_triage?.pages.map(row => row.page) ?? []];
  const groups = new Map<DrawingKind, number[]>();
  for (const page of new Set(pages)) {
    const kind = drawingPurpose(plan, page) ?? "autre";
    if (!groups.has(kind)) groups.set(kind, []);
    groups.get(kind)!.push(page);
  }
  return Array.from(groups, ([kind, entries]) => ({
    kind, pages: entries, combined: entries.every(page => combined.has(page)),
    label: drawingLabels[kind] + (groups.size > 1 && (plan.pages.length || (count && count <= 2000))
      ? ` · p. ${formatPageSelection(entries)}` : ""),
  }));
}

const writtenRoles = {
  cctp: "CCTP · prescriptions techniques",
  dpgf: "DPGF · comparaison des quantités après import",
  other: "Pièce documentaire · aucune mesure sur plan",
};
const supportRoles = {
  synoptique: "Synoptique · recoupement des repères et des liaisons",
  coupe: "Coupe · contrôle des niveaux et des hauteurs cotées",
  detail: "Détail · contrôle des cotes locales",
};

/** Explain the complement of the actual scale selection. A mixed PDF can occur in both lists. */
export function scaleExemptions(retained: readonly Source[], scalePlans: readonly Source[]) {
  const measured = new Map(scalePlans.map(plan => [plan.document_id, plan]));
  const entries: { id: string; name: string; reason: string; partial: boolean }[] = [];
  for (const source of retained) {
    const { document_id: id, document_name: name } = source;
    if (source.kind !== "plan") {
      entries.push({ id, name, reason: writtenRoles[source.kind], partial: false });
      continue;
    }
    const plan = measured.get(id);
    // An empty selection means all pages, including when their number is not yet known.
    const selectedCount = source.pages.length || (source.sealed_page_count ?? source.page_count);
    if (plan && (!plan.pages.length || plan.pages.length === selectedCount)) continue;
    const pages = new Set(plan?.pages);
    const reasons = planViews(source).flatMap(({ kind, pages: group }) => {
      const skipped = group.filter(page => !pages.has(page));
      if (!skipped.length) return [];
      const reason = kind === "synoptique" || kind === "coupe" || kind === "detail"
        ? supportRoles[kind] : "Référence uniquement · recoupement avec les plans à mesurer";
      return [plan || skipped.length < (selectedCount ?? 1)
        ? "p. " + formatPageSelection(skipped) + " · " + reason : reason];
    });
    if (reasons.length) entries.push({ id, name, reason: reasons.join(" / "), partial: Boolean(plan) });
  }
  return entries;
}

export function describePlanRole(plan: Source, scope: TakeoffPreparation["scope"]) {
  const role = readingRole(plan);
  if (!role) return null;
  if (role === "cross_check") return "Recoupement · sans comptage autonome";
  if (role !== "measure") return roleLabels[role];
  const areas = scope.plan_areas?.filter(area => retainedContour(plan, area)) ?? [];
  const pages = measurementPages(plan);
  const included = areas.filter(area => area.mode === "include").map(area => area.page);
  const excluded = areas.filter(area => area.mode === "exclude").map(area => area.page);
  const full = pages.filter(page => !included.includes(page) && !excluded.includes(page));
  const exceptions = [...new Set(excluded.filter(page => !included.includes(page)))];
  const holes = [...new Set(excluded.filter(page => included.includes(page)))];
  const parts: string[] = [];
  if (included.length) {
    const label = included.length > 1 ? `${included.length} zones délimitées` : "Zone délimitée";
    parts.push(full.length || excluded.length || included.length > 1 ? label + " p. " + formatPageSelection([...new Set(included)]) : label);
  } else if (plan.plan_scope === "zone") parts.push("Zone à délimiter");
  if (holes.length) parts.push("Exclusions p. " + formatPageSelection(holes));
  if (exceptions.length) parts.push("Pages entières sauf exclusions p. " + formatPageSelection(exceptions));
  if (full.length && (included.length || excluded.length)) parts.push("Pages entières " + formatPageSelection(full));
  if (!parts.length) parts.push("Plan entier");
  const current = currentSheets(plan);
  if (current?.some(sheet => sheet.reading === "combined" && pages.includes(sheet.page))) parts.push("Repérage validé · Vues complémentaires");
  if (pages.some(page => drawingPurpose(plan, page) === "mixte" && !current?.some(sheet => sheet.page === page && sheet.zones.length))) {
    parts.push("Vues à distinguer avant comptage");
  }
  return parts.join(" · ");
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
  if (!points.length || !areas.some(area => area.mode === "include")) return { zoom: 1, x: 0, y: 0 };
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  const zoom = Math.max(1, Math.min(8, 0.7 / Math.max(right - left, bottom - top)));
  const shift = (center: number) => Math.min(zoom - 1, Math.max(0, center * zoom - 0.5));
  return { zoom, x: shift((left + right) / 2), y: shift((top + bottom) / 2) };
}
