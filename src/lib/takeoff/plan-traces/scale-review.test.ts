import { describe, expect, it } from "vitest";

import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

import { printedDimensions } from "./printed-dimensions";
import { reviewPageScale, scaleAgreement } from "./scale-review";

const title = { denominator: 50, text: "Échelle 1/50", labelled: true };
const sizeOnly: VectorPageRecord["scale"] = {
  status: "format", reason: null, denominator: 50, cartouche: title,
  format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
};

// Draw a dimension with a stroke crossing each end. Its label alone is never evidence.
function dimension(metres: number, clipped?: Uint8Array) {
  const width = metres * 1000 / 50 * 72 / 25.4;
  const end = 100 + width;
  return printedDimensions({
    denominator: 50,
    texts: [{ str: "5,00", x: 100 + width / 2 - 9.6, y: 98, width: 19.2, height: 8, angle: 0 }],
    segments: new Float32Array([100, 100, end, 100, 97, 103, 103, 97, end - 3, 103, end + 3, 97]),
    clippedEnds: clipped,
  });
}

describe("scale corroborated by the drawing", () => {
  it("measures a real span and uses the least concordant control, not a probability", () => {
    const cotes = [...dimension(5), ...dimension(4.96)];
    expect(cotes).toHaveLength(2);
    expect(reviewPageScale(null, null, 50, cotes)).toMatchObject({ state: "verified", agreement: { percent: 99.2 } });
    expect(reviewPageScale({ ...sizeOnly, status: "verified", cotes }, null, null))
      .toMatchObject({ state: "verified", agreement: { percent: 99.2 } });
    expect(scaleAgreement([{ ...cotes[0], measured_m: 5 }])?.percent).toBe(100);
  });

  it("keeps the independent check when applying the printed scale, never when confirming a different one", () => {
    expect(reviewPageScale(null, 50, 50, dimension(4.96))).toMatchObject({ state: "confirmed", agreement: { percent: 99.2 } });
    expect(reviewPageScale(null, 50, 50, dimension(4.6))).toMatchObject({ state: "check", agreement: { percent: 92 } });
    expect(reviewPageScale(null, 100, 50, dimension(4.96))).toMatchObject({ state: "confirmed", agreement: null });
  });

  it("treats a corrected scale as confirmed unless checks on the calibration fail", () => {
    const corrected: VectorPageRecord["scale"] = {
      ...sizeOnly, status: "calibrated", denominator: 75,
      calibration: { denominator: 75, source: "Plan témoin", multiple_scales: false },
    };
    expect(reviewPageScale(corrected, null, null)).toMatchObject({ state: "confirmed", denominator: 75, agreement: null });
    expect(reviewPageScale({ ...corrected, cotes: dimension(4.5) }, null, null)).toMatchObject({ state: "check" });
  });

  it("respects a stored pipe proof over a rejected number, without inventing dimensional precision", () => {
    const byPipes: VectorPageRecord["scale"] = {
      ...sizeOnly, status: "verified", pipes: { matched: 20, labels: 24 }, cotes: dimension(4.5),
    };
    expect(reviewPageScale(byPipes, null, null)).toMatchObject({
      state: "verified", denominator: 50, agreement: null, note: expect.stringContaining("20 diamètres concordants sur 24"),
    });
    expect(reviewPageScale({ ...byPipes, cartouche: null }, null, null).state).toBe("verified");
    expect(reviewPageScale({ ...byPipes, status: "unverified" }, null, null).state).toBe("check");
    expect(reviewPageScale({ ...byPipes, calibration: {
      denominator: 50, source: "Contrôle", multiple_scales: false,
      checks: [{ id: "c".repeat(64), calibration_line: [{ x: 0, y: 0 }, { x: 1, y: 0 }], check_line: [{ x: 0, y: 1 }, { x: 1, y: 1 }],
        zone: null, expected: "5", unit: "m", comparison: { ...dimension(4.5)[0], tolerance: 0.1, tolerance_rate: 0.02 } }],
    } }, null, null).state).toBe("check");
  });

  it("keeps a contradicting control visible and vetoes a favourable one", () => {
    const cotes = [...dimension(5), ...dimension(4.6)];
    expect(reviewPageScale(null, null, 50, cotes)).toMatchObject({ state: "check", agreement: { percent: 92 } });
    expect(reviewPageScale({ ...sizeOnly, status: "verified", cotes }, null, null).state).toBe("check");
  });

  it("neither verifies a paper format, a clipped mark or an ambiguous sheet nor invents a percentage", () => {
    expect(dimension(5, new Uint8Array([0, 0, 1]))).toEqual([]);
    expect(reviewPageScale(sizeOnly, null, null)).toMatchObject({ state: "check", agreement: null });
    expect(reviewPageScale({ ...sizeOnly, status: "unverified", reason: "ambiguous_scale" }, null, null))
      .toMatchObject({ state: "check", denominator: null, agreement: null });
    expect(reviewPageScale(null, null, null)).toMatchObject({ state: "missing", agreement: null });
    expect(reviewPageScale(null, 75, 50, dimension(5))).toMatchObject({ state: "confirmed", denominator: 75, agreement: null });
  });
});
