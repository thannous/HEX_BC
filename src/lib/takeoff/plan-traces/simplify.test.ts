import { describe, expect, it } from "vitest";

import { PLAN_TRACE_LIMITS, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { areaInSquarePoints, lengthInPoints, perimeterInPoints } from "@/lib/takeoff/plan-traces/geometry";
import { PLAN_STROKE_LENGTH_BUDGET, PLAN_STROKE_REFUSALS, PLAN_STROKE_TOLERANCE_PX, simplifyStroke, strokeToShape } from "@/lib/takeoff/plan-traces/simplify";

// A fictional A3 sheet in landscape, in points.
const size = { width: 1190.55, height: 841.89 };

/** A repeatable random series (Park–Miller), so that every run tests the same strokes. */
function series(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647;
  };
  return { next, gauss: () => Math.sqrt(-2 * Math.log(next() + 1e-12)) * Math.cos(2 * Math.PI * next()) };
}

/**
 * A pipe run followed by hand at `scale` screen pixels per point: 300 pt along, a bend of 40 pt radius, 200 pt down;
 * a sample every `stepPx` screen pixels (a pen at 240 Hz), each off the run by a jitter of `jitterPx` pixels.
 */
function followedRun(scale: number, stepPx: number, jitterPx: number, seed = 7): PlanTracePoint[] {
  const { gauss } = series(seed);
  const step = stepPx / scale;
  const jitter = () => (gauss() * jitterPx) / scale;
  const at = (x: number, y: number) => ({ x: (x + jitter()) / size.width, y: (y + jitter()) / size.height });
  const samples: PlanTracePoint[] = [];
  for (let s = 0; s <= 300; s += step) samples.push(at(100 + s, 200));
  for (let angle = 0; angle <= Math.PI / 2; angle += step / 40) samples.push(at(400 + 40 * Math.sin(angle), 240 - 40 * Math.cos(angle)));
  for (let s = 0; s <= 200; s += step) samples.push(at(440, 240 + s));
  return samples;
}

const shortening = (raw: readonly PlanTracePoint[], kept: readonly PlanTracePoint[]) => lengthInPoints(raw, size) - lengthInPoints(kept, size);

