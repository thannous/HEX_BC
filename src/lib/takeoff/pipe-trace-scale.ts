import { calibrationPerimeter } from "@/lib/takeoff/vectors/calibration-check";
import { segmentEntersBox } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

type Scale = VectorPageRecord["scale"];
type Segment = readonly [number, number, number, number];

/** A successful zone check covers the entire traced centreline on a sheet with several scales. */
export function pipeTraceScaleUsable(scale: Scale, segments?: readonly Segment[]) {
  if (!scale.denominator || (scale.status !== "verified" && scale.status !== "calibrated")) return false;
  const calibration = scale.calibration;
  const checks = calibration?.checks ?? [];
  if (checks.some((check) => !check.comparison.consistent && !check.zone)) return false;
  if (!calibration) return true;
  const zones = checks.flatMap((check) =>
    check.zone
      ? [{ consistent: check.comparison.consistent, box: calibrationPerimeter(check.zone, calibration.denominator) }]
      : [],
  );
  if (
    segments &&
    zones.some(
      ({ consistent, box: [x0, y0, x1, y1] }) =>
        !consistent && segments.some(([x, y, u, v]) => segmentEntersBox(x, y, u, v, { x0, y0, x1, y1 })),
    )
  )
    return false;
  if (calibration.multiple_scales === false) return true;
  return zones.some(
    ({ consistent, box: [x0, y0, x1, y1] }) =>
      consistent &&
      (!segments ||
        segments.every(
          ([x, y, u, v]) =>
            Math.min(x, u) >= x0 && Math.max(x, u) <= x1 && Math.min(y, v) >= y0 && Math.max(y, v) <= y1,
        )),
  );
}
