import { describe, expect, it } from "vitest";

import {
  PLAN_TRACE_LIMITS, planTracePageSetSchema, planTraceShapeSchema, type PlanTraceHandScale, type PlanTraceShape,
} from "@/lib/takeoff/plan-traces/contracts";
import { planTraceShapeProblem } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_TRACE_SCALE_REFUSALS } from "@/lib/takeoff/plan-traces/scale";
import {
  PLAN_TRACE_SUM_REFUSALS, describePlanTraceValue, formatPlanTraceValue, planTraceValue, previewSurface, sumPlanTraceValues, valueAt, type PlanTraceValue,
} from "@/lib/takeoff/plan-traces/values";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

// A fictional A3 sheet in landscape at a fictional verified 1/50.
const size = { width: 1190, height: 842 };
const verified: VectorPageRecord["scale"] = {
  status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true },
  format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
};
const at = (x: number, y: number) => ({ x: x / size.width, y: y / size.height });
/** 1 000 mm of paper: 50 m at 1/50. */
const metrePoints = 1000 / MM_PER_POINT;
const run: PlanTraceShape = { kind: "length", points: [at(100, 100), at(100 + metrePoints / 2, 100), at(100 + metrePoints / 2, 100 + metrePoints / 2)] };
const room: PlanTraceShape = { kind: "surface", points: [at(100, 100), at(200, 100), at(200, 200), at(100, 200)] };
const context = { scale: verified, hand: null, size };

describe("the value of a tracé", () => {
  it("previews the same surface as a full check, including a crossing, a touch, a flat outline and a missing scale", () => {
    const corners = [at(100, 100), at(200, 100), at(200, 200), at(100, 200)];
    for (const laid of [corners.slice(0, 2), corners.slice(0, 3), corners, [corners[0], corners[2], corners[1], corners[3]]]) {
      for (const scale of [verified, null]) {
        const preview = previewSurface(laid, { ...context, scale });
        const closed = { kind: "surface" as const, points: laid };
        expect(preview(null)).toEqual(planTraceShapeProblem(closed) ? null : planTraceValue(closed, { ...context, scale }));
        for (const x of [50, 100, 150, 200, 250]) for (const y of [50, 100, 150, 200, 250]) {
          const point = at(x, y);
          const shape = { kind: "surface" as const, points: [...laid, point] };
          const expected = planTraceShapeProblem(shape) ? null : planTraceValue(shape, { ...context, scale });
          expect(preview(point)).toEqual(expected);
        }
      }
    }
  });

  it("is derived from its points, the page's size and the scale", () => {
    const value = planTraceValue(run, context);
    expect(value).toMatchObject({ measure: "length", scale: { denominator: 50 } });
    expect((value as { metres: number }).metres).toBeCloseTo(50, 9);
    expect(formatPlanTraceValue(value!)).toBe("50,00 m");
    const area = planTraceValue(room, context);
    // 100 pt of paper is 35,28 mm, 1,764 m at 1/50.
    expect((area as { squareMetres: number }).squareMetres).toBeCloseTo((100 * MM_PER_POINT * 50 / 1000) ** 2, 9);
    expect(formatPlanTraceValue(area!)).toBe("3,11 m²");
  });

  it("is none for ink and notes", () => {
    expect(planTraceValue({ kind: "note", at: at(10, 10), text: "Voir CCTP" }, context)).toBeNull();
    expect(planTraceValue({ kind: "ink", ink: "pencil", weight_pt: 1, points: [at(10, 10)] }, context)).toBeNull();
  });

  it("is refused with its sentence when the scale is, or when the shape means nothing", () => {
    const refused = planTraceValue(run, { ...context, scale: null });
    expect(refused).toEqual({ measure: "length", refused: PLAN_TRACE_SCALE_REFUSALS.no_reading });
    expect(formatPlanTraceValue(refused!)).toBe("—");
    expect(describePlanTraceValue(refused!)).toBe(`sans valeur : ${PLAN_TRACE_SCALE_REFUSALS.no_reading}`);
    const crossing: PlanTraceShape = { kind: "surface", points: [at(100, 100), at(200, 200), at(200, 100), at(100, 200)] };
    expect(planTraceValue(crossing, context)).toMatchObject({ refused: "Le contour de cette surface se croise : redessinez-le sans le recouper." });
  });

  it("says it rests on a scale posed by hand", () => {
    const hand: PlanTraceHandScale = { from: at(100, 700), to: at(300, 700), length: (200 * MM_PER_POINT * 50) / 1000, unit: "m" };
    const value = planTraceValue(run, { scale: null, hand, size })!;
    expect(describePlanTraceValue(value)).toBe("50,00 m, échelle posée à la main · 1/50");
  });

  it("follows a stroke in progress at the scale asked at its start", () => {
    const scale = { usable: true as const, denominator: 50, provenance: { kind: "page" as const, status: "verified" as const } };
    expect(valueAt({ kind: "length", points: [at(100, 100)] }, size, scale)).toMatchObject({ metres: 0 });
    expect(formatPlanTraceValue(valueAt({ kind: "length", points: [at(100, 100), at(100 + metrePoints / 10, 100)] }, size, scale))).toBe("5,00 m");
  });
});

