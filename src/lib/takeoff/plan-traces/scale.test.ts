import { describe, expect, it } from "vitest";

import type { PlanTraceHandScale, PlanTraceMeasureShape } from "@/lib/takeoff/plan-traces/contracts";
import { planTraceCommandSchema } from "@/lib/takeoff/plan-traces/api-contracts";
import { PLAN_TRACE_SCALE_REFUSALS as SAYS, HAND_SCALE_MIN_SPAN_PT, HAND_SCALE_RATIO_AXIS, cartoucheHandScale, handScaleDenominator, handScaleForDenominator,
  planTraceChipScaleNote, planTraceScale, planTraceScaleLabel } from "@/lib/takeoff/plan-traces/scale";
import { planTraceValue, previewSurface } from "@/lib/takeoff/plan-traces/values";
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
  it("rechecks the scale at each position of a moving corner, even with a hand scale", () => {
    const laid = [at(500, 140), at(700, 140), at(700, 200)];
    for (const scale of [zoned, calibrated([check([460, 110, 750, 300], true)]), calibrated([check([550, 210, 900, 260], false)], false)]) {
      const context = { scale, size, hand };
      const preview = previewSurface(laid, context);
      for (const tip of [at(500, 200), at(840, 320), at(500, 240), at(500, 200)]) {
        expect(preview(tip)).toEqual(planTraceValue({ kind: "surface", points: [...laid, tip] }, context));
      }
    }
  });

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
    expect(answer({ ...unverified, reason: "view_scale_differs" }, run([1, 1], [100, 1]))).toMatchObject({ sentence: SAYS.view_scale_differs });
    expect(answer({ ...unverified, reason: "ambiguous_scale" }, run([1, 1], [100, 1]))).toMatchObject({ sentence: SAYS.ambiguous_scale });
  });

  it("refuses a tracé that crosses two views of different scales", () => {
    expect(answer(zoned, run([600, 150], [900, 150]))).toEqual({ usable: false, reason: "crosses_zones",
      sentence: "Ce tracé traverse deux zones d’échelles différentes : mesurez chaque portion dans sa zone." });
  });

  it("refuses a tracé in a view whose scale no cote verified", () => {
    expect(answer(zoned, run([850, 500], [1000, 500]))).toMatchObject({ reason: "zone_unverified", sentence: SAYS.zone_unverified });
  });

  it("never gives the plan's scale to a tracé in a view the file draws at another one, with a pipe in it or not", () => {
    const frame = { x0: 800, y0: 450, x1: 1100, y1: 800 };
    const page: Scale = { ...base, view: { denominator: 50, aside: [frame] } };
    const several: Scale = { ...zoned, view: { denominator: 100, aside: [zoned.zones![1].bounds_pt!, { x0: 100, y0: 500, x1: 300, y1: 700 }] }, zones: zoned.zones!.slice(0, 2) };
    for (const [scale, inside, across, outside] of [[page, run([850, 500], [900, 500]), run([700, 500], [1150, 500]), run([100, 100], [500, 100])],
      [several, run([150, 600], [250, 600]), run([50, 600], [400, 600]), run([350, 600], [500, 600])]] as const) {
      for (const shape of [inside, across]) expect(answer(scale, shape, hand)).toEqual({ usable: false, reason: "other_view", sentence: SAYS.other_view });
      expect(answer(scale, outside)).toMatchObject({ usable: true });
    }
    expect(answer(page, room(820, 460, 860, 500))).toMatchObject({ usable: false, reason: "other_view" });
    expect(answer(page, room(100, 460, 160, 500))).toMatchObject({ usable: true, denominator: 50 });
  });

  it("never revives excluded portions of a reviewed sheet with a manual dimension", () => {
    const reviewed: Scale = { ...zoned, zones: [
      { title: "Hors des cadres", bounds_pt: null, denominator: 1, status: "no_dimension", cotes: [] },
      { ...zoned.zones![2], title: "Zone 1 · hors métré" },
    ] };
    expect(answer(reviewed, run([100, 700], [300, 700]), hand)).toMatchObject({ usable: false, reason: "excluded_view" });
    expect(answer(reviewed, run([850, 500], [1000, 500]), { ...hand, from: at(850, 550), to: at(1000, 550) }))
      .toMatchObject({ usable: false, reason: "excluded_view" });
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

describe("the cartouche's ratio posed as the page's hand scale", () => {
  // Sheets as their pages are sized in points: A4 and A1 either way up, A0, and odd sizes (a cropped scan, a strip).
  const sheets = [{ width: 595.276, height: 841.89 }, { width: 841.89, height: 595.276 }, { width: 2383.94, height: 1683.78 },
    { width: 1683.78, height: 2383.94 }, { width: 3370.39, height: 2383.94 }, { width: 1000.123, height: 77.7 }, { width: 61, height: 4000 },
    size];
  const ratios = [1, 2.5, 5, 10, 20, 25, 33.3, 50, 75, 100, 125, 200, 250, 500, 1000, 2500, 5000];

  it("gives its denominator back through the hand scale's own reading, on every sheet, and reads as that ratio", () => {
    for (const sheet of sheets) {
      for (const denominator of ratios) {
        const posed = handScaleForDenominator(denominator, sheet);
        const where = `1/${denominator} on ${sheet.width} × ${sheet.height}`;
        expect(posed, where).not.toBeNull();
        const back = handScaleDenominator(posed!, sheet) as { denominator: number };
        expect(Math.abs(back.denominator - denominator) / denominator, where).toBeLessThan(1e-12);
        expect(planTraceScaleLabel({ usable: true, denominator: back.denominator, provenance: { kind: "hand" } }), where)
          .toBe(`échelle posée à la main · 1/${String(denominator).replace(".", ",")}`);
      }
    }
  });

  it("reads a ratio a float's rounding away from a whole number as that number, and keeps a real decimal", () => {
    const label = (denominator: number) => planTraceScaleLabel({ usable: true, denominator, provenance: { kind: "hand" } });
    expect(label(124.99999999999999)).toBe("échelle posée à la main · 1/125");
    expect(label(50.00000000000001)).toBe("échelle posée à la main · 1/50");
    expect(label(52.34)).toBe("échelle posée à la main · 1/52,3");
    expect(label(49.99)).toBe("échelle posée à la main · 1/50,0");
  });

  it("lays it on the page's horizontal middle axis, inside the page, as long as a dimension pointed must be", () => {
    for (const sheet of sheets) {
      const posed = handScaleForDenominator(50, sheet)!;
      expect({ from: posed.from, to: posed.to }).toEqual(HAND_SCALE_RATIO_AXIS);
      for (const end of [posed.from, posed.to]) {
        for (const value of [end.x, end.y]) {
          expect(value).toBeGreaterThanOrEqual(0);
          expect(value).toBeLessThanOrEqual(1);
        }
      }
      // Horizontal, and as long as a dimension pointed must be.
      expect(posed.to.y).toBe(posed.from.y);
      expect((posed.to.x - posed.from.x) * sheet.width).toBeGreaterThanOrEqual(HAND_SCALE_MIN_SPAN_PT);
      // The real length that span measures at 1/50, in metres.
      expect(posed.unit).toBe("m");
      expect((handScaleDenominator(posed, sheet) as { denominator: number }).denominator).toBeCloseTo(50, 9);
    }
  });

  it("is a command the contract takes as it stands, coordinates rounded or not", () => {
    const posed = handScaleForDenominator(50, size)!;
    const command = { command_version: 1, intent_key: "e1000000-0000-4000-8000-000000000001", seen_revision: 1,
      page: { plan_logical_id: "a0000000-0000-4000-8000-000000000001", plan_file_id: "b0000000-0000-4000-8000-000000000001",
        plan_generation: null, plan_content_sha256: "c".repeat(64), page: 1,
        geometry: { version: 1, view_box: [0, 0, size.width, size.height], rotation: 0, user_unit: 1, width: size.width, height: size.height } },
      gestures: [{ type: "set_scale", ...posed }] };
    expect(planTraceCommandSchema.safeParse(command).success).toBe(true);
    // At most 30 decimals in the database (takeoff_plan_trace_precise): a float written in JSON has at most 17 digits.
    expect(String(posed.length).replace(/^\d+\.?/, "").length).toBeLessThanOrEqual(30);
  });

  it("is refused where no hand scale could carry it", () => {
    expect(handScaleForDenominator(50, { width: 50, height: 500 })).toBeNull();
    expect(handScaleForDenominator(20_000, size)).toBeNull();
    expect(handScaleForDenominator(0, size)).toBeNull();
  });

  it("is offered from an unchecked cartouche, and every tracé of the page then reads at its ratio", () => {
    const unverified: Scale = { ...base, status: "unverified", denominator: null, reason: "no_dimension_format_differs",
      cartouche: { denominator: 50, text: "1/50", labelled: true } };
    const offer = cartoucheHandScale(unverified, size);
    expect(offer).toMatchObject({ denominator: 50, ratio: "1/50" });
    const scale = answer(unverified, run([100, 100], [300, 100]), offer!.hand);
    expect(scale).toEqual({ usable: true, denominator: 50, provenance: { kind: "hand" } });
    expect(planTraceScaleLabel(scale as Extract<typeof scale, { usable: true }>)).toBe("échelle posée à la main · 1/50");
    // 200 points of paper at 1/50: 3,53 m.
    expect(planTraceValue(run([100, 100], [300, 100]), { scale: unverified, hand: offer!.hand, size })).toMatchObject({ metres: (200 * MM_PER_POINT * 50) / 1000 });
    expect(cartoucheHandScale({ ...unverified, cartouche: { denominator: 2.5, text: "1/2,5", labelled: true } }, size)?.ratio).toBe("1/2,5");
  });

  it("is not offered without a ratio, on a page of several scales, or where a dimension or a check contradicts it", () => {
    const unverified: Scale = { ...base, status: "unverified", denominator: null, reason: "no_dimension_format_unknown" };
    expect(cartoucheHandScale(null, size)).toBeNull();
    expect(cartoucheHandScale({ ...unverified, cartouche: null }, size)).toBeNull();
    expect(cartoucheHandScale({ ...unverified, reason: "ambiguous_scale" }, size)).toBeNull();
    expect(cartoucheHandScale(zoned, size)).toBeNull();
    expect(cartoucheHandScale({ ...unverified, reason: "dimension_mismatch" }, size)).toBeNull();
    expect(cartoucheHandScale({ ...unverified, reason: "view_scale_differs", view: { denominator: 51 } }, size)).toBeNull();
    expect(cartoucheHandScale({ ...calibrated([check([100, 100, 600, 500], true)]), cartouche: base.cartouche }, size)).toBeNull();
    expect(cartoucheHandScale({ ...calibrated([check(null, false)], false), cartouche: base.cartouche }, size)).toBeNull();
    expect(cartoucheHandScale({ ...calibrated([check([300, 150, 350, 250], false)], false), cartouche: base.cartouche }, size)).toBeNull();
    // A calibrated page, even one said of a single scale and consistent: its calibration is its scale.
    expect(cartoucheHandScale({ ...calibrated([check(null, true)], false), cartouche: base.cartouche }, size)).toBeNull();
    // Its several scales not said, at another denominator than the title block's: 1/50 would override it outside its checked zones.
    const silent: Scale = { ...base, status: "calibrated", reason: null,
      calibration: { denominator: 100, source: "Plan témoin", checks: [check([100, 100, 600, 500], true)] } };
    expect(cartoucheHandScale(silent, size)).toBeNull();
  });
});
