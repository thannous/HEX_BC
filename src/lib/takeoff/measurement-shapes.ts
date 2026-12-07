import { difference } from "polyclip-ts";
import { pointsToMetres } from "./vectors/geometry";
import { activeCalibrationChecks } from "./vectors/calibration-check";
import { surfacePolygon } from "./vectors/surface-deductions";
import type { MetreDxfPage } from "./metre-dxf";

export type XY = [number, number];
export type MeasurementShape = { lines: XY[][]; polygons: XY[][][] };
type Item = MetreDxfPage["items"][number];
export function retainedGeometryLabel(item: Item) {
  return item.pipe_trace_excluded ? undefined : item.bound_surface_label ?? item.dxf_label;
}

export function usablePageFrame(page: MetreDxfPage) {
  const scale = page.reading.scale;
  if (
    !scale.denominator ||
    scale.status === "unverified" ||
    scale.status === "zoned" ||
    scale.reason === "ambiguous_scale" ||
    (scale.zones?.length ?? 0) > 1 ||
    scale.calibration?.multiple_scales ||
    activeCalibrationChecks(scale.calibration?.checks).some((check) => !check.comparison.consistent)
  )
    return null;
  const [width, height] = page.reading.size_pt.map((value) => pointsToMetres(value, scale.denominator!));
  return width > 0 && height > 0 ? { width, height } : null;
}

/** Source geometry is in site metres measured from the top left of the visible sheet. */
export function measuredShape(item: Item): MeasurementShape | null {
  const geometry = item.geometry;
  if (item.pipe_trace_excluded) return null;
  if (geometry.kind !== "surface") {
    const lines: XY[][] = geometry.segments_m.map(([a, b, c, d]) => [
      [a, b],
      [c, d],
    ]);
    return lines.length ? { lines, polygons: [] } : null;
  }
  const polygon = surfacePolygon(geometry);
  if (!polygon || item.surface_scale_usable === false) return null;
  const cuts = item.surface_deductions?.zones.map((zone) => [zone.outline]) ?? [];
  const polygons = cuts.length ? difference(polygon, ...cuts) : [polygon];
  return polygons.length ? { lines: [], polygons } : null;
}

export function mapShape(shape: MeasurementShape, project: (p: XY) => XY): MeasurementShape {
  return {
    lines: shape.lines.map((line) => line.map(project)),
    polygons: shape.polygons.map((polygon) => polygon.map((ring) => ring.map(project))),
  };
}
