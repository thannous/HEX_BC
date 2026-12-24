import type { EditorEstimateItem } from "@/lib/estimates/editor-items";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

export const ITEMS_BY_PARENT_ROOT_KEY = "root";

export type ExistingSection = {
  id: string;
  path: string;
  hierarchyLevel: number;
  parentId: string | null;
  title: string;
};

/** The sections of a version with their path of section titles, for the section pickers. */
export function buildSectionHierarchy(
  items: EditorEstimateItem[],
  versionId: string
): ExistingSection[] {
  const sections = items.filter(
    (item) =>
      item.version_id === versionId && item.item_type === "section"
  );
  const sectionById = new Map(
    sections.map((section) => [section.id, section] as const)
  );

  return sections.map((section) => {
    const pathParts: string[] = [];
    const visitedIds = new Set<string>();
    let cursor: EditorEstimateItem | undefined = section;

    while (cursor && !visitedIds.has(cursor.id)) {
      visitedIds.add(cursor.id);
      pathParts.unshift(cursor.title ?? "Section");
      cursor = cursor.parent_id
        ? sectionById.get(cursor.parent_id)
        : undefined;
    }

    return {
      id: section.id,
      path: pathParts.join(" > "),
      hierarchyLevel: Math.max(1, pathParts.length),
      parentId: section.parent_id,
      title: section.title ?? "Section",
    };
  });
}

export function getParentKey(id: string | null) {
  return id ?? ITEMS_BY_PARENT_ROOT_KEY;
}

export function collectSubtreeItemIds(
  sourceItems: EstimateItem[],
  rootId: string
): Set<string> {
  const ids = new Set<string>();
  const childrenByParentId = new Map<string, EstimateItem[]>();

  sourceItems.forEach((item) => {
    const parentId = item.parent_id;
    if (!parentId) return;
    const siblings = childrenByParentId.get(parentId);
    if (siblings) {
      siblings.push(item);
      return;
    }
    childrenByParentId.set(parentId, [item]);
  });

  const stack = [rootId];
  while (stack.length > 0) {
    const nextId = stack.pop();
    if (!nextId || ids.has(nextId)) continue;
    ids.add(nextId);
    const children = childrenByParentId.get(nextId) ?? [];
    children.forEach((child) => {
      stack.push(child.id);
    });
  }

  return ids;
}

export function resolveTopLevelItemIds(sourceItems: EstimateItem[]): string[] {
  const idSet = new Set(sourceItems.map((item) => item.id));
  return sourceItems
    .filter((item) => !item.parent_id || !idSet.has(item.parent_id))
    .map((item) => item.id);
}

/** False once a row the insertion brought has left its place, or once a row it did not bring stands under one of them. */
function isInsertionIntact(
  sourceItems: readonly EstimateItem[],
  broughtIds: ReadonlySet<string>,
  rootIds: ReadonlySet<string>,
  parentId: string | null
) {
  return sourceItems.every((item) => rootIds.has(item.id)
    ? (item.parent_id ?? null) === parentId
    : broughtIds.has(item.id) === broughtIds.has(item.parent_id ?? ""));
}

/** Why undoing an insertion would remove more than what it brought, or nothing; null when it can be undone. */
export function insertionUndoRefusal(
  views: ReadonlyArray<readonly EstimateItem[]>,
  broughtIds: ReadonlySet<string>,
  rootIds: ReadonlySet<string>,
  parentId: string | null
) {
  if (!views.every((rows) => isInsertionIntact(rows, broughtIds, rootIds, parentId))) {
    return "Insertion non annulée : ses lignes ont été déplacées ou d'autres y ont été ajoutées.";
  }
  return rootIds.size === 0 ? "Insertion non annulée : ses lignes ne sont plus dans le devis." : null;
}

export function applyOptimisticTemplateInsertion(
  snapshot: EstimateItem[],
  insertedItems: EstimateItem[]
) {
  if (insertedItems.length === 0) {
    return snapshot;
  }

  const insertedRootCount = resolveTopLevelItemIds(insertedItems).length;
  const insertedIds = new Set(insertedItems.map((item) => item.id));
  const insertedSection =
    insertedItems.find((item) => item.item_type === "section") ?? insertedItems[0];
  const targetParentId = insertedSection.parent_id ?? null;
  const targetPosition = insertedSection.position;

  const shiftedExistingItems = snapshot.map((item) => {
    if (insertedIds.has(item.id)) return item;
    if ((item.parent_id ?? null) !== targetParentId) return item;
    if (item.position < targetPosition) return item;
    return {
      ...item,
      position: item.position + insertedRootCount,
    };
  });

  return [...shiftedExistingItems, ...insertedItems];
}

export function orderedChildIds(items: readonly EstimateItem[], parentId: string | null) {
  return items
    .filter((item) => item.parent_id === parentId)
    .sort((left, right) => left.position - right.position)
    .map((item) => item.id);
}

/** An update that numbers the listed rows from 1 in this order and leaves the others as they are. */
export function placeInOrder(orderedIds: readonly string[]) {
  const positionById = new Map(orderedIds.map((id, index) => [id, index + 1]));
  return (items: EditorEstimateItem[]) => items.map((item) => {
    const position = positionById.get(item.id);
    return position === undefined ? item : { ...item, position };
  });
}

export function buildSiblingOrderByParent(sourceItems: EstimateItem[]) {
  const siblingsByParent = new Map<string | null, EstimateItem[]>();

  sourceItems.forEach((item) => {
    const parentId = item.parent_id ?? null;
    const siblings = siblingsByParent.get(parentId);
    if (siblings) {
      siblings.push(item);
      return;
    }
    siblingsByParent.set(parentId, [item]);
  });

  const orderedIdsByParent = new Map<string | null, string[]>();
  siblingsByParent.forEach((siblings, parentId) => {
    orderedIdsByParent.set(
      parentId,
      [...siblings]
        .sort((left, right) => left.position - right.position)
        .map((item) => item.id)
    );
  });

  return orderedIdsByParent;
}

export function sortItemsForTreeRecreation(sourceItems: EstimateItem[]) {
  const itemById = new Map(sourceItems.map((item) => [item.id, item]));
  const depthById = new Map<string, number>();

  const resolveDepth = (item: EstimateItem): number => {
    const cachedDepth = depthById.get(item.id);
    if (cachedDepth !== undefined) return cachedDepth;

    if (!item.parent_id) {
      depthById.set(item.id, 0);
      return 0;
    }

    const parent = itemById.get(item.parent_id);
    if (!parent) {
      depthById.set(item.id, 0);
      return 0;
    }

    const depth = resolveDepth(parent) + 1;
    depthById.set(item.id, depth);
    return depth;
  };

  return [...sourceItems].sort((left, right) => {
    const leftDepth = resolveDepth(left);
    const rightDepth = resolveDepth(right);
    if (leftDepth !== rightDepth) {
      return leftDepth - rightDepth;
    }
    if (left.parent_id !== right.parent_id) {
      return (left.parent_id ?? "").localeCompare(right.parent_id ?? "");
    }
    return left.position - right.position;
  });
}
