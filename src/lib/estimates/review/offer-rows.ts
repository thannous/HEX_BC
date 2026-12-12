import { computeEstimateItemNumbering } from "@/lib/estimates/numbering";
import { dpgfAggregateLabel } from "@/lib/estimates/dpgf-client-export";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import { isPoseOnlyLine, poseOnlyDesignation } from "@/lib/estimates/line-nature";
import type { OfferFacts } from "./documents";
import type { Item, Line } from "./lines";

/** Match the public DPGF. Count every descendant of a kit once, including nested sections. */
export function offerRows(items: Item[], lines: Line[], beforeDiscount: boolean) {
  const hidden = kitComponentIds(items);
  const kits = Map.groupBy(lines, line => line.kitId);
  const numbers = computeEstimateItemNumbering(items);
  const byId = new Map(lines.map(line => [line.id, line]));
  const labels: string[] = [];
  const rows: NonNullable<OfferFacts["rows"]> = [];
  for (const item of items) {
    if (hidden.has(item.id)) continue;
    const number = numbers[item.id];
    if (item.item_type === "section") {
      if (!isKitSection(item)) continue;
      labels.push(item.title);
      const components = kits.get(item.id) ?? [];
      const gross = components.reduce((sum, line) => sum + (line.gross ?? 0), 0);
      const missing = components.filter(line => line.status === "not_priced" || (line.priced && !line.pu)).length;
      rows.push({ number, id: item.id, label: dpgfAggregateLabel(item.title, beforeDiscount, missing), quantity: null, pu: null, gross });
    } else {
      const label = isPoseOnlyLine(item) ? poseOnlyDesignation(item.title) : item.title;
      labels.push(label);
      const line = byId.get(item.id);
      if (line?.priced && line.pu) rows.push({ number, id: line.id, label, quantity: line.qty, pu: line.pu, gross: line.gross });
    }
  }
  return { rows, labels };
}
