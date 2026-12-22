import { describe, expect, it } from "vitest";

import { symbolDoubtVersion } from "./bench/count-pins/symbol-doubts";
import type { TakeoffCountMark } from "./count-marks";
import type { CountMarkShown } from "./count-marks-view";
import {
  countMarkZoneQuestions, nextOpenReviewZone, offersReviewZones, reviewZoneAt, reviewZoneBox, reviewZoneGrid, reviewZoneName, reviewZones,
} from "./count-marks-zones";

// Ways a review by zones could count wrong or hide something (fictional marks):
// - a mark on a border judged in two zones, or in none; a mark of the sheet's edge outside every zone;
// - a doubtful, competing or doubled proposal kept with the others, so an object is counted twice or for two items;
// - a mark of a newer reading removed though no item holds it; a retained mark erased by « Écarter »;
// - a small sheet cut in tiny squares, a long one in zones smaller than a finger.

const A0 = { width: 3370, height: 2384 };
const A4 = { width: 842, height: 595 };

const proposal = (values: Partial<TakeoffCountMark["proposals"][number]> = {}) =>
  ({ method: "vector", methodVersion: "1", sourceKey: "s", diameterMm: null, ...values }) as TakeoffCountMark["proposals"][number];
const shown = (markId: string, x: number, y: number, values: Partial<CountMarkShown> & { read?: Partial<TakeoffCountMark> } = {}): CountMarkShown => {
  const { read, ...rest } = values;
  return { markId, x, y, state: "proposed", origin: "machine", unsaved: false, ...rest,
    mark: { markId, x, y, others: [], proposals: [proposal()], possibleDuplicates: [], ...read } as unknown as TakeoffCountMark };
};

describe("the grid of a sheet", () => {
  it("follows the size of the paper, never finer than a finger on the map", () => {
    expect(reviewZoneGrid(A0)).toEqual({ columns: 5, rows: 4 });
    expect(reviewZoneGrid({ width: 2384, height: 1684 })).toEqual({ columns: 3, rows: 3 });
    expect(reviewZoneGrid({ width: 1191, height: 842 })).toEqual({ columns: 2, rows: 1 });
    expect(reviewZoneGrid(A4)).toEqual({ columns: 1, rows: 1 });
    expect(reviewZoneGrid({ width: 14_000, height: 2384 })).toEqual({ columns: 6, rows: 4 });
    expect(reviewZoneGrid({ width: 0, height: 0 })).toEqual({ columns: 1, rows: 1 });
  });

  it("gives every point of the sheet exactly one zone, its edges and borders included", () => {
    const grid = reviewZoneGrid(A0);
    const boxes = Array.from({ length: 20 }, (_, index) => reviewZoneBox(index, grid));
    for (let column = 0; column <= 40; column += 1) {
      for (let row = 0; row <= 40; row += 1) {
        const point = { x: column / 40, y: row / 40 };
        const box = boxes[reviewZoneAt(point, grid)]!;
        expect(point.x >= box.x0 - 1e-9 && point.x <= box.x1 + 1e-9 && point.y >= box.y0 - 1e-9 && point.y <= box.y1 + 1e-9).toBe(true);
      }
    }
    expect(reviewZoneAt({ x: 0.2, y: 0 }, grid)).toBe(1);
    expect(reviewZoneName(reviewZoneAt({ x: 1, y: 1 }, grid), grid)).toBe("E4");
  });
});

describe("what a zone keeps together", () => {
  it("leaves to the member each mark that holds a question", () => {
    const step = 3 / A0.width;
    const marks = [
      shown("plain", 0.05, 0.05),
      shown("item", 0.06, 0.05, { state: "to_attribute" }),
      shown("newer", 0.07, 0.05, { state: "pending" }),
      shown("elsewhere", 0.08, 0.05, { read: { others: [{ answerId: "a", itemId: "i", state: "retained", revision: 1 }] } }),
      shown("wanted", 0.09, 0.05, { read: { others: [{ answerId: "a", itemId: "i", state: "proposed", revision: 1 }] } }),
      shown("diameters", 0.1, 0.05, { read: { proposals: [proposal({ diameterMm: 32 }), proposal({ diameterMm: 40 })] } }),
      shown("doubt", 0.11, 0.05, { read: { proposals: [proposal({ method: "symbol_vector", methodVersion: symbolDoubtVersion(["size"]) })] } }),
      shown("near-kept", 0.12, 0.05), shown("kept", 0.12 + step, 0.05, { state: "retained" }),
      shown("twin-1", 0.14, 0.05), shown("twin-2", 0.14 + step, 0.05),
      shown("near-removed", 0.16, 0.05), shown("removed", 0.16 + step, 0.05, { state: "removed" }),
    ];
    const questions = Object.fromEntries(countMarkZoneQuestions(marks, A0));
    expect(questions).toMatchObject({ item: "to_attribute", newer: "pending", elsewhere: "elsewhere", diameters: "disagreement",
      doubt: "doubt", "near-kept": "twin", "twin-1": "twin", "twin-2": "twin" });
    for (const plain of ["plain", "wanted", "near-removed", "kept", "removed"]) expect(questions).not.toHaveProperty(plain);
    const [zone] = reviewZones(marks, A0);
    expect(zone!.clear).toEqual(expect.arrayContaining(["plain", "wanted", "near-removed"]));
    expect(zone!.retained).toBe(1);
    // A newer reading's mark is held by no item yet, a retained one is an answer given: neither goes with « Écarter ».
    expect(zone!.dismissed).not.toContain("newer");
    expect(zone!.dismissed).not.toContain("kept");
    expect(zone!.dismissed).toContain("item");
  });

  it("sees twins across a zone's border", () => {
    const marks = [shown("left", 0.2 - 1 / A0.width, 0.1), shown("right", 0.2 + 1 / A0.width, 0.1)];
    const zones = reviewZones(marks, A0);
    expect(zones[0]!.look).toEqual(["left"]);
    expect(zones[1]!.look).toEqual(["right"]);
  });
});

describe("the way through the zones", () => {
  it("goes to the next zone that waits, then starts again from the top", () => {
    const zones = reviewZones([shown("a", 0.1, 0.1), shown("b", 0.9, 0.9), shown("c", 0.5, 0.1, { state: "retained" })], A0);
    expect(nextOpenReviewZone(zones, -1)).toBe(0);
    expect(nextOpenReviewZone(zones, 0)).toBe(19);
    expect(nextOpenReviewZone(zones, 19)).toBe(0);
    expect(nextOpenReviewZone(reviewZones([shown("a", 0.1, 0.1)], A0), 0)).toBeNull();
  });

  it("is offered from six marks waiting in more than one zone", () => {
    const row = (count: number, across: number) => Array.from({ length: count }, (_, n) => shown(`m${n}`, 0.05 + n * across, 0.1));
    expect(offersReviewZones(row(6, 0.15), A0)).toBe(true);
    expect(offersReviewZones(row(5, 0.15), A0)).toBe(false);
    expect(offersReviewZones(row(6, 0.01), A0)).toBe(false);
    expect(offersReviewZones(row(6, 0.15), A4)).toBe(false);
    expect(offersReviewZones(row(6, 0.15), null)).toBe(false);
  });
});
