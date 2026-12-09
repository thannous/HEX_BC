import { z } from "zod";
import { computeEstimateV3Canonical } from "@/lib/estimates/engine-v3/canonical";
import type { VerticalPreviewLine } from "./vertical-send-contracts";

const canonicalInput = z.object({ params: z.unknown(), items: z.array(z.looseObject({ id: z.uuid() })) });

/** New send lines have zero cost. The whole draft participates in discount and commercial rounding. */
export function verticalSendPrices(input: unknown, lines: VerticalPreviewLine[]) {
  const canonical = canonicalInput.parse(input);
  const selected = lines.filter(line => line.selected && !line.reason);
  const changes = new Map(selected.filter(line => line.estimate_item_id).map(line => [line.estimate_item_id, line]));
  const before = computeEstimateV3Canonical(canonical);
  const after = computeEstimateV3Canonical({ ...canonical, items: canonical.items.flatMap(item => {
    const line = changes.get(item.id);
    if (!line) return [item];
    if (line.action === "delete") return [];
    return [{ ...item, quantity: line.quantity_after }];
  }) });
  const oldPrices = new Map(before.lines.map(line => [line.id, line.line_total_ht_cents]));
  const newPrices = new Map(after.lines.map(line => [line.id, line.line_total_ht_cents]));
  return { before: before.totals.total_ht_cents, after: after.totals.total_ht_cents,
    lines: Object.fromEntries(selected.map(line => [line.item_id, [
      oldPrices.get(line.estimate_item_id ?? "") ?? 0, newPrices.get(line.estimate_item_id ?? "") ?? 0,
    ] as [number,number]])) };
}
