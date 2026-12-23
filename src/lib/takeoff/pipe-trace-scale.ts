import { activeCalibrationChecks, calibrationPerimeter } from "@/lib/takeoff/vectors/calibration-check";
import { boxContains, pointScaleZone, pointsToMetres, pointsToGeometryMetres, segmentEntersBox, segmentScaleZone, type Point } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { createPipeTraceIndex, type PipeTraceItem } from "@/lib/takeoff/vectors/pipe-trace";

type Scale = VectorPageRecord["scale"];
type Segment = readonly [number, number, number, number];

function detailFrames(scale: Scale) {
  return (scale.zones ?? []).flatMap(zone => zone.bounds_pt ? [zone.bounds_pt] : []);
}

function scaleForView(scale: Scale, zoneIndex?: number) {
  if (scale.status === "zoned") {
    const zone = zoneIndex === undefined ? undefined : scale.zones?.[zoneIndex];
    if (zone?.status !== "verified") return null;
    return { status: "verified" as const, denominator: zone.denominator, zone: zone.title };
  }
  if (zoneIndex !== undefined || !scale.denominator || (scale.status !== "verified" && scale.status !== "calibrated")) return null;
  return { status: scale.status, denominator: scale.denominator };
}

/** Whether a line, in page points, starts in or enters a view the page's file draws at another scale than the plan. */
export const entersViewAside = (scale: Scale, edges: readonly Segment[]) => Boolean(scale.view?.aside?.some((box) =>
  edges.some(([x0, y0, x1, y1]) => boxContains(box, { x: x0, y: y0 }) || segmentEntersBox(x0, y0, x1, y1, box))));

/** A route must stay inside its measured view and respect the currently effective dimension checks. */
export function pipeTraceScaleUsable(scale: Scale, segments?: readonly Segment[], zoneIndex?: number) {
  const calibration = scale.calibration;
  const checks = activeCalibrationChecks(calibration?.checks);
  if (checks.some(check => !check.comparison.consistent && !check.zone)) return false;
  const zoned = scale.status === "zoned";
  if (zoned && !segments && zoneIndex === undefined) return Boolean(scale.zones?.some(zone => zone.status === "verified"));
  const view = scaleForView(scale, zoneIndex);
  if (!view) return false;
  if (zoned && segments) {
    // Measured endpoints are stored to 0.0001 m. Compare the printed frame on that same grid.
    const metres = (value: number) => pointsToGeometryMetres(value, view.denominator);
    const frames = detailFrames(scale).map(({ x0, y0, x1, y1 }) =>
      ({ x0: metres(x0), y0: metres(y0), x1: metres(x1), y1: metres(y1) }));
    if (segments.some(([x0, y0, x1, y1]) => segmentScaleZone(frames, { x0, y0, x1, y1 }) !== zoneIndex)) return false;
  }
  // The plan's scale does not hold in a view its file draws at another one.
  if (!zoneIndex && segments && entersViewAside(scale, segments.map((edge) => edge.map((value) => value / pointsToMetres(1, view.denominator)) as unknown as Segment))) return false;
  if (!calibration) return true;
  const zones = checks.flatMap(check => check.zone
    ? [{ consistent: check.comparison.consistent, box: calibrationPerimeter(check.zone, view.denominator) }]
    : []);
  if (segments && zones.some(({ consistent, box: [x0, y0, x1, y1] }) =>
    !consistent && segments.some(([x, y, u, v]) => segmentEntersBox(x, y, u, v, { x0, y0, x1, y1 })))) return false;
  if (zoned || calibration.multiple_scales === false) return true;
  return zones.some(({ consistent, box: [x0, y0, x1, y1] }) =>
    consistent && (!segments || segments.every(([x, y, u, v]) =>
      Math.min(x, u) >= x0 && Math.max(x, u) <= x1 && Math.min(y, v) >= y0 && Math.max(y, v) <= y1)));
}

/** Page metres from different printed views can overlap numerically. Each view owns a separate graph. */
export function createPagePipeTraceIndex(items: readonly PipeTraceItem[], scale: Scale) {
  const zoned = scale.status === "zoned";
  const indices = zoned ? (scale.zones ?? []).map((_, index) => index) : [undefined];
  const frames = detailFrames(scale);
  const views = indices.flatMap(zoneIndex => {
    const localScale = scaleForView(scale, zoneIndex);
    if (!localScale) return [];
    const index = createPipeTraceIndex(items.filter(item => item.geometry.scale_zone === zoneIndex));
    return [{ zoneIndex, scale: localScale, index }];
  });
  return {
    hitTest(pointPt: Point, tolerancePt: number) {
      const zoneIndex = zoned ? pointScaleZone(frames, pointPt) : undefined;
      const view = views.find(entry => entry.zoneIndex === zoneIndex);
      if (!view) return [];
      const unit = pointsToMetres(1, view.scale.denominator);
      return view.index.hitTest({ x: pointPt.x * unit, y: pointPt.y * unit }, tolerancePt * unit);
    },
    trace(seed: string, choices: Readonly<Record<string, string>> = {}) {
      for (const view of views) {
        const route = view.index.trace(seed, choices);
        if (route) return { ...route, zoneIndex: view.zoneIndex, scale: view.scale };
      }
      return null;
    },
  };
}
