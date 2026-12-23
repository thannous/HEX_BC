type EstimateNumberingItem = {
  id: string;
  parent_id: string | null;
  position: number;
  item_type: "section" | "line";
};

export function sortByPositionThenId(
  left: Pick<EstimateNumberingItem, "id" | "position">,
  right: Pick<EstimateNumberingItem, "id" | "position">
) {
  if (left.position !== right.position) {
    return left.position - right.position;
  }

  return left.id.localeCompare(right.id);
}

/** One grid, one numbering. Keep only the tree fields, never previous quote lines. */
export function createEstimateItemNumberingSelector() {
  let tree: EstimateNumberingItem[] = [];
  let numbers: Record<string, string> = {};
  return (items: readonly EstimateNumberingItem[]) => {
    if (tree.length === items.length && items.every((item, i) => {
      const row = tree[i];
      return item.id === row.id && item.parent_id === row.parent_id &&
        item.position === row.position && item.item_type === row.item_type;
    })) return numbers;

    const next = computeEstimateItemNumbering(items);
    tree = items.map(({ id, parent_id, position, item_type }) => ({ id, parent_id, position, item_type }));
    numbers = next;
    return numbers;
  };
}

export function computeEstimateItemNumbering(
  sourceItems: readonly EstimateNumberingItem[]
) {
  const items = [...sourceItems];
  const idSet = new Set(items.map((item) => item.id));
  const childrenByParent = new Map<string, EstimateNumberingItem[]>();
  const numberingById: Record<string, string> = {};
  const visited = new Set<string>();

  items.forEach((item) => {
    if (!item.parent_id || !idSet.has(item.parent_id)) return;
    const siblings = childrenByParent.get(item.parent_id);
    if (siblings) {
      siblings.push(item);
      return;
    }
    childrenByParent.set(item.parent_id, [item]);
  });

  childrenByParent.forEach((siblings) => {
    siblings.sort(sortByPositionThenId);
  });

  const walkItem = (item: EstimateNumberingItem, segments: string[]) => {
    if (visited.has(item.id)) return;
    visited.add(item.id);
    numberingById[item.id] = segments.join(".");

    const children = childrenByParent.get(item.id) ?? [];
    children.forEach((child, index) => {
      const ordinal = index + 1;
      const childSegment =
        segments.length === 0
          ? String(ordinal).padStart(2, "0")
          : String(ordinal);
      walkItem(child, [...segments, childSegment]);
    });
  };

  const rootItems = items
    .filter((item) => item.parent_id === null)
    .sort(sortByPositionThenId);
  const orphanItems = items
    .filter((item) => item.parent_id !== null && !idSet.has(item.parent_id))
    .sort(sortByPositionThenId);

  let rootIndex = 0;
  rootItems.forEach((item) => {
    rootIndex += 1;
    const rootSegment = String(rootIndex).padStart(2, "0");
    walkItem(item, [rootSegment]);
  });

  orphanItems.forEach((item) => {
    rootIndex += 1;
    const rootSegment = String(rootIndex).padStart(2, "0");
    walkItem(item, [rootSegment]);
  });

  const orphanedCycleItems = items
    .filter((item) => !visited.has(item.id))
    .sort(sortByPositionThenId);

  orphanedCycleItems.forEach((item) => {
    rootIndex += 1;
    const rootSegment = String(rootIndex).padStart(2, "0");
    walkItem(item, [rootSegment]);
  });

  return numberingById;
}
