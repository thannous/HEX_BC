import { expect, it } from "vitest";
import { createPagePipeTraceIndex, pipeTraceScaleUsable } from "./pipe-trace-scale";
import type { PipeTraceItem } from "./vectors/pipe-trace";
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


it("accepts the corrected dimension and ignores only the check that it replaces", () => {
  const wrong = { ...check, comparison: { ...check.comparison, consistent: false } };
  const replacement = { ...check, id: "a".repeat(64), replaces_check_id: wrong.id };
  const corrected = { ...scale, calibration: { ...scale.calibration!, checks: [wrong, replacement] } };
  expect(pipeTraceScaleUsable(corrected, [[1, 2, 8, 2]])).toBe(true);
});

const zoned: VectorPageRecord["scale"] = {
  ...scale, status: "zoned", denominator: null, calibration: null, zones: [
    { title: "Ensemble", bounds_pt: null, denominator: 100, status: "verified", cotes: [] },
    { title: "Détail", bounds_pt: { x0: 110, y0: 95, x1: 255, y1: 140 }, denominator: 50, status: "verified", cotes: [] },
  ],
};

it("selects the printed view and never joins its pipe to an endpoint in another view's metre coordinates", () => {
  const item = (id: string, zone: number, x: number): PipeTraceItem => ({
    takeoff_item_id: id,
    geometry: { kind: "network", network: "EF", material: "per", dn: 16, scale_zone: zone, segments_m: [[x, 2, x + 2, 2]] },
  });
  const index = createPagePipeTraceIndex([item("ensemble", 0, 0), item("detail", 1, 2)], zoned);
  const hits = index.hitTest({ x: 170, y: 113.4 }, 2);
  expect(hits.map(hit => hit.itemId)).toEqual(["detail"]);
  expect(index.trace(hits[0].id)).toMatchObject({
    length_m: 2, scale: { status: "verified", denominator: 50, zone: "Détail" },
    segments: [{ itemId: "detail" }],
  });
});

it("refuses an overview segment passing through the printed detail with both ends outside", () => {
  expect(pipeTraceScaleUsable(zoned, [[0, 4, 10, 4]], 0)).toBe(false);
});

it("accepts a measured detail endpoint on its printed edge after the metre coordinates were rounded", () => {
  const edgeScale = { ...zoned, zones: zoned.zones!.map((view, i) => i === 1
    ? { ...view, bounds_pt: { x0: 111, y0: 95, x1: 255, y1: 140 } } : view) };
  expect(pipeTraceScaleUsable(edgeScale, [[1.9579, 2, 3, 2]], 1)).toBe(true);
});

it("refuses a pipe lying in, entering or crossing a view the file draws at another scale", () => {
  // In metres at 1/100: a frame of 2 to 4 m across, 1 to 3 m down.
  const pt = (metres: number) => (metres * 1000 * 72) / 25.4 / 100;
  const aside = [{ x0: pt(2), y0: pt(1), x1: pt(4), y1: pt(3) }];
  const plan: VectorPageRecord["scale"] = { ...scale, status: "verified", denominator: 100, calibration: null, view: { denominator: 100, aside } };
  const several = { ...zoned, view: { denominator: 100, aside } };
  for (const [page, zone] of [[plan, undefined], [several, 0]] as const) {
    for (const segment of [[2.5, 2, 3.5, 2], [1, 2, 3, 2], [1, 2, 5, 2]] as const) expect(pipeTraceScaleUsable(page, [segment], zone)).toBe(false);
    expect(pipeTraceScaleUsable(page, [[0.5, 0.5, 3, 0.5]], zone)).toBe(true);
  }
});
