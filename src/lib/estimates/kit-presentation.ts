/** Kit components remain calculation inputs; only their section aggregate is presented. */
type KitItem = {
  id: string;
  parent_id: string | null;
  source_metadata?: unknown;
};
export function isKitSection(item: { source_metadata?: unknown }): boolean {
  const meta = item.source_metadata;
  return (
    !!meta &&
    typeof meta === "object" &&
    !Array.isArray(meta) &&
    "kit_metier" in meta &&
    meta.kit_metier === true
  );
}
export function kitComponentIds(items: readonly KitItem[]): Set<string> {
  const children = new Map<string, string[]>();
  for (const item of items)
    if (item.parent_id) {
      const group = children.get(item.parent_id);
      if (group) group.push(item.id);
      else children.set(item.parent_id, [item.id]);
    }
  const queue = items.filter(isKitSection).map((item) => item.id);
  const hidden = new Set<string>();
  for (let index = 0; index < queue.length; index++)
    for (const child of children.get(queue[index]) ?? []) {
      if (!hidden.has(child)) {
        hidden.add(child);
        queue.push(child);
      }
    }
  return hidden;
}

/** Before layout filtering, mark a kit only when it has at least one line and
 * every descendant line is explicitly included. A zero subtotal is ambiguous. */
export function fullyIncludedKitIds(
  items: readonly (KitItem & { item_type: string; pricing_status?: string | null })[],
): Set<string> {
  const kits = items.filter(isKitSection);
  if (!kits.length) return new Set();
  const parents = new Map(items.map(item => [item.id, item.parent_id]));
  const included = new Set<string>();
  const other = new Set<string>();
  for (const item of items) {
    if (item.item_type !== "line") continue;
    const seen = item.pricing_status === "included" ? included : other;
    // Visit each ancestor at most once per group, even in nested kits.
    let parent = item.parent_id;
    while (parent && !seen.has(parent)) {
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
  }
  return new Set(kits.filter(kit => included.has(kit.id) && !other.has(kit.id)).map(kit => kit.id));
}
