import { describe, expect, it } from "vitest";

import type { PlanTraceHandScale, PlanTraceMeasureShape } from "@/lib/takeoff/plan-traces/contracts";
import { PLAN_TRACE_SCALE_REFUSALS as SAYS, handScaleDenominator, planTraceChipScaleNote, planTraceScale, planTraceScaleLabel } from "@/lib/takeoff/plan-traces/scale";
import type { CalibrationCheck } from "@/lib/takeoff/vectors/calibration-check";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

// A fictional A3 sheet in landscape, its scales and checks invented for the tests.
const size = { width: 1190, height: 842 };
type Scale = VectorPageRecord["scale"];

const base: Scale = {
  status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true },
  format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
};
const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
const run = (...points: [number, number][]): PlanTraceMeasureShape => ({ kind: "length", points: points.map(([x, y]) => at(x, y)) });
const room = (x0: number, y0: number, x1: number, y1: number): PlanTraceMeasureShape =>
  ({ kind: "surface", points: [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)] });
/** A dimension of 200 pt on paper (70,6 mm) read as 3,53 m: 1/50. */
const hand: PlanTraceHandScale = { from: at(100, 700), to: at(300, 700), length: (200 * MM_PER_POINT * 50) / 1000, unit: "m" };

const check = (zone: [number, number, number, number] | null, consistent: boolean, id = "a"): CalibrationCheck => ({
  id: id.repeat(64), calibration_line: [{ x: 0, y: 0 }, { x: 1, y: 0 }], check_line: [{ x: 0, y: 1 }, { x: 1, y: 1 }],
  zone: zone && [{ x: zone[0], y: zone[1] }, { x: zone[2], y: zone[3] }], expected: "1", unit: "m",
  comparison: { text: "1 m", value_m: 1, measured_m: 1, consistent, tolerance: 0.02, tolerance_rate: 0.02 },
});
const calibrated = (checks: CalibrationCheck[], multiple = true): Scale => ({
  ...base, status: "calibrated", cartouche: null,
  calibration: { denominator: 50, source: "Plan témoin", multiple_scales: multiple, checks },
});
const zoned: Scale = {
  ...base, status: "zoned", denominator: null, reason: null,
  zones: [
    { title: "Plan d’ensemble", bounds_pt: null, denominator: 100, status: "verified", cotes: [] },
    { title: "Détail A", bounds_pt: { x0: 800, y0: 100, x1: 1100, y1: 400 }, denominator: 20, status: "verified", cotes: [] },
    { title: "Détail B", bounds_pt: { x0: 800, y0: 450, x1: 1100, y1: 800 }, denominator: 25, status: "no_dimension", cotes: [] },
  ],
};
const answer = (scale: Scale | null, shape: PlanTraceMeasureShape, handScale: PlanTraceHandScale | null = null) =>
  planTraceScale({ scale, hand: handScale, size, shape });

describe("a page whose reading gives a usable scale", () => {
  it("measures with a verified page's scale, and says where it comes from", () => {
    const scale = answer(base, run([100, 100], [500, 100]));
    expect(scale).toEqual({ usable: true, denominator: 50, provenance: { kind: "page", status: "verified" } });
    expect(planTraceScaleLabel(scale as Extract<typeof scale, { usable: true }>)).toBe("page vérifiée · 1/50");
  });

  it("measures inside a zone whose cote was checked on a calibrated page of several scales", () => {
    expect(answer(calibrated([check([100, 100, 600, 500], true)]), run([200, 200], [400, 200])))
      .toMatchObject({ usable: true, denominator: 50, provenance: { kind: "page", status: "calibrated" } });
  });

  it("measures in the view of a zoned page the tracé lies in, at that view's scale", () => {
    expect(answer(zoned, run([850, 150], [1000, 150]))).toEqual({ usable: true, denominator: 20, provenance: { kind: "zone", title: "Détail A" } });
    expect(answer(zoned, run([100, 150], [600, 150]))).toMatchObject({ usable: true, denominator: 100 });
    expect(answer(zoned, room(850, 150, 1000, 300))).toMatchObject({ usable: true, denominator: 20, provenance: { kind: "zone", title: "Détail A" } });
  });

  it("measures a surface with the cartouche's scale when its format matches, as the reading's rooms are", () => {
    const format: Scale = { ...base, status: "format" };
    expect(answer(format, room(100, 100, 300, 300))).toMatchObject({ usable: true, provenance: { kind: "page", status: "format" } });
  });

  it("prefers the page's scale to one posed by hand", () => {
    expect(answer(base, run([100, 100], [500, 100]), { ...hand, length: 10 })).toMatchObject({ provenance: { kind: "page" } });
  });
});

