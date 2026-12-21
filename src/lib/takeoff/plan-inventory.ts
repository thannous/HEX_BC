import { drawingLabels, drawingPurpose, isSupportingView } from "./drawing-view";
import { planIndexLabel } from "./plan-index-label";
import { formatPageSelection } from "./page-selection";
import { scaleBook, scaleSummary } from "./sheet-zones";
import type { TakeoffPreparationSource as Source } from "./preparation";

function reviewed(source: Source) {
  return !!(source.reviewed_views?.length || source.drawing_view?.manual || source.page_triage?.accepted);
}

function scales(source: Source) {
  return source.sheet_scales?.sha256 === source.content_hash ? source.sheet_scales.pages : [];
}

function knownRole(source: Source, page: number) {
  const role = drawingPurpose(source, page);
  return role === "autre" ? undefined : role;
}

function indexOfPlan(source: Source) {
  return (source.revision ?? source.plan_identity?.revision ?? planIndexLabel(source.document_name)?.index)?.trim().toUpperCase();
}

// Deterministic order, also used when validating an unsorted draft. A choice tied to another file never migrates.
export function compareCopies(a: Source, b: Source, calibrationId?: string | null) {
  return Number(b.document_id === calibrationId) - Number(a.document_id === calibrationId)
    || Number(reviewed(b)) - Number(reviewed(a))
    || Number(!!scaleBook(b)) - Number(!!scaleBook(a))
    || scales(b).length - scales(a).length
    || (b.drawing_view?.pages?.length ?? 0) - (a.drawing_view?.pages?.length ?? 0)
    || Number(!!knownRole(b, 1)) - Number(!!knownRole(a, 1))
    || a.document_id.localeCompare(b.document_id);
}

function widensSelection(a: Source, b: Source) {
  if (!a.page_triage?.accepted || !a.pages.length) return false;
  const retained = new Set(a.pages);
  return !b.pages.length ? retained.size !== a.page_triage.page_count : b.pages.some(p => !retained.has(p));
}

export function incompatibleCopies(a: Source, b: Source, calibrationId?: string | null) {
  if (indexOfPlan(a) !== indexOfPlan(b)) return true;
  if (JSON.stringify(a.reviewed_views ?? []) !== JSON.stringify(b.reviewed_views ?? [])) return true;
  if (widensSelection(a, b) || widensSelection(b, a)) return true;
  const [kept, other] = compareCopies(a, b, calibrationId) <= 0 ? [a, b] : [b, a];
  const frames = scaleBook(other);
  if (frames && JSON.stringify(frames) !== JSON.stringify(scaleBook(kept))) return true;
  const readings = new Map(scales(kept).map(row => [row.page, row]));
  if (scales(other).some(row => {
    const current = readings.get(row.page);
    return current?.denominator !== row.denominator || (row.basis === "confirmed" && current.basis !== "confirmed");
  })) return true;
  if (reviewed(kept) !== reviewed(other)) return reviewed(other);
  const left = a.drawing_view, right = b.drawing_view;
  const pages = new Set([1, ...a.pages, ...b.pages, ...left?.pages?.map(p => p.page) ?? [], ...right?.pages?.map(p => p.page) ?? [],
    ...a.page_triage?.pages.map(p => p.page) ?? [], ...b.page_triage?.pages.map(p => p.page) ?? []]);
  for (const page of pages) {
    const role = knownRole(other, page);
    if (role && role !== knownRole(kept, page)) return true;
  }
  return false;
}

export type PlanEntry = {
  id: string; setId: string; name: string; revision: string | null;
  roles: string[]; manual: boolean; uncertain: boolean;
};

export function describePlanPages(source: Source) {
  const book = scaleBook(source);
  const count = source.sealed_page_count ?? source.page_count;
  const pages = source.pages.length ? source.pages : count && count <= 2000
    ? Array.from({ length: count }, (_, i) => i + 1)
    : [1, ...source.drawing_view?.pages?.map(p => p.page) ?? [], ...source.page_triage?.pages.map(p => p.page) ?? [],
        ...book?.sheets.map(s => s.page) ?? []];
  const grouped = new Map<string, number[]>();
  let uncertain = false;
  for (const page of new Set(pages)) {
    const kind = drawingPurpose(source, page);
    const sheet = book?.sheets.find(s => s.page === page);
    let role: string;
    if (sheet?.reading === "combined" && (!source.content_hash || source.content_hash === book?.sha256)
      && (!isSupportingView(kind) || kind === "mixte")) {
      role = "Repérage validé · Vues complémentaires";
    } else if (sheet?.zones.length && source.content_hash === book?.sha256) {
      const supporting = isSupportingView(kind) && kind !== "mixte";
      const included = supporting ? 0 : sheet.zones.filter(z => z.include).length;
      role = `${included ? "Mesure par zone" : "Recoupement"} · ${included}/${sheet.zones.length} cadres retenus · ${scaleSummary(sheet.zones)}`;
    } else if (!kind || kind === "autre" || kind === "mixte" || sheet) {
      role = "À préciser · ouvrage supplémentaire ou autre vue du même ouvrage ?";
      uncertain = true;
    } else {
      role = (isSupportingView(kind) ? "Recoupement · " : "Mesure · ") + drawingLabels[kind];
    }
    const scale = !sheet && kind === "implantation" ? scales(source).find(row => row.page === page) : null;
    if (scale) role += ` · 1:${scale.denominator}${scale.basis === "confirmed" ? " confirmé" : " cartouche"}`;
    const group = grouped.get(role) ?? [];
    group.push(page);
    grouped.set(role, group);
  }
  return {
    roles: Array.from(grouped, ([role, selected]) => grouped.size > 1 || source.pages.length
      ? `p. ${formatPageSelection(selected)} · ${role}` : role),
    manual: reviewed(source) || !!scaleBook(source),
    uncertain,
  };
}

/** A file name or cached client hash is never proof of equality. Revision labels remain distinct. */
export function groupPlanCopies(files: (PlanEntry & { verified: string | null })[]) {
  const grouped = new Map<string, PlanEntry[]>();
  for (const { verified, ...file } of files) {
    const key = verified ? JSON.stringify([verified, file.revision?.toUpperCase() ?? null]) : file.id;
    const copies = grouped.get(key) ?? [];
    copies.push(file);
    grouped.set(key, copies);
  }
  return Array.from(grouped.values(), copies => {
    const plan = copies.find(c => c.manual) ?? copies.find(c => !c.uncertain) ?? copies[0];
    const conflict = copies.some(c => !c.uncertain && (!plan.manual || c.manual) && c.roles.join() !== plan.roles.join());
    return { plan, copies, conflict };
  });
}