describe("the sum of a set of tracés", () => {
  const page = planTraceValue(run, context)!;
  const hand = planTraceValue(run, { scale: null, size, hand: { from: at(100, 700), to: at(300, 700), length: 7.056, unit: "m" } })!;
  const refused = planTraceValue(run, { ...context, scale: null })!;

  it("adds lengths at one scale and says nothing more", () => {
    expect(sumPlanTraceValues([page, page])).toMatchObject({ measure: "length", counted: 2, leftOut: 0, mixed: false, note: null });
    expect((sumPlanTraceValues([page, page]) as { total: number }).total).toBeCloseTo(100, 9);
  });

  it("says when it mixes scales of different provenance, and which", () => {
    const sum = sumPlanTraceValues([page, hand]);
    expect(sum).toMatchObject({ mixed: true });
    expect((sum as { note: string }).note).toMatch(/^Somme de mesures à des échelles différentes : page vérifiée · 1\/50 ; échelle posée à la main/);
  });

  it("leaves out and counts the tracés without value", () => {
    expect(sumPlanTraceValues([page, refused, refused])).toMatchObject({ counted: 1, leftOut: 2, note: "2 tracés sans valeur ne sont pas comptés." });
  });

  it("refuses to add lengths and surfaces, nothing, or only refusals", () => {
    const area = planTraceValue(room, context) as PlanTraceValue;
    expect(sumPlanTraceValues([page, area])).toEqual({ refused: PLAN_TRACE_SUM_REFUSALS.units });
    expect(sumPlanTraceValues([])).toEqual({ refused: PLAN_TRACE_SUM_REFUSALS.empty });
    expect(sumPlanTraceValues([refused])).toEqual({ refused: PLAN_TRACE_SUM_REFUSALS.none });
  });
});

describe("the contracts of a tracé", () => {
  const point = { x: 0.5, y: 0.5 };

  it("refuse coordinates off the page, and a shape that means nothing with its sentence", () => {
    expect(planTraceShapeSchema.safeParse({ kind: "length", points: [point, { x: 1.2, y: 0.5 }] }).success).toBe(false);
    const empty = planTraceShapeSchema.safeParse({ kind: "length", points: [point, point] });
    expect(empty.success ? null : empty.error.issues[0].message).toBe("Ce tracé ne mesure rien : tracez d’un point à un autre.");
  });

  it("hold the limits of a shape", () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ x: index / count, y: (index % 2) / 10 }));
    expect(planTraceShapeSchema.safeParse({ kind: "length", points: many(PLAN_TRACE_LIMITS.points) }).success).toBe(true);
    expect(planTraceShapeSchema.safeParse({ kind: "length", points: many(PLAN_TRACE_LIMITS.points + 1) }).success).toBe(false);
    expect(planTraceShapeSchema.safeParse({ kind: "note", at: point, text: "x".repeat(PLAN_TRACE_LIMITS.noteText + 1) }).success).toBe(false);
    expect(planTraceShapeSchema.safeParse({ kind: "note", at: point, text: "   " }).success).toBe(false);
  });

  it("let no caller state a value", () => {
    expect(planTraceShapeSchema.safeParse({ kind: "length", points: [point, { x: 0.6, y: 0.5 }], metres: 64 }).success).toBe(false);
  });

  it("hold a page's tracés together: unique ids, a bounded number of points", () => {
    const page = { plan_sha256: "c".repeat(64), page: 2,
      geometry: { version: 1, view_box: [0, 0, 1190, 842], rotation: 0, user_unit: 1, width: 1190, height: 842 } };
    const trace = (id: string, points: number) => ({ id, shape: { kind: "ink", ink: "pencil", weight_pt: 1,
      points: Array.from({ length: points }, (_, index) => ({ x: index / points, y: 0.5 })) } });
    const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    expect(planTracePageSetSchema.safeParse({ page, hand_scale: null, traces: [trace(id(1), 10), trace(id(2), 10)] }).success).toBe(true);
    expect(planTracePageSetSchema.safeParse({ page, hand_scale: null, traces: [trace(id(1), 10), trace(id(1), 10)] }).success).toBe(false);
    const heavy = Array.from({ length: 11 }, (_, n) => trace(id(n), PLAN_TRACE_LIMITS.inkPoints));
    expect(planTracePageSetSchema.safeParse({ page, hand_scale: null, traces: heavy }).success).toBe(false);
  });
});
