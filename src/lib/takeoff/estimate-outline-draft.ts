import { z } from "zod";

import { foldText } from "@/lib/text/fold";
import { badRequest, conflict } from "@/lib/http/api-error";
import type { EstimateOutline, OutlineLine, OutlineSection } from "./estimate-outline";
import { suggestDecision } from "./outline-decision";

const key = z.string().regex(/^[a-f0-9]{24}$/);
const message = z.string().trim().min(1).max(600);
const decision = z.enum(["note", "include", "replace"]);
const title = z.string().trim().min(1).max(100).regex(/^[^\p{C}›>→]+$/u);
export const outlineCommand = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("instruction"), key, text: message }),
  z.strictObject({ kind: z.literal("answer"), key, question: key, text: message, decision: decision.optional() }),
  z.strictObject({ kind: z.literal("create"), parent: key.nullable(), title }),
  z.strictObject({ kind: z.literal("rename"), key, title }),
  z.strictObject({ kind: z.literal("move"), key, parent: key.nullable() }),
  z.strictObject({ kind: z.literal("order"), key, direction: z.union([z.literal(-1), z.literal(1)]) }),
  z.strictObject({ kind: z.literal("assign"), key, parent: key }),
]);
export const planChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("attach"), file: z.uuid() }),
  z.strictObject({ kind: z.literal("reserve"), file: z.uuid(), intent: z.uuid(), revision: z.int().positive() }),
]);
export type PlanChange = z.infer<typeof planChange>;
export type OutlineCommand = z.infer<typeof outlineCommand>;
export type OutlineEditCommand = OutlineCommand | PlanChange;

export const draftSchema = z.object({
  focus: key.optional(),
  plans: z.array(z.object({ file: z.uuid(), logical: z.uuid(), digest: z.string().regex(/^[a-f0-9]{64}$/),
    intent: z.uuid().optional(), actor: z.uuid().optional() })).optional(),
  instructions: z.array(z.object({ branch: key, token: key, text: message, prior: z.array(key) })).optional(),
  answers: z.array(z.object({ branch: key, token: key, job: z.uuid(), key, text: message, question: z.string(), work: z.string(),
    decision: decision.optional(), match: key.optional(),
    review: z.object({ actor: z.uuid(), at: z.string(), item: z.uuid().nullable() }).optional(),
    page: z.number().nullable(), zone: z.string().optional(), file: z.string().nullable(), source: z.string().nullable() })).optional(),
  sections: z.array(z.object({ key, parent: key.nullable(), title: z.string().min(1) })),
  moves: z.array(z.object({ key, match: key, parent: key, title: z.string(), unit: z.string().nullable(), provisional: z.boolean().optional() })),
});
export type OutlineDraft = z.infer<typeof draftSchema>;
type Branch = OutlineDraft["sections"][number];
const normalize = (value: string) => foldText(value.trim().replace(/\s+/gu, " "));

export function flattenSections(nodes: OutlineSection[], parent: string | null = null): Branch[] {
  return nodes.flatMap(({ key, title, children }) => [{ key, title, parent }, ...flattenSections(children, key)]);
}

function byParent(sections: Branch[]) {
  const tree = new Map<string | null, Branch[]>();
  for (const branch of sections) {
    const siblings = tree.get(branch.parent) ?? [];
    siblings.push(branch);
    tree.set(branch.parent, siblings);
  }
  return tree;
}

/** Fold new observations into the operator's last structure. Only a human action changes that structure. */
export function applyOutlineDraft(base: Pick<EstimateOutline, "sections" | "count">, draft: OutlineDraft) {
  if (!draft.sections.length) return base;
  const nodes = new Map<string, OutlineSection>();
  const root: OutlineSection[] = [];
  const names = new Map<string, OutlineSection[]>();
  const address = (parent: string | null, title: string) => JSON.stringify([parent, normalize(title)]);
  function append(branch: Branch) {
    const node: OutlineSection = { key: branch.key, title: branch.title, children: [], lines: [], count: 0 };
    nodes.set(node.key, node);
    (branch.parent ? nodes.get(branch.parent)!.children : root).push(node);
    const name = address(branch.parent, branch.title);
    names.set(name, [...(names.get(name) ?? []), node]);
    return node;
  }
  const tree = byParent(draft.sections);
  function restore(parent: string | null) {
    for (const branch of tree.get(parent) ?? []) {
      append(branch);
      restore(branch.key);
    }
  }
  restore(null);
  const moves = new Map(draft.moves.map(move => [move.key, move]));
  const matches = Map.groupBy(draft.moves, move => move.match);
  function visit(section: OutlineSection, parent: string | null, uncertain: boolean) {
    const sameName = names.get(address(parent, section.title));
    // A tardy response may use an old name (stable key), a new response the new path.
    const known = nodes.get(section.key) ?? (sameName?.length === 1 ? sameName[0] : null);
    const here = known ?? append({ key: section.key, parent, title: section.title });
    const ambiguous = uncertain || (!known && Boolean(sameName?.length));
    for (const line of section.lines) {
      const choices = matches.get(line.match) ?? [];
      // Similar labels alone are insufficient to move another trade's item.
      const move = moves.get(line.key);
      const suggestion = !line.ambiguous && line.suggestion ? nodes.get(line.suggestion) : undefined;
      const destination = move ? nodes.get(move.parent)! : suggestion ?? here;
      const entry = { ...line, manual: !!move,
        ambiguous: !move && (choices.length > 0 || line.ambiguous || (!suggestion && (ambiguous || !known))) };
      destination.lines.push(entry);
    }
    for (const child of section.children) visit(child, here.key, ambiguous);
  }
  for (const section of base.sections) visit(section, null, false);
  const kept = new Set(draft.sections.map(section => section.key));
  function total(section: OutlineSection): number {
    section.count = section.lines.length + section.children.reduce((sum, child) => sum + total(child), 0);
    section.children = section.children.filter(child => child.count || kept.has(child.key));
    return section.count;
  }
  root.forEach(total);
  return { sections: root.filter(section => section.count || kept.has(section.key)), count: base.count };
}

