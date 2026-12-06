import { isRecord } from "@/lib/value-guards";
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
  if (
    !(available > 0) ||
    !estimateLineTakeoffItemIds(line.source_metadata, line.source_job_id).includes(geometryId)
  )
    return null;
  const meta = isRecord(line.source_metadata) ? line.source_metadata : {},
    ledger = meta.takeoff_contributions;
  if (isRecord(ledger) && Array.isArray(ledger.parts) && ledger.job_id === line.source_job_id) {
    const groups = ledger.parts.filter(
      (p) =>
        isRecord(p) &&
        p.job_id === jobId &&
        Array.isArray(p.takeoff_item_ids) &&
        p.takeoff_item_ids.includes(geometryId),
    );
    if (
      !groups.length ||
      groups.some((p) => typeof p.quantity !== "number" || !Number.isFinite(p.quantity) || p.quantity <= 0)
    )
      return null;
    return {
      quantity: Math.min(
        available,
        groups.reduce((sum, p) => sum + p.quantity, 0),
      ),
      gross: groups.reduce((sum, p) => sum + p.quantity, 0),
      ids: new Set<string>(groups.flatMap((p) => p.takeoff_item_ids)),
    };
  }
  return { quantity: available, gross: Infinity, ids: new Set([geometryId]) };
}
