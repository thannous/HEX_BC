type SectionItem = { id: string; parent_id: string | null; item_type: string; title: string };

export function sectionPaths(items: readonly SectionItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]));
  return (item: SectionItem) => {
    const path: string[] = [];
    let parentId = item.parent_id;
    for (let depth = 0; parentId && depth < 32; depth += 1) {
      const parent = byId.get(parentId);
      if (!parent) break;
      if (parent.item_type === "section") path.unshift(parent.title);
      parentId = parent.parent_id;
    }
    return path;
  };
}
