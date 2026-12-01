import { useCallback, useRef } from "react";

import { getParentKey } from "@/lib/estimates/editor-item-tree";

/**
 * Returns the id list of a parent's children, reusing the previous array while
 * the order is unchanged so SortableContext receives a stable `items` prop.
 */
export function useStableSortableIds() {
  const cacheRef = useRef<Map<string, string[]>>(new Map());
  return useCallback((parentId: string | null, list: readonly { id: string }[]) => {
    const cacheKey = getParentKey(parentId);
    const previous = cacheRef.current.get(cacheKey);
    if (
      previous &&
      previous.length === list.length &&
      list.every((item, index) => previous[index] === item.id)
    ) {
      return previous;
    }
    const next = list.map((item) => item.id);
    cacheRef.current.set(cacheKey, next);
    return next;
  }, []);
}
