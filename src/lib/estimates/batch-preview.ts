import type { EstimateBatchPreview } from "@/lib/estimates/batch-contracts";

type StoredLineAmounts = {
  pu_ht_cents: number | null;
  line_total_ht_cents: number | null;
};

function lineAmounts(line: StoredLineAmounts, costCents: number | undefined) {
  return {
    pu_ht_cents: line.pu_ht_cents,
    line_total_ht_cents: line.line_total_ht_cents,
    ...(costCents === undefined ? {} : { cost_ht_cents: costCents }),
  };
}

export function projectEstimateBatchPreview(input: {
  lineIds: ReadonlySet<string>;
  initialItems: ReadonlyMap<string, StoredLineAmounts>;
  items: ReadonlyMap<string, StoredLineAmounts>;
  itemUpdates: ReadonlyArray<StoredLineAmounts & { id: string }>;
  createdIds: ReadonlyArray<{ id: string; index: number }>;
  beforeCost: (id: string) => number | undefined;
  afterCost: (id: string) => number | undefined;
  totalHtBefore: number;
  totalHtAfter: number;
}): EstimateBatchPreview {
  const projections = new Map(input.itemUpdates.map((item) => [item.id, item]));
  const creations = new Map(input.createdIds.map(({ id, index }) => [id, index]));
  const lines: EstimateBatchPreview["lines"] = [];
  for (const id of input.lineIds) {
    const before = input.initialItems.get(id);
    const after = projections.get(id) ?? input.items.get(id);
    if (before) {
      lines.push({ item_id: id, before: lineAmounts(before, input.beforeCost(id)),
        after: after ? lineAmounts(after, input.afterCost(id)) : null });
    } else if (after) {
      lines.push({ create_index: creations.get(id)!, before: null, after: lineAmounts(after, input.afterCost(id)) });
    }
  }
  return { lines, total_ht_cents: { before: input.totalHtBefore, after: input.totalHtAfter } };
}
