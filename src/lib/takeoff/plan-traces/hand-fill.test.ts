import { describe, expect, it } from "vitest";

import { PLAN_TRACE_LIMITS, type PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { PAGE, strokesOf, type Pt } from "@/lib/takeoff/plan-traces/drawn-selection.test-utils";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { DRAWN_SURFACE_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-surface";
import { toPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import {
  FILL_TAKE_DELAY_MS, fillRoomProblem, fillTap, fillValueWords, HAND_FILL_SENTENCES, SAME_ZONE_TOLERANCE_PT, samePlanZone, surfaceHolding, zoneAlreadyMeasured,
  zoneBeyondView, type FillTap, type FillZone,
} from "@/lib/takeoff/plan-traces/hand-fill";

// The rules of a tap of « Remplir une zone », on a fictional plan in page points of an A3 landscape sheet (PAGE), y down:
// two rooms side by side sharing a wall, and a room open by a door onto a closed one. Ways the rules could mislead:
// - a zone the poste already has shown again and taken twice, or another poste's surface standing in the way;
// - the engine asked where the answer is known (the second tap, a tap inside a saved surface);
// - a refusal reworded, or leaving the previous zone selected;
// - two rooms taken for one, or a room traced by hand not recognised when tapped beside its outline;
// - an open room refused here where the engine returns the zone it leaks into.

const at = (x: number, y: number): PlanTracePoint => ({ x: x / PAGE.width, y: y / PAGE.height });
const rectangle = (x0: number, y0: number, x1: number, y1: number): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]];
const outline = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

// Rooms A (100..400 × 100..300) and B (400..700 × 100..300) share the wall at x = 400. Room C (100..300 × 400..600) opens
// by a door (y 470..530 of its wall at x = 300) onto the closed room D (300..500 × 400..600).
const PLAN: DrawnStrokes = strokesOf({ lines: [
  rectangle(100, 100, 400, 300), [[400, 100], [700, 100], [700, 300], [400, 300]],
  [[300, 400], [100, 400], [100, 600], [300, 600]], [[300, 400], [300, 470]], [[300, 530], [300, 600]],
  [[300, 400], [500, 400], [500, 600], [300, 600]],
] });
const NO_STROKES: DrawnStrokes = strokesOf();

const tapAt = (x: number, y: number, values: Partial<Parameters<typeof fillTap>[0]> = {}) =>
  fillTap({ point: at(x, y), size: PAGE, strokes: PLAN, shown: null, surfaces: [], ...values });
function zoneOf(tap: FillTap): FillZone {
  if (tap.kind !== "found") throw new Error(`No zone: ${JSON.stringify(tap)}`);
  return tap.zone;
}
const corners = (zone: FillZone) => zone.points.map((point) => toPagePoint(point, PAGE)).map(({ x, y }) => [Math.round(x), Math.round(y)]);

describe("a tap of « Remplir une zone »", () => {
  it("finds the room under it: its outline and its area in square points, nothing taken", () => {
    const zone = zoneOf(tapAt(250, 200));
    expect(corners(zone)).toEqual([[100, 100], [400, 100], [400, 300], [100, 300]]);
    expect(zone.areaPt2).toBeCloseTo(300 * 200, 2);
  });

  it("takes the zone shown when it falls in it, without asking the engine again", () => {
    const shown = zoneOf(tapAt(250, 200));
    // On strokes that would find nothing: the answer is the zone shown's own.
    expect(tapAt(120, 290, { shown, strokes: NO_STROKES })).toEqual({ kind: "take" });
    // On its outline counts as in: no tolerance, but no gap either.
    expect(tapAt(100, 200, { shown, strokes: NO_STROKES })).toEqual({ kind: "take" });
  });

  it("keeps the zone shown under the second click of a double click: taken only once it has been shown half a second", () => {
    const shown = zoneOf(tapAt(250, 200));
    expect(tapAt(250, 200, { shown, shownForMs: 0 })).toEqual({ kind: "kept" });
    expect(tapAt(120, 290, { shown, shownForMs: FILL_TAKE_DELAY_MS - 1 })).toEqual({ kind: "kept" });
    expect(tapAt(120, 290, { shown, shownForMs: FILL_TAKE_DELAY_MS })).toEqual({ kind: "take" });
    // Outside the zone shown, a quick tap is a tap as any other: the neighbour room is found.
    expect(tapAt(550, 200, { shown, shownForMs: 0 }).kind).toBe("found");
  });

  it("finds the other room when it falls elsewhere, in place of the one shown", () => {
    const shown = zoneOf(tapAt(250, 200));
    expect(corners(zoneOf(tapAt(550, 200, { shown })))).toEqual([[400, 100], [700, 100], [700, 300], [400, 300]]);
  });

  it("hands back the engine's refusal as it is: outside every room, on a wall, off the page", () => {
    expect(tapAt(900, 700)).toEqual({ kind: "refused", sentence: DRAWN_SURFACE_REFUSALS.noZone });
    expect(tapAt(400, 200)).toEqual({ kind: "refused", sentence: DRAWN_SURFACE_REFUSALS.onStroke });
    expect(fillTap({ point: { x: 1.2, y: 0.5 }, size: PAGE, strokes: PLAN, shown: null, surfaces: [] }))
      .toEqual({ kind: "refused", sentence: DRAWN_SURFACE_REFUSALS.outsidePage });
    // A refusal elsewhere is not a tap in the zone shown.
    expect(tapAt(900, 700, { shown: zoneOf(tapAt(250, 200)) }).kind).toBe("refused");
  });

  it("returns the zone an open room leaks into, as the engine does: the preview is the guard, no refusal is added", () => {
    const zone = zoneOf(tapAt(200, 500));
    // Rooms C and D together: the door's jambs are dead ends inside the zone.
    expect(corners(zone)).toEqual([[100, 400], [500, 400], [500, 600], [100, 600]]);
    expect(zone.areaPt2).toBeCloseTo(400 * 200, 2);
  });
});

describe("a zone already measured for the poste", () => {
  const roomA = { id: "a", points: outline(100, 100, 400, 300) };

  it("is a tap inside one of its surfaces, whatever laid it: that tracé, and the engine is not asked", () => {
    expect(tapAt(250, 200, { surfaces: [roomA], strokes: NO_STROKES })).toEqual({ kind: "measured", trace: roomA, by: "inside" });
    // A surface traced by hand across two rooms holds a tap in either.
    const both = { id: "ab", points: outline(100, 100, 700, 300) };
    expect(tapAt(550, 200, { surfaces: [both] })).toEqual({ kind: "measured", trace: both, by: "inside" });
  });

  it("is the smallest surface when several hold the tap", () => {
    const flat = { id: "flat", points: outline(50, 50, 750, 350) };
    expect(surfaceHolding(at(250, 200), [flat, roomA], PAGE)).toBe(roomA);
    expect(surfaceHolding(at(550, 200), [flat, roomA], PAGE)).toBe(flat);
    expect(surfaceHolding(at(900, 700), [flat, roomA], PAGE)).toBeNull();
  });

  it("leaves the neighbour room to be found: a tap beside a surface is not in it", () => {
    expect(corners(zoneOf(tapAt(550, 200, { surfaces: [roomA] })))).toEqual([[400, 100], [700, 100], [700, 300], [400, 300]]);
  });

  it("is a zone found whose outline is one of its surfaces: a room traced by hand a hair inside its walls, tapped in the band between", () => {
    const inside = { id: "hand", points: outline(101, 101, 399, 299) };
    // The tap is outside the hand-traced outline, inside the room: the zone found is that room.
    expect(surfaceHolding(at(100.5, 200), [inside], PAGE)).toBeNull();
    expect(tapAt(100.5, 200, { surfaces: [inside] })).toEqual({ kind: "measured", trace: inside, by: "outline" });
    // Traced 5 pt inside, it is another outline: the room is shown (two surfaces that overlap are not looked for).
    const further = { id: "hand", points: outline(105, 105, 395, 295) };
    expect(tapAt(102, 200, { surfaces: [further] }).kind).toBe("found");
  });
});

describe("two outlines of one zone", () => {
  const room = outline(100, 100, 400, 300);

  it("are the same from another first vertex and in the other direction", () => {
    expect(samePlanZone(room, [room[2]!, room[1]!, room[0]!, room[3]!], PAGE)).toBe(true);
    expect(zoneAlreadyMeasured(room, [{ id: "b", points: outline(400, 100, 700, 300) }, { id: "a", points: [...room].reverse() }], PAGE)?.id).toBe("a");
  });

  it("are the same when every vertex of each is within 2 pt of the other's outline, not beyond", () => {
    expect(SAME_ZONE_TOLERANCE_PT).toBe(2);
    // Parallel 1.4 pt inside: each corner of the room is 1.98 pt from the inner corner. At 1.5 pt: 2.12 pt.
    expect(samePlanZone(room, outline(101.4, 101.4, 398.6, 298.6), PAGE)).toBe(true);
    expect(samePlanZone(room, outline(101.5, 101.5, 398.5, 298.5), PAGE)).toBe(false);
    // A corner cut 2 pt deep is the same zone; the same corner moved 3 pt along its wall is not.
    expect(samePlanZone(room, [at(100, 102), at(102, 100), at(400, 100), at(400, 300), at(100, 300)], PAGE)).toBe(true);
    expect(samePlanZone(room, [at(103, 100), at(400, 100), at(400, 300), at(100, 300)], PAGE)).toBe(false);
    // One wall further is another zone, though every other wall is shared.
    expect(samePlanZone(room, outline(100, 100, 403, 300), PAGE)).toBe(false);
  });

  it("are never two rooms side by side, nor a room and a part of it", () => {
    expect(samePlanZone(room, outline(400, 100, 700, 300), PAGE)).toBe(false);
    // An L in the room's box: its corners lie on the room's outline, the room's fourth corner far from the L's.
    const el = [at(100, 100), at(400, 100), at(400, 200), at(250, 200), at(250, 300), at(100, 300)];
    expect(samePlanZone(room, el, PAGE)).toBe(false);
    expect(samePlanZone(el, room, PAGE)).toBe(false);
    expect(samePlanZone(room, room.slice(0, 2), PAGE)).toBe(false);
  });
});

describe("what a page can still hold", () => {
  it("refuses a zone when no tracé is left, or fewer points than its outline has, each with its reason", () => {
    expect(fillRoomProblem(4, null)).toBeNull();
    expect(fillRoomProblem(4, { traces: 1, points: 4 })).toBeNull();
    expect(fillRoomProblem(4, { traces: 0, points: PLAN_TRACE_LIMITS.pagePoints })).toBe(HAND_FILL_SENTENCES.noTraceRoom);
    expect(fillRoomProblem(5, { traces: 12, points: 4 })).toBe(HAND_FILL_SENTENCES.noPointRoom);
  });
});

describe("a zone and the part of the plan shown", () => {
  const zone = outline(100, 400, 500, 600);

  it("reaches beyond the view when one of its corners is outside it; unknown without a region", () => {
    const whole = { x0: 0, y0: 0, x1: 1, y1: 1 };
    expect(zoneBeyondView(zone, whole)).toBe(false);
    expect(zoneBeyondView(zone, { ...whole, x1: 450 / PAGE.width })).toBe(true);
    expect(zoneBeyondView(zone, { ...whole, y0: 420 / PAGE.height })).toBe(true);
    // Flush with the edge of the view is in it.
    expect(zoneBeyondView(zone, { x0: 100 / PAGE.width, y0: 400 / PAGE.height, x1: 500 / PAGE.width, y1: 600 / PAGE.height })).toBe(false);
    expect(zoneBeyondView(zone, null)).toBe(false);
  });
});

describe("a zone's surface in words", () => {
  it("reads its square metres, « Sans échelle » when refused, and that it will be read once taken on a page not read yet", () => {
    const scale = { usable: true, denominator: 50 } as Extract<Parameters<typeof fillValueWords>[0], { squareMetres: number }>["scale"];
    expect(fillValueWords({ measure: "surface", squareMetres: 12, scale })).toBe("12,00 m²");
    expect(fillValueWords({ measure: "surface", refused: "Cette page n’a pas d’échelle." })).toBe("Sans échelle");
    expect(fillValueWords(null)).toBe("surface lue une fois la zone prise");
  });
});
