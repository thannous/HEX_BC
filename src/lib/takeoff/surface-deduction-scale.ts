import type { SurfacePoint, SurfaceZone } from "@/lib/takeoff/surface-deduction-contracts";
import { activeCalibrationChecks, calibrationZone, surfaceScaleUsable, type CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";
import { pointsToGeometryMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorItemGeometry, VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { netSurfaceHasAreaInZone } from "@/lib/takeoff/vectors/surface-deductions";

export function netSurfaceTouchesCalibrationZone(geometry: VectorItemGeometry, deductions: readonly SurfaceZone[],
  zone: NonNullable<CalibrationCheck["zone"]>, denominator: number) {
  const { x0, y0, x1, y1 } = calibrationZone(zone);
  const corners: SurfacePoint[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return netSurfaceHasAreaInZone(geometry, deductions,
    corners.map(([x, y]) => [pointsToGeometryMetres(x, denominator), pointsToGeometryMetres(y, denominator)]));
}

export function surfaceDeductionScaleUsable(scale: VectorPageRecord["scale"], geometry: VectorItemGeometry, deductions: readonly SurfaceZone[]) {
  if (deductions.length === 0) return surfaceScaleUsable(scale, geometry);
  const calibration = scale.calibration;
  return scale.denominator !== null && scale.status !== "unverified" && (!calibration || !activeCalibrationChecks(calibration.checks).some(check =>
    !check.comparison.consistent && (check.zone === null || netSurfaceTouchesCalibrationZone(geometry, deductions, check.zone, calibration.denominator) !== false)));
}
