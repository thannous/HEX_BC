import type { BranchDialogue } from "./estimate-outline-dialogue";
import { foldText } from "@/lib/text/fold";
import { normalizeTakeoffDpgfUnit } from "./dpgf-unit";
import type { Poste } from "./poste-list";
import { sha256Hex } from "./sha256";

type Section = { id: string; title: string; order?: number };
export type OutlinePoste = Pick<Poste, "id" | "label" | "expectedUnit" | "sections">;
export type OutlineEstimateRow = {
  id: string; parent_id: string | null; item_type: "section" | "line"; position: number; title: string; unit_code: string | null;
};

export type OutlineObservation = {
  id: string;
  jobId?: string;
  received?: string[];
  question?: string;
  questionOnly?: boolean;
  zone?: string | null; // null when publication combines multiple possible zones
  itemId: string | null;
  label: string;
  category: string | null;
  suggestion?: string | null;
  fileId: string | null;
  name: string | null;
  page: number | null;
  quantity: number | null;
  unit: string | null;
  note: string | null;
  stage: "first" | "controlled" | "fragment" | "published" | "verified";
};

type Origin = Pick<OutlineObservation, "received" | "name" | "page" | "quantity" | "unit" | "note" | "stage" | "zone"> & {
  key: string; document: string;
};
export type OutlineLine = { key: string; match: string; title: string; unit: string | null; origins: Origin[]; provisional?: boolean;
  recheck?: boolean; overlap: boolean; manual?: boolean; ambiguous?: boolean; suggestion?: string | null };
export type OutlineSection = {
  dialogue?: BranchDialogue;
  key: string; title: string; count: number; children: OutlineSection[]; lines: OutlineLine[];
};
export type InterruptedControl = {
  name: string; job: string; reason?: string; work?: string; page?: number; canResume: boolean;
  measurement?: { quantity: number; unit: string };
};
export type EstimateOutline = {
  targetId?: string;
  reviewedPlans?: { job: string; file: string; name: string; version: string | null }[];
  aliases?: Record<string, string>;
  controls?: InterruptedControl[];
  plans?: { file: string; name: string; status: string; launched: boolean }[];
  revision: number;
  canEdit: boolean;
  checks?: { tag: string; reasons: string[]; sources: string[] }[];
  waiting?: boolean;
  sections: OutlineSection[];
  count: number;
  interrupted: boolean;
  live: boolean;
  limited: boolean;
};

export const normalizedTitle = (title: string) => foldText(title.trim().replace(/\s+/gu, " "));
const identity = (title: string, unit: string | null) => JSON.stringify([normalizedTitle(title), normalizeTakeoffDpgfUnit(unit)]);
export const outlineMatch = (row: Pick<OutlineObservation,"label"|"unit"|"itemId">) => outlineKey(row.itemId ? "item:" + row.itemId : identity(row.label, row.unit));
/** The opaque key the browser gets in place of an id or a title. */
export const outlineKey = (value: string) => sha256Hex(value).slice(0, 24);
/** Every chapter of the structure, each before its own sub-chapters. */
export const sectionNodes = (nodes: OutlineSection[]): OutlineSection[] => nodes.flatMap(node => [node, ...sectionNodes(node.children)]);
const families = new Map([["ml", "Longueurs"], ["m2", "Surfaces"], ["m3", "Volumes"], ["u", "Comptages"], ["ens", "Ensembles"]]);

/** Use a linked estimate's path only for an unambiguous exact match. This never establishes a send target. */
function estimatePaths(rows: OutlineEstimateRow[]) {
  const byId = new Map(rows.map(row => [row.id, row]));
  const paths = new Map<string, Section[] | null>();
  for (const row of rows) {
    if (row.item_type !== "line" || !row.unit_code) continue;
    const key = identity(row.title, row.unit_code);
    const path: Section[] = [];
    let parentId = row.parent_id;
    while (parentId && path.length < 20) {
      const parent = byId.get(parentId);
      if (!parent || parent.item_type !== "section") break;
      path.unshift({ id: "estimate:" + parent.id, title: parent.title, order: parent.position });
      parentId = parent.parent_id;
    }
    paths.set(key, paths.has(key) || parentId || !path.length ? null : path);
  }
  return paths;
}

