import { isRecord } from "@/lib/value-guards";
import { allocateExact } from "@/lib/estimates/engine-v3/allocate";
import { readStoredDpgfComposition } from "./dpgf-composition";
import { estimateLineTakeoffItemIds } from "./page-contributions";
import { ringArea } from "./vectors/geometry";
import { measuredShape } from "./measurement-shapes";
import type { MetreDxfPage } from "./metre-dxf";

/** Comparable priced extents are the individual net polygons or centreline segments of the retained item. */
export function priceableTraces(item: MetreDxfPage["items"][number], boundLabel?: string) {
  const shape = (boundLabel || item.dxf_label) && measuredShape(item);
  if (!shape) return [];
  if (shape.polygons.length) {
    const areas = shape.polygons.map((poly, index) => ({
      index,
      unit: "m²",
      quantity: poly.reduce((n, r, i) => n + (i ? -1 : 1) * ringArea(r.flat(), 0, r.length), 0),
      geometry: poly,
    }));
    if (boundLabel && item.surface_deductions) {
      const net = BigInt(Math.round(item.surface_deductions.net_m2 * 1000));
      const allocated = allocateExact(
        net,
        areas.map(({ index, quantity }) => ({
          key: String(index).padStart(8, "0"),
          weight: BigInt(Math.round(Math.max(0, quantity) * 1_000_000)),
        })),
      );
      return areas.map((area, index) => ({ ...area, quantity: Number(allocated[index]) / 1000 }));
    }
    return areas;
  }
  return shape.lines.map((line, index) => ({
    index,
    unit: "m",
    quantity: line.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - line[i][0], p[1] - line[i][1]), 0),
    geometry: [line],
  }));
}

type PriceSource = {
  source_job_id: string | null;
  source_metadata: unknown;
  quantity: number | null;
};
export type SentPricePart = {
  id: string;
  quantity: number;
  takeoff_item_ids: string[];
};
/** The most recent job can hold a line made from several earlier, still active contributions. */
export function activeTraceContribution(
  line: PriceSource,
  contributionId: string,
  jobId: string,
  sent?: SentPricePart | null,
) {
  const available = line.quantity ?? 0;
  if (!(available > 0)) return null;
  const meta = isRecord(line.source_metadata) ? line.source_metadata : {};
  if (isRecord(meta.takeoff_item_send)) {
    if (sent) {
      if (!sent.takeoff_item_ids.includes(contributionId) || !(sent.quantity > 0)) return null;
      return {
        quantity: Math.min(available, sent.quantity),
        gross: sent.quantity,
        ids: new Set(sent.takeoff_item_ids),
      };
    }
    // A native DPGF send also keeps the original measured groups from other jobs.
    // A null journal entry means this job already fed the target natively; an older part must not be revived.
    if (
      sent === null ||
      meta.takeoff_item_send.breakdown !== "dpgf" ||
      !isRecord(meta.takeoff_quantity_policy)
    )
      return null;
  }
  const ids = estimateLineTakeoffItemIds(line.source_metadata, line.source_job_id);
  if (!ids.includes(contributionId)) return null;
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
      groups.push({
        job_id: part.job_id,
        item_ids: part.takeoff_item_ids,
        quantity: part.quantity,
      });
    }
  } else {
    return ids.length === 1 && line.source_job_id === jobId
      ? { quantity: available, gross: Infinity, ids: new Set([contributionId]) }
      : null;
  }
  const matches = groups.filter((group) => group.job_id === jobId && group.item_ids.includes(contributionId));
  if (matches.length !== 1 || !(matches[0].quantity > 0)) return null;
  const group = matches[0];
  return {
    quantity: Math.min(available, group.quantity),
    gross: group.quantity,
    ids: new Set(group.item_ids),
  };
}
