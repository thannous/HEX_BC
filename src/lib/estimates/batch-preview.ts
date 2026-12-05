import type { EstimateBatchPreview } from "@/lib/estimates/batch-contracts";
import { internalError } from "@/lib/http/api-response";

type StoredLineAmounts = {
  pu_ht_cents: number | null;
  line_total_ht_cents: number | null;
};

export type BatchPreviewSnapshot = {
  basis: EstimateBatchPreview["before_basis"];
  lines: ReadonlyMap<string, StoredLineAmounts & { cost_ht_cents?: number }>;
  totalHt: number;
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
  /** Items that were sections before the batch: one converted into a line had no line amounts before it. */
  formerSectionIds: ReadonlySet<string>;
  before: BatchPreviewSnapshot;
  itemUpdates: ReadonlyArray<StoredLineAmounts & { id: string }>;
  createdIds: ReadonlyArray<{ id: string; index: number }>;
  afterCost: (id: string) => number | undefined;
  totalHtAfter: number;
}): EstimateBatchPreview {
  const projections = new Map(input.itemUpdates.map((item) => [item.id, item]));
  const creations = new Map(input.createdIds.map(({ id, index }) => [id, index]));
  const lines: EstimateBatchPreview["lines"] = [];
  for (const id of input.lineIds) {
    const createIndex = creations.get(id);
    const after = projections.get(id);
    const finalAmounts = after ? lineAmounts(after, input.afterCost(id)) : null;
    if (createIndex !== undefined) {
      lines.push({ create_index: createIndex, before: null, after: finalAmounts });
    } else {
      const before = input.before.lines.get(id);
      if (before) {
        lines.push({ item_id: id, before: lineAmounts(before, before.cost_ht_cents), after: finalAmounts });
      } else if (input.formerSectionIds.has(id)) {
        // A section that is a line after the batch had no amount before it; one that is no line at the end either
        // (converted back, or deleted) is no line of the preview.
        if (finalAmounts) lines.push({ item_id: id, before: { pu_ht_cents: null, line_total_ht_cents: null }, after: finalAmounts });
      } else {
        throw internalError("Projection de ligne initiale indisponible.");
      }
    }
  }
  return { before_basis: input.before.basis, lines, total_ht_cents: { before: input.before.totalHt, after: input.totalHtAfter } };
}
