import type { EstimateItemRecord, EstimateLineBreakdown, SectionTotals } from "@/lib/estimate-calculations";

export const UNASSIGNED_SUPPLY_TYPE_KEY = "__unassigned__";

type SectionLineAmounts = Pick<EstimateLineBreakdown,
  "saleNetHtCents" | "taxCents" | "foNetCents" | "moNetCents" | "moAtelierNetCents" | "moChantierNetCents"
>;

type NetSectionAccumulator = {
  foNetCents: number;
  moNetCents: number;
  moAtelierNetCents: number;
  moChantierNetCents: number;
  htNetCents: number;
  taxCents: number;
  supplyTypeFoNetCents: Map<string, number>;
};

function createNetSectionAccumulator(): NetSectionAccumulator {
  return {
    foNetCents: 0,
    moNetCents: 0,
    moAtelierNetCents: 0,
    moChantierNetCents: 0,
    htNetCents: 0,
    taxCents: 0,
    supplyTypeFoNetCents: new Map<string, number>(),
  };
}

/** Totaux des sections à partir des montants des lignes du document. */
export function aggregateEstimateDocumentSections(
  items: EstimateItemRecord[],
  lineById: ReadonlyMap<string, SectionLineAmounts>
): { sectionById: Map<string, SectionTotals>; rootLineIds: string[] } {
  const sectionSet = new Set<string>();
  const childrenByParent = new Map<string, EstimateItemRecord[]>();
  items.forEach((item) => {
    if (item.item_type === "section") sectionSet.add(item.id);
    if (!item.parent_id) return;
    const siblings = childrenByParent.get(item.parent_id) ?? [];
    siblings.push(item);
    childrenByParent.set(item.parent_id, siblings);
  });

  const rootLineIds = items
    .filter(
      (item) =>
        item.item_type === "line" &&
        (!item.parent_id || !sectionSet.has(item.parent_id))
    )
    .map((item) => item.id);
  const accumulators = new Map<string, NetSectionAccumulator>();
  const visited = new Set<string>();
  const sectionIds = items
    .filter((item) => item.item_type === "section")
    .map((item) => item.id);

  sectionIds.forEach((rootId) => {
    if (visited.has(rootId)) return;
    const stack: Array<{ id: string; visitedChildren: boolean }> = [
      { id: rootId, visitedChildren: false },
    ];
    while (stack.length > 0) {
      const current = stack.pop();
      if (!current) continue;
      if (!current.visitedChildren) {
        if (visited.has(current.id)) continue;
        stack.push({ id: current.id, visitedChildren: true });
        const children = childrenByParent.get(current.id) ?? [];
        for (let index = children.length - 1; index >= 0; index -= 1) {
          if (children[index].item_type === "section") {
            stack.push({ id: children[index].id, visitedChildren: false });
          }
        }
        continue;
      }

      const accumulator = createNetSectionAccumulator();
      (childrenByParent.get(current.id) ?? []).forEach((child) => {
        if (child.item_type === "line") {
          const line = lineById.get(child.id);
          if (!line) return;
          accumulator.foNetCents += line.foNetCents;
          accumulator.moNetCents += line.moNetCents;
          accumulator.moAtelierNetCents += line.moAtelierNetCents;
          accumulator.moChantierNetCents += line.moChantierNetCents;
          accumulator.htNetCents += line.saleNetHtCents;
          accumulator.taxCents += line.taxCents;
          if (line.foNetCents > 0) {
            const key = child.supply_type_id ?? UNASSIGNED_SUPPLY_TYPE_KEY;
            accumulator.supplyTypeFoNetCents.set(
              key,
              (accumulator.supplyTypeFoNetCents.get(key) ?? 0) + line.foNetCents
            );
          }
          return;
        }

        const childAccumulator = accumulators.get(child.id);
        if (!childAccumulator) return;
        accumulator.foNetCents += childAccumulator.foNetCents;
        accumulator.moNetCents += childAccumulator.moNetCents;
        accumulator.moAtelierNetCents += childAccumulator.moAtelierNetCents;
        accumulator.moChantierNetCents += childAccumulator.moChantierNetCents;
        accumulator.htNetCents += childAccumulator.htNetCents;
        accumulator.taxCents += childAccumulator.taxCents;
        childAccumulator.supplyTypeFoNetCents.forEach((value, key) => {
          accumulator.supplyTypeFoNetCents.set(
            key,
            (accumulator.supplyTypeFoNetCents.get(key) ?? 0) + value
          );
        });
      });
      accumulators.set(current.id, accumulator);
      visited.add(current.id);
    }
  });

  const sectionById = new Map<string, SectionTotals>();
  sectionIds.forEach((sectionId) => {
    const accumulator =
      accumulators.get(sectionId) ?? createNetSectionAccumulator();
    sectionById.set(sectionId, {
      foTotalCents: accumulator.foNetCents,
      moTotalCents: accumulator.moNetCents,
      moAtelierTotalCents: accumulator.moAtelierNetCents,
      moChantierTotalCents: accumulator.moChantierNetCents,
      totalHtCents: accumulator.htNetCents,
      totalTtcCents: accumulator.htNetCents + accumulator.taxCents,
      supplyTypeFoTotalsCents: Object.fromEntries(
        accumulator.supplyTypeFoNetCents
      ),
    });
  });

  return { sectionById, rootLineIds };
}

/** The editor passes current engine-3 line amounts, calculated for the draft or read from storage. */
export function aggregateStoredEstimateSections(
  items: EstimateItemRecord[],
  sectionIds?: Iterable<string>
): Map<string, SectionTotals> {
  const lineById = new Map<string, SectionLineAmounts>();
  for (const item of items) {
    if (item.item_type !== "line") continue;
    lineById.set(item.id, {
      saleNetHtCents: item.line_total_ht_cents ?? 0,
      taxCents: item.line_tax_cents ?? 0,
      foNetCents: item.snapshot_fo_ht_cents ?? 0,
      moNetCents: item.snapshot_mo_ht_cents ?? 0,
      moAtelierNetCents: item.snapshot_mo_atelier_ht_cents ?? 0,
      moChantierNetCents: item.snapshot_mo_chantier_ht_cents ?? 0,
    });
  }
  const { sectionById } = aggregateEstimateDocumentSections(items, lineById);
  if (!sectionIds) return sectionById;
  const selectedIds = new Set(sectionIds);
  return new Map([...sectionById].filter(([id]) => selectedIds.has(id)));
}