describe("every refusal says what to do", () => {
  it("refuses a length on a cartouche scale no cote checked", () => {
    expect(answer({ ...base, status: "format" }, run([100, 100], [500, 100])))
      .toEqual({ usable: false, reason: "format_only", sentence: SAYS.format_only });
  });

  it("names why a page has no scale", () => {
    const unverified = { ...base, status: "unverified" as const, denominator: null };
    expect(answer(null, run([1, 1], [100, 1]))).toMatchObject({ reason: "no_reading", sentence: SAYS.no_reading });
    expect(answer({ ...unverified, reason: "no_scale" }, run([1, 1], [100, 1]))).toMatchObject({ sentence: SAYS.no_scale });
    expect(answer({ ...unverified, reason: "no_dimension_format_unknown" }, run([1, 1], [100, 1])))
      .toMatchObject({ sentence: "Échelle non vérifiée : posez-la sur une cote connue." });
    expect(answer({ ...unverified, reason: "dimension_mismatch" }, run([1, 1], [100, 1]))).toMatchObject({ sentence: SAYS.dimension_mismatch });
    expect(answer({ ...unverified, reason: "ambiguous_scale" }, run([1, 1], [100, 1]))).toMatchObject({ sentence: SAYS.ambiguous_scale });
  });

  it("refuses a tracé that crosses two views of different scales", () => {
    expect(answer(zoned, run([600, 150], [900, 150]))).toEqual({ usable: false, reason: "crosses_zones",
      sentence: "Ce tracé traverse deux zones d’échelles différentes : mesurez chaque portion dans sa zone." });
  });

  it("refuses a tracé in a view whose scale no cote verified", () => {
    expect(answer(zoned, run([850, 500], [1000, 500]))).toMatchObject({ reason: "zone_unverified", sentence: SAYS.zone_unverified });
  });

  it("refuses a page or a place a checked cote contradicts", () => {
    expect(answer(calibrated([check(null, false)]), run([200, 200], [400, 200]))).toMatchObject({ reason: "page_contradicted" });
    const contradicted = calibrated([check([100, 100, 600, 500], true), check([300, 150, 350, 250], false, "b")]);
    expect(answer(contradicted, run([200, 200], [400, 200]))).toMatchObject({ reason: "contradicted_here", sentence: SAYS.contradicted_here });
    expect(answer(contradicted, room(200, 180, 400, 300))).toMatchObject({ reason: "contradicted_here" });
  });

  it("refuses a tracé outside every checked zone of a page of several scales", () => {
    const page = calibrated([check([100, 100, 600, 500], true)]);
    expect(answer(page, run([700, 200], [900, 200]))).toMatchObject({ reason: "outside_checked_zone", sentence: SAYS.outside_checked_zone });
    expect(answer(page, room(700, 200, 900, 300))).toMatchObject({ reason: "outside_checked_zone" });
  });
});

describe("a scale posed by hand", () => {
  it("serves a page without a scale, and says it was posed by hand", () => {
    const scale = answer(null, run([100, 100], [500, 100]), hand);
    expect(scale).toMatchObject({ usable: true, provenance: { kind: "hand" } });
    expect((scale as { denominator: number }).denominator).toBeCloseTo(50, 9);
    expect(planTraceScaleLabel(scale as Extract<typeof scale, { usable: true }>)).toBe("échelle posée à la main · 1/50");
    expect(answer({ ...base, status: "format" }, run([100, 100], [500, 100]), hand)).toMatchObject({ provenance: { kind: "hand" } });
  });

  it("serves a view of a zoned page without a verified scale when it was posed in that view", () => {
    const inB: PlanTraceHandScale = { ...hand, from: at(820, 600), to: at(1080, 600) };
    expect(answer(zoned, run([850, 500], [1000, 500]), inB)).toMatchObject({ usable: true, provenance: { kind: "hand" } });
    expect(answer(zoned, run([850, 500], [1000, 500]), hand)).toMatchObject({ reason: "hand_other_zone", sentence: SAYS.hand_other_zone });
  });

  it("never serves across the views of a page known to carry several scales, nor bypasses a contradicted check", () => {
    const ambiguous: Scale = { ...base, status: "unverified", denominator: null, reason: "ambiguous_scale" };
    expect(answer(ambiguous, run([100, 100], [500, 100]), hand)).toMatchObject({ reason: "hand_several_scales" });
    expect(answer(zoned, run([600, 150], [900, 150]), hand)).toMatchObject({ reason: "hand_several_scales" });
    expect(answer(calibrated([check(null, false)]), run([200, 200], [400, 200]), hand)).toMatchObject({ reason: "page_contradicted" });
  });

  it("refuses a dimension pointed too short, or a length that gives no drawing scale", () => {
    expect(handScaleDenominator({ ...hand, to: at(120, 700) }, size)).toEqual({ reason: "hand_too_short", sentence: SAYS.hand_too_short });
    expect(handScaleDenominator({ ...hand, length: 3530, unit: "m" }, size)).toMatchObject({ reason: "hand_implausible" });
    expect(answer(null, run([100, 100], [500, 100]), { ...hand, length: 3530 })).toMatchObject({ reason: "hand_implausible", sentence: SAYS.hand_implausible });
  });

  it("gives the same scale whatever the unit the length was typed in", () => {
    const metres = handScaleDenominator(hand, size) as { denominator: number };
    const millimetres = handScaleDenominator({ ...hand, length: hand.length * 1000, unit: "mm" }, size) as { denominator: number };
    expect(millimetres.denominator).toBeCloseTo(metres.denominator, 9);
  });
});

describe("what a value's chip says of its scale", () => {
  it("names it as a scale, and only when it is not the page's own checked one", () => {
    const usable = (provenance: Parameters<typeof planTraceChipScaleNote>[0]["provenance"]) =>
      planTraceChipScaleNote({ usable: true, denominator: 50, provenance });
    expect(usable({ kind: "hand" })).toBe("échelle posée");
    expect(usable({ kind: "page", status: "format" })).toBe("échelle du cartouche");
    expect(usable({ kind: "zone", title: "Détail A" })).toBe("échelle de zone");
    expect(usable({ kind: "page", status: "verified" })).toBeNull();
    expect(usable({ kind: "page", status: "calibrated" })).toBeNull();
  });
});