describe("the simplification of a stroke followed by hand", () => {
  it("never makes it longer, and takes less than 1 % of its length — the stated bound — on runs drawn at any zoom", () => {
    for (const [scale, stepPx, jitterPx] of [[1, 1.5, 0], [1, 1.5, 0.15], [1, 1.5, 0.3], [2, 2, 0.3], [0.5, 1, 0.3], [4, 3, 0.8]]) {
      const raw = followedRun(scale, stepPx, jitterPx);
      const kept = simplifyStroke(raw, { size, scale, tolerancePx: PLAN_STROKE_TOLERANCE_PX.measure });
      const lost = shortening(raw, kept);
      expect(lost).toBeGreaterThanOrEqual(-1e-9);
      expect(lost).toBeLessThanOrEqual(PLAN_STROKE_LENGTH_BUDGET * lengthInPoints(kept, size) + 1e-9);
    }
  });

  it("holds the bound on random scribbles, whatever their shape", () => {
    const { next } = series(42);
    for (let stroke = 0; stroke < 200; stroke += 1) {
      const raw = Array.from({ length: 20 + Math.floor(next() * 300) }, () => ({ x: next(), y: next() }));
      const scale = 0.25 + next() * 8;
      const kept = simplifyStroke(raw, { size, scale, tolerancePx: 1 + next() * 4 });
      const lost = shortening(raw, kept);
      expect(lost).toBeGreaterThanOrEqual(-1e-9);
      expect(lost).toBeLessThanOrEqual(PLAN_STROKE_LENGTH_BUDGET * lengthInPoints(kept, size) + 1e-9);
    }
  });

  it("keeps a handful of vertices of a steady run and the length of what the hand followed", () => {
    const raw = followedRun(1, 1.5, 0);
    const kept = simplifyStroke(raw, { size, scale: 1, tolerancePx: 1 });
    expect(raw.length).toBeGreaterThan(300);
    expect(kept.length).toBeLessThan(15);
    // 300 + a quarter circle of 40 + 200, in points, within a point: the bend kept as chords within a pixel of it.
    expect(Math.abs(lengthInPoints(kept, size) - (500 + 20 * Math.PI))).toBeLessThan(1);
  });

  it("keeps raw samples only, the first and the last among them", () => {
    const raw = followedRun(2, 2, 0.3);
    const kept = simplifyStroke(raw, { size, scale: 2, tolerancePx: 1 });
    expect(kept[0]).toEqual(raw[0]);
    expect(kept.at(-1)).toEqual(raw.at(-1));
    for (const point of kept) expect(raw).toContainEqual(point);
  });

  it("passes within the tolerance of every sample it drops, at the zoom of capture", () => {
    const scale = 3;
    const raw = followedRun(scale, 2, 0.4);
    const kept = simplifyStroke(raw, { size, scale, tolerancePx: 1 });
    const toPx = (point: PlanTracePoint) => ({ x: point.x * size.width * scale, y: point.y * size.height * scale });
    for (const sample of raw.map(toPx)) {
      const gaps = kept.slice(1).map((point, index) => {
        const [a, b] = [toPx(kept[index]), toPx(point)];
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((sample.x - a.x) * dx + (sample.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(sample.x - (a.x + t * dx), sample.y - (a.y + t * dy));
      });
      expect(Math.min(...gaps)).toBeLessThanOrEqual(1 + 1e-9);
    }
  });

  it("moves a surface's area by at most the tolerance times its perimeter", () => {
    const { gauss } = series(3);
    const scale = 1.5;
    const raw: PlanTracePoint[] = [];
    for (let angle = 0; angle < 2 * Math.PI; angle += 0.01) {
      raw.push({ x: (500 + 120 * Math.cos(angle) + gauss() * 0.3 / scale) / size.width, y: (400 + 80 * Math.sin(angle) + gauss() * 0.3 / scale) / size.height });
    }
    const kept = simplifyStroke(raw, { size, scale, tolerancePx: 1, closed: true });
    expect(kept.length).toBeLessThan(raw.length);
    const moved = Math.abs(areaInSquarePoints(raw, size) - areaInSquarePoints(kept, size));
    expect(moved).toBeLessThanOrEqual((1 / scale) * perimeterInPoints(raw, size));
  });
});

describe("a finished stroke as the shape it keeps", () => {
  const capture = { size, scale: 1 };

  it("keeps a length, a surface and an ink stroke, the ink's width on screen kept as a width on paper", () => {
    const run = followedRun(1, 1.5, 0.1);
    expect(strokeToShape(run, { kind: "length" }, capture)).toMatchObject({ shape: { kind: "length" } });
    const ring = [{ x: 0.2, y: 0.2 }, { x: 0.4, y: 0.2 }, { x: 0.4, y: 0.4 }, { x: 0.2, y: 0.4 }];
    expect(strokeToShape(ring, { kind: "surface" }, capture)).toMatchObject({ shape: { kind: "surface", points: ring } });
    expect(strokeToShape(run, { kind: "ink", ink: "pencil", widthPx: 3 }, { size, scale: 2 }))
      .toMatchObject({ shape: { kind: "ink", ink: "pencil", weight_pt: 1.5 } });
  });

  it("says why a stroke cannot be kept: a surface without area, a length that spans nothing, one too detailed", () => {
    expect(strokeToShape([{ x: 0.2, y: 0.2 }, { x: 0.3, y: 0.2 }], { kind: "surface" }, capture))
      .toEqual({ refused: PLAN_STROKE_REFUSALS.tooShortSurface });
    expect(strokeToShape([{ x: 0.2, y: 0.2 }], { kind: "length" }, capture)).toEqual({ refused: "Ce tracé ne mesure rien : tracez d’un point à un autre." });
    // A zigzag whose every turn the hand meant: nothing can be dropped.
    const zigzag = Array.from({ length: PLAN_TRACE_LIMITS.points + 10 }, (_, index) => ({ x: index / 1200, y: index % 2 === 0 ? 0.1 : 0.2 }));
    expect(strokeToShape(zigzag, { kind: "length" }, capture)).toEqual({ refused: PLAN_STROKE_REFUSALS.tooDetailed });
  });
});
