import { DEFAULT_MAX_SECTION_DEPTH } from "@/lib/estimates/hierarchy";
import type { EstimateOutline, OutlineSection } from "./estimate-outline";
import { sha256Hex } from "./sha256";

type DraftRow = { item_type: string; id: string; parent_id: string | null; title: string | null };
type Branch = { id: string | null; parent: number | null; title: string; items: string[]; path: string };

/** Prune empty branches. Match a section only under the exact ancestor we kept.
 * Never use a title to identify a measurement, even when two plans share it. */
export function sendOutline(outline: EstimateOutline, sent: string[], draft: DraftRow[], maxDepth = DEFAULT_MAX_SECTION_DEPTH) {
  const pending = new Map(sent.map(id => [sha256Hex(id).slice(0, 24), id]));
  const tree: Branch[] = [];
  let ambiguous = false;
  function visit(node: OutlineSection, parent: number | null, depth: number) {
    const index = tree.length;
    const owner = parent === null ? null : tree[parent];
    const existing = owner && !owner.id ? [] : draft.filter(row => row.item_type === "section"
      && row.parent_id === (owner?.id ?? null) && row.title === node.title);
    const items: string[] = [];
    for (const line of node.lines) for (const origin of line.origins) {
      const id = pending.get(origin.key);
      if (id) { items.push(id); pending.delete(origin.key); }
    }
    const path = owner ? owner.path + " › " + node.title : node.title;
    tree.push({ id: existing[0]?.id ?? null, title: node.title, parent, items, path });
    node.children.forEach(child => visit(child, index, depth + 1));
    if (tree.length === index + 1 && !items.length) tree.pop();
    else if (depth > maxDepth || existing.length > 1 || !node.title.trim() || node.title.length > 200) ambiguous = true;
  }
  outline.sections.forEach(node => visit(node, null, 1));
  if (pending.size || !tree.length || ambiguous || !outline.targetId) return null;
  return { tree, target: outline.targetId, revision: outline.revision };
}
