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

export function lineContainsGeometry(metadata: unknown, geometryId: string, jobId: string) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  const value = metadata as Record<string, unknown>;
  if (value.takeoff_item_id === geometryId) return true;
  for (const key of [
    "takeoff_length_rounding",
    "takeoff_quantity_policy",
    "takeoff_page_replacement",
    "takeoff_contributions",
  ]) {
    const policy = value[key] as { job_id?: string; item_ids?: unknown[] } | null;
    if (policy?.job_id === jobId && Array.isArray(policy.item_ids) && policy.item_ids.includes(geometryId))
      return true;
  }
  return false;
}
