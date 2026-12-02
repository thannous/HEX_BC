import { describe, expect, it } from "vitest";

import {
  calibrationCheckOf, surfaceScaleUsable, type CalibrationCheck, type CalibrationCheckInput,
} from "@/lib/takeoff/vectors/calibration-check";

const reference: CalibrationCheckInput["calibration_line"] = [{ x: 100, y: 80 }, { x: 376.48, y: 80 }];
const equalCote: CalibrationCheckInput["check_line"] = [{ x: 100, y: 125 }, { x: 376.48, y: 125 }];
const secondCote: CalibrationCheckInput["check_line"] = [{ x: 100, y: 155 }, { x: 239.68, y: 155 }];
const page = { size: [595, 842] as [number, number], denominator: 50, referenceSpan: 276.48, zoneRequired: false };

function inputOf(calibration_line = reference, check_line = secondCote, expected = "2,4384"): CalibrationCheckInput {
  return { calibration_line, check_line, zone: null, expected, unit: "m" };
}

describe("checking a calibration", () => {
  it("uses the saved endpoints to distinguish the first cote from another of the same length", () => {
    const anchored = { ...page, referenceLine: reference };
    expect(calibrationCheckOf(inputOf(equalCote, reference, "4,8768"), anchored)).toHaveProperty("error");
    const independent = calibrationCheckOf(inputOf(reference, equalCote, "4,8768"), anchored);
    expect(independent).toMatchObject({ comparison: { measured_m: 4.8768, consistent: true } });
  });

  it("recognizes the first stroke with normal pointing imprecision", () => {
    const slightlyOff: CalibrationCheckInput["check_line"] = [{ x: 101, y: 82.5 }, { x: 377, y: 78 }];
    expect(calibrationCheckOf(inputOf(reference, slightlyOff, "4,8768"), { ...page, referenceLine: reference }))
      .toHaveProperty("error");
  });

  it("refuses a second cote indistinguishable from an older reference kept only as a span", () => {
    expect(calibrationCheckOf(inputOf(equalCote, reference, "4,8768"), page)).toHaveProperty("error");
    expect(calibrationCheckOf(inputOf(), page)).toMatchObject({ comparison: { measured_m: 2.4638, consistent: true } });
  });

  it("restores use of the scale when the only contradictory control is replaced, keeping the earlier evidence", () => {
    const erroneous = inputOf(reference, secondCote, "2,3");
    const correction = inputOf();
    const first = calibrationCheckOf(erroneous, page);
    const second = calibrationCheckOf(correction, page);
    if (!("comparison" in first) || !("comparison" in second)) throw new Error("The fixture dimensions should be measurable.");
    const original: CalibrationCheck = { ...erroneous, id: "1".repeat(64), comparison: first.comparison };
    const replacement = { ...correction, id: "2".repeat(64), comparison: second.comparison, replaces_check_id: original.id };
    const scale = { status: "calibrated", denominator: 50 };
    const geometry = { polygon_m: [0, 0, 3, 0, 3, 3, 0, 3], area_m2: 9 };
    const before = { ...scale, calibration: { denominator: 50, checks: [original] } };
    const after = { ...scale, calibration: { denominator: 50, checks: [original, replacement] } };
    expect(surfaceScaleUsable(before, geometry)).toBe(false);
    expect(surfaceScaleUsable(after, geometry)).toBe(true);
  });
});
