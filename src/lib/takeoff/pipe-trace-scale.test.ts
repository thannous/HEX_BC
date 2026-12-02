import { expect, it } from "vitest";
import { pipeTraceScaleUsable } from "./pipe-trace-scale";
import type { VectorPageRecord } from "./vectors/persistence";
import type { CalibrationCheck } from "./vectors/calibration-check";

const metrePerPoint = (1000 * 72) / 25.4;
const check: CalibrationCheck = {
  id: "f".repeat(64),
  calibration_line: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
  ],
  check_line: [
    { x: 0, y: 1 },
    { x: 1, y: 1 },
  ],
  zone: [
    { x: 0, y: 0 },
    { x: 10, y: 10 },
  ],
  expected: "1",
  unit: "m",
  comparison: { text: "1 m", value_m: 1, measured_m: 1, consistent: true, tolerance: 0.03, tolerance_rate: 0.03 },
};
const scale: VectorPageRecord["scale"] = {
  status: "calibrated",
  reason: null,
  denominator: metrePerPoint,
  cartouche: null,
  format: { cartouche: null, page_mm: [300, 200], matches: true },
  cotes: [],
  calibration: { source: "Plan témoin", denominator: metrePerPoint, multiple_scales: true, checks: [check] },
};
it("keeps the complete path inside one checked calibration zone on a multi-scale plan", () => {
  expect(pipeTraceScaleUsable(scale, [[1, 2, 8, 2]])).toBe(true);
  expect(
    pipeTraceScaleUsable(scale, [
      [1, 2, 8, 2],
      [8, 2, 11, 2],
    ]),
  ).toBe(false);
});
it("refuses a crossing of a contradicted zone even with a second positive check", () => {
  expect(
    pipeTraceScaleUsable(
      {
        ...scale,
        calibration: {
          ...scale.calibration!,
          checks: [
            check,
            {
              ...check,
              zone: [
                { x: 3, y: 1 },
                { x: 5, y: 3 },
              ],
              comparison: { ...check.comparison, consistent: false },
            },
          ],
        },
      },
      [[1, 2, 8, 2]],
    ),
  ).toBe(false);
});

it("requires a checked zone when an older calibration did not record the number of scales", () => {
  const older = { ...scale, calibration: { ...scale.calibration!, multiple_scales: undefined } };
  expect(pipeTraceScaleUsable(older, [[1, 2, 8, 2]])).toBe(true);
  expect(pipeTraceScaleUsable(older, [[1, 2, 11, 2]])).toBe(false);
  expect(pipeTraceScaleUsable({ ...older, calibration: { ...older.calibration, checks: [] } })).toBe(false);
});
