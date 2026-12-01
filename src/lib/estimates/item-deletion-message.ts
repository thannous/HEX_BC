type DeletableEstimateItem = {
  id: string;
  parent_id: string | null;
  title: string;
  item_type: string;
};

/**
 * Confirmation text for deleting one estimate item; a section counts every
 * descendant it takes with it. Null when the item is no longer in the list.
 */
export function describeEstimateItemDeletion(
  items: readonly DeletableEstimateItem[],
  itemId: string
): string | null {
  const item = items.find((candidate) => candidate.id === itemId);
  if (!item) return null;

  const childrenByParentId = new Map<string, DeletableEstimateItem[]>();
  items.forEach((candidate) => {
    if (!candidate.parent_id) return;
    const children = childrenByParentId.get(candidate.parent_id) ?? [];
    children.push(candidate);
    childrenByParentId.set(candidate.parent_id, children);
  });

  let impactedCount = 0;
  const pendingIds = [itemId];
  const visitedIds = new Set<string>();
  while (pendingIds.length > 0) {
    const currentId = pendingIds.pop();
    if (!currentId || visitedIds.has(currentId)) continue;
    visitedIds.add(currentId);
    impactedCount += 1;
    (childrenByParentId.get(currentId) ?? []).forEach((child) => {
      pendingIds.push(child.id);
    });
  }

  const title = item.title.trim() || (item.item_type === "section" ? "Sans titre" : "Nouvelle ligne");
  return item.item_type === "section"
    ? impactedCount > 1
      ? `Supprimer la section « ${title} » et ses ${impactedCount - 1} élément${impactedCount - 1 > 1 ? "s" : ""} ?`
      : `Supprimer la section « ${title} » ?`
    : `Supprimer la ligne « ${title} » ?`;
}
