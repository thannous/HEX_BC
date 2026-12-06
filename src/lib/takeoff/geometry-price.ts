import { isRecord } from "@/lib/value-guards";
import { readStoredDpgfComposition } from "./dpgf-composition";
import { estimateLineTakeoffItemIds } from "./page-contributions";
import { ringArea } from "./vectors/geometry";
import { measuredShape } from "./measurement-shapes";
import type { MetreDxfPage } from "./metre-dxf";

/** Comparable priced extents are the individual net polygons or centreline segments of the retained item. */
export function priceableTraces(item: MetreDxfPage["items"][number]) {
  const shape = item.dxf_label && measuredShape(item);
  if (!shape) return [];
  return shape.polygons.length
    ? shape.polygons.map((poly, index) => ({
        index,
        unit: "m²",
        quantity: poly.reduce((n, r, i) => n + (i ? -1 : 1) * ringArea(r.flat(), 0, r.length), 0),
        geometry: poly,
      }))
    : shape.lines.map((line, index) => ({
        index,
        unit: "m",
        quantity: line.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0),
        geometry: [line],
      }));
}

type PriceSource = { source_job_id: string | null; source_metadata: unknown; quantity: number | null };
/** The most recent job can hold a line made from several earlier, still active contributions. */
export function activeTraceContribution(line: PriceSource, geometryId: string, jobId: string) {
  const available = line.quantity ?? 0;
  const ids = estimateLineTakeoffItemIds(line.source_metadata, line.source_job_id);
  if (!(available > 0) || !ids.includes(geometryId)) return null;
  const meta = isRecord(line.source_metadata) ? line.source_metadata : {};
  const policy = meta.takeoff_quantity_policy,
    ledger = meta.takeoff_contributions;
  let groups: { job_id: string; item_ids: string[]; quantity: number }[];
  if (isRecord(policy)) {
    if (policy.job_id !== line.source_job_id) return null;
    const composition = readStoredDpgfComposition(meta);
    if (composition.version === 2) groups = composition.contributions;
    else if (composition.version === 1) groups = [{ ...composition, quantity: composition.measured }];
    else return null;
  } else if (isRecord(ledger)) {
    if (ledger.job_id !== line.source_job_id || !Array.isArray(ledger.parts)) return null;
    groups = [];
    for (const part of ledger.parts) {
      if (
        !isRecord(part) ||
        typeof part.job_id !== "string" ||
        !Array.isArray(part.takeoff_item_ids) ||
        !part.takeoff_item_ids.every((id) => typeof id === "string") ||
        typeof part.quantity !== "number" ||
        !Number.isFinite(part.quantity)
      )
        return null;
      groups.push({ job_id: part.job_id, item_ids: part.takeoff_item_ids, quantity: part.quantity });
    }
  } else {
    return ids.length === 1 && line.source_job_id === jobId
      ? { quantity: available, gross: Infinity, ids: new Set([geometryId]) }
      : null;
  }
  const matches = groups.filter((group) => group.job_id === jobId && group.item_ids.includes(geometryId));
  if (matches.length !== 1 || !(matches[0].quantity > 0)) return null;
  const group = matches[0];
  return {
    quantity: Math.min(available, group.quantity),
    gross: group.quantity,
    ids: new Set(group.item_ids),
  };
}