function inferredPath(category: string | null, unit: string | null) {
  const parts = category?.split(/\s*(?:>|›|→|\s\/\s)\s*/u).map(part => part.trim()).filter(Boolean) ?? [];
  if (!parts.length) parts.push("Ouvrages repérés");
  if (parts.length === 1) parts.push(families.get(normalizeTakeoffDpgfUnit(unit) ?? "") ?? "Autres ouvrages");
  return parts.slice(0, 5).map(title => ({ id: "category:" + normalizedTitle(title), title }));
}

/** Reuse an existing category for an excluded work without adding a quantity or a new estimate line. */
export function inferredSectionKey(category: string, unit: string | null) {
  return inferredPath(category, unit).reduce((parent, section) => categoryKey(parent, section.title), "");
}

export function categoryKey(parent: string | null, title: string) {
  return outlineKey(JSON.stringify([parent ?? "", "category:" + normalizedTitle(title)]));
}

/** Rebuild from the current attempts only. Different plans are evidence for comparison, never additive by default. */
export function buildEstimateOutline(input: {
  postes: readonly OutlinePoste[]; estimate: OutlineEstimateRow[]; observations: OutlineObservation[];
}): Pick<EstimateOutline, "sections" | "count"> {
  const paths = estimatePaths(input.estimate);
  const root: OutlineSection[] = [];
  const nodes = new Map<string, OutlineSection>();
  const order = new Map<string, number>();
  const lines = new Map<string, OutlineLine>();
  const sources = new Map<string, Set<string>>();
  const groups = new Map<string, string>();
  const seen = new Set<string>();
  function line(id: string, title: string, unit: string | null, path: readonly Section[]) {
    const current = lines.get(id);
    if (current) return current;
    let children = root;
    let parent = "";
    for (const section of path) {
      const key = outlineKey(JSON.stringify([parent, section.id]));
      let node = nodes.get(key);
      if (!node) {
        node = { key, title: section.title, count: 0, children: [], lines: [] };
        nodes.set(key, node);
        if (section.order !== undefined) order.set(key, section.order);
        children.push(node);
      }
      node.count++;
      parent = key;
      children = node.children;
    }
    const created: OutlineLine = { key: outlineKey(id), match: outlineKey(id.startsWith("item:") ? id : identity(title, unit)),
      title, unit, origins: [], overlap: false };
    nodes.get(parent)!.lines.push(created);
    lines.set(id, created);
    return created;
  }

  for (const item of input.postes) {
    const path = item.sections.length ? item.sections : paths.get(identity(item.label, item.expectedUnit))
      ?? inferredPath("Postes du dossier", item.expectedUnit);
    line("item:" + item.id, item.label, item.expectedUnit, path);
  }
  for (const row of input.observations) {
    if (row.questionOnly) continue;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    // An answer to a list item must belong to this exact sealed revision. Ignore unmatched answers.
    const match = identity(row.label, row.unit);
    const path = paths.get(match) ?? inferredPath(row.category, row.unit);
    const entry = row.itemId ? lines.get("item:" + row.itemId)
      : row.label.trim() ? line(JSON.stringify(["free", match, path.map(section => section.id)]), row.label, row.unit, path) : null;
    if (!entry) continue;
    if (!row.itemId && paths.get(match) === null) entry.ambiguous = true;
    if (row.suggestion !== undefined && !paths.get(match)) {
      if (entry.suggestion !== undefined && entry.suggestion !== row.suggestion) entry.ambiguous = true;
      entry.suggestion = row.suggestion;
      if (!row.suggestion) entry.ambiguous = true;
    }
    // Homonyms in distinct categories stay in their own chapters, with a shared cross-check.
    const group = row.itemId ?? match;
    groups.set(entry.key, group);
    const plans = sources.get(group) ?? new Set<string>();
    plans.add(row.fileId ?? row.name ?? row.id);
    sources.set(group, plans);
    entry.origins.push({ key: outlineKey(row.id), document: outlineKey(row.fileId ?? row.jobId ?? row.id.split(":")[0]),
      zone: row.zone, received: row.received, name: row.name, page: row.page, quantity: row.quantity,
      unit: row.unit, note: row.note, stage: row.stage });
  }
  for (const entry of lines.values()) entry.overlap = (sources.get(groups.get(entry.key) ?? "")?.size ?? 0) > 1;
  const rank = (section: OutlineSection) => order.get(section.key) ?? Infinity;
  for (const children of [root, ...Array.from(nodes.values(), node => node.children)]) {
    children.sort((a, b) => rank(a) - rank(b));
  }
  return { sections: root, count: lines.size };
}