/** Commands name opaque, server-resolved objects. A client cannot submit a quantity, price or line definition. */
export function editOutline(sections: OutlineSection[], draft: OutlineDraft, change: OutlineCommand, nextKey: () => string): OutlineDraft {
  let branches = flattenSections(sections);
  let moves = [...draft.moves];
  let focus: string;
  const stale = () => conflict("La structure a changé. Vérifiez le classement puis réessayez.");
  if ("parent" in change && change.parent && !branches.some(node => node.key === change.parent)) throw stale();
  if (change.kind === "instruction" || change.kind === "answer") {
    const findNode = (list: OutlineSection[]): OutlineSection | undefined => {
      for (const node of list) {
        if (node.key === change.key) return node;
        const nested = findNode(node.children);
        if (nested) return nested;
      }
    };
    const node = findNode(sections);
    if (!node) throw stale();
    focus = node.key;
    const entry = { branch: node.key, token: nextKey(), text: change.text };
    if (change.kind === "instruction") {
      const prior = node.lines.filter(line => line.origins.length).map(line => line.key);
      draft = { ...draft, instructions: [...(draft.instructions ?? []).filter(i => i.branch !== node.key), { ...entry, prior }] };
    } else {
      const question = node.dialogue?.questions.find(q => q.key === change.question && !q.answer);
      if (!question) throw stale();
      const { job, key, question: text, work, page, zone, file, source, match } = question;
      draft = { ...draft, answers: [...(draft.answers ?? []), { ...entry, job, key, question: text, work, page, zone, file, source,
        match, decision: change.decision ?? suggestDecision(change.text) }] };
    }
  } else if (change.kind === "assign") {
    const linked = new Set<string>();
    const find = (list: OutlineSection[]): OutlineLine | undefined => {
      for (const node of list) {
        const match = node.lines.find(line => line.key === change.key);
        if (match) {
          for (const q of node.dialogue?.questions ?? []) if (q.answer?.lineKey === match.key) linked.add(q.key);
          return match;
        }
        const nested = find(node.children);
        if (nested) return nested;
      }
    };
    const line = find(sections);
    if (!line) throw stale();
    focus = change.parent;
    if (linked.size) draft = { ...draft, answers: draft.answers?.map(a => linked.has(a.key) ? { ...a, branch: focus } : a) };
    moves = moves.filter(move => move.key !== line.key);
    moves.push({ key: line.key, match: line.match, title: line.title, unit: line.unit, parent: change.parent,
      ...(line.provisional && { provisional: true }) });
  } else {
    const node = change.kind === "create" ? { key: nextKey(), title: change.title, parent: change.parent }
      : branches.find(branch => branch.key === change.key);
    if (!node) throw stale();
    focus = node.key;
    if (change.kind === "create") branches.push(node);
    if (change.kind === "rename") node.title = change.title;
    if (change.kind === "move") {
      node.parent = change.parent;
      branches = [...branches.filter(branch => branch !== node), node];
    }
    if (change.kind === "order") {
      const siblings = branches.filter(b => b.parent === node.parent);
      const other = siblings[siblings.indexOf(node) + change.direction];
      if (!other) throw stale();
      const a = branches.indexOf(node), b = branches.indexOf(other);
      [branches[a], branches[b]] = [other, node];
    } else if (branches.some(b => b !== node && b.parent === node.parent && normalize(b.title) === normalize(node.title))) {
      throw badRequest("Ce nom existe déjà dans cette rubrique.");
    }
  }
  const parents = new Map(branches.map(branch => [branch.key, branch.parent]));
  for (const branch of branches) {
    let parent = branch.parent;
    for (let depth = 1; parent; depth++) {
      if (parent === branch.key || depth >= 20) throw badRequest("Déplacement impossible dans cette rubrique.");
      parent = parents.get(parent) ?? null;
    }
  }
  const result = { ...draft, sections: branches, moves, focus };
  if (Buffer.byteLength(JSON.stringify(result)) > 850_000) throw badRequest("La structure dépasse la taille enregistrable.");
  return result;
}
