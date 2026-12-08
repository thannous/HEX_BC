import { describe, expect, it } from "vitest";

import { boxAround, broughtScale, countMarkBox, PLAN_BRING, unionBoxes, vectorGeometryBox } from "./plan-bring";
import { pointsToMetres } from "./vectors/geometry";

const page = { width: 1000, height: 700 };
const area = { width: 800, height: 600 };
const fitted = 0.6;

describe("the scale a target is brought at", () => {
  it("lets a small target fill a comfortable share of the free area, never past the ceiling", () => {
    const box = { x0: 0.5, y0: 0.5, x1: 0.52, y1: 0.52 };
    const scale = broughtScale({ box, page, area, fitted, ceiling: 100 });
    expect(scale).toBeGreaterThan(fitted);
    expect(scale).toBeLessThanOrEqual(PLAN_BRING.maxPixelsPerPoint);
    const shown = (box.x1 - box.x0) * page.width * scale;
    expect(shown).toBeLessThan(area.height);
  });

  it("never zooms out below the fitted sheet for a large target", () => {
    expect(broughtScale({ box: { x0: 0, y0: 0, x1: 1, y1: 1 }, page, area, fitted, ceiling: 100 })).toBe(fitted);
  });

  it("keeps a closer view the member chose only when asked to", () => {
    const box = { x0: 0.4, y0: 0.4, x1: 0.5, y1: 0.5 };
    const rule = broughtScale({ box, page, area, fitted, ceiling: 100 });
    expect(broughtScale({ box, page, area, fitted, ceiling: 100, current: rule * 1.5, keepCloser: true })).toBe(rule * 1.5);
    expect(broughtScale({ box, page, area, fitted, ceiling: 100, current: rule * 1.5 })).toBe(rule);
    expect(broughtScale({ box, page, area, fitted, ceiling: 100, current: 200, keepCloser: true })).toBe(rule);
    // The member zoomed past what a bring chooses (their ceiling is higher): a visit keeps their zoom, up to their ceiling.
    expect(broughtScale({ box, page, area, fitted, ceiling: 100, current: 200, keepCloser: true, keepCeiling: 400 })).toBe(200);
    expect(broughtScale({ box, page, area, fitted, ceiling: 100, current: 500, keepCloser: true, keepCeiling: 400 })).toBe(rule);
    expect(broughtScale({ box, page, area, fitted, ceiling: 100, current: 200, keepCeiling: 400 })).toBe(rule);
  });
});

describe("the boxes brought", () => {
  it("are a mark's own box, else a small box around its point", () => {
    expect(countMarkBox({ x: 0.5, y: 0.5, box: [0.4, 0.4, 0.6, 0.6] }, page)).toEqual({ x0: 0.4, y0: 0.4, x1: 0.6, y1: 0.6 });
    // Moved since its box was read (not saved yet): the box goes with the mark.
    const moved = countMarkBox({ x: 0.7, y: 0.4, box: [0.4, 0.4, 0.6, 0.6], boxAt: { x: 0.5, y: 0.5 } }, page);
    expect(moved.x0).toBeCloseTo(0.6);
    expect(moved.x1).toBeCloseTo(0.8);
    expect(moved.y0).toBeCloseTo(0.3);
    expect(moved.y1).toBeCloseTo(0.5);
    // A box that misses the mark, whatever its source, is centred on the mark at its size.
    const missed = countMarkBox({ x: 0.9, y: 0.9, box: [0.1, 0.1, 0.2, 0.3] }, page);
    expect((missed.x0 + missed.x1) / 2).toBeCloseTo(0.9);
    expect((missed.y0 + missed.y1) / 2).toBeCloseTo(0.9);
    expect(missed.x1 - missed.x0).toBeCloseTo(0.1);
    expect(missed.y1 - missed.y0).toBeCloseTo(0.2);
    const around = countMarkBox({ x: 0.5, y: 0.5, box: null }, page);
    expect(around.x0).toBeLessThan(0.5);
    expect(around.x1).toBeGreaterThan(0.5);
    expect(unionBoxes([boxAround({ x: 0.1, y: 0.1 }, page), boxAround({ x: 0.9, y: 0.8 }, page), null])).toMatchObject({
      x0: expect.any(Number), x1: expect.any(Number) });
  });

  it("place a measured geometry at the page's scale, or its own scale zone's", () => {
    const metres = pointsToMetres(1, 50);
    const reading = { size_pt: [1000, 700] as [number, number], scale: { status: "verified", denominator: 50, reason: null,
      calibration: null } };
    const pipe = { segments_m: [[100 * metres, 200 * metres, 300 * metres, 200 * metres]] as [number, number, number, number][],
      polygon_m: null };
    expect(vectorGeometryBox(pipe, reading)).toEqual({ x0: expect.closeTo(0.1, 6), y0: expect.closeTo(200 / 700, 6),
      x1: expect.closeTo(0.3, 6), y1: expect.closeTo(200 / 700, 6) });
    const zoned = { size_pt: [1000, 700] as [number, number], scale: { status: "zoned", denominator: null, reason: null, calibration: null,
      zones: [{ denominator: 20 }] } };
    expect(vectorGeometryBox(pipe, zoned)).toBeNull();
    const inZone = vectorGeometryBox({ ...pipe, scale_zone: 0 }, zoned)!;
    expect(inZone.x0).toBeCloseTo(100 * metres / pointsToMetres(1, 20) / 1000, 6);
  });
});
