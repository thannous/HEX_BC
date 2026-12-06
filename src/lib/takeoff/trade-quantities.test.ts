import { expect, it } from "vitest";
import { ceilingOrder, doorTakeoff, earthworks, tileOrder } from "./trade-quantities";
import type { MeasurementShape } from "./measurement-shapes";
const floor = (w: number, h: number): MeasurementShape => ({
  lines: [],
  polygons: [
    [
      [
        [0, 0],
        [w, 0],
        [w, h],
        [0, h],
      ],
    ],
  ],
});
it("reuses cut tiles across courses and rounds ordered cartons", () => {
  expect(tileOrder(floor(1.5, 2), { width: 1, height: 1 }, 2)).toMatchObject({
    tiles: 3,
    cutPieces: 4,
    reused: 1,
    packs: 2,
    netArea: 3,
  });
});
it("counts the main runner, its suspension points and tile grid", () => {
  expect(ceilingOrder(floor(2.4, 2.4), { width: 0.6, height: 0.6 }, 1.2, 1.2, 3.6)).toMatchObject({
    panels: 16,
    runners: 1,
    hangers: 2,
    mainM: 2.4,
    perimeterM: 9.6,
  });
});
it("retains separate cut and fill volumes across successive profiles", () => {
  expect(
    earthworks([
      { station: 0, cut: 2, fill: 1 },
      { station: 10, cut: 4, fill: 0 },
      { station: 20, cut: 0, fill: 6 },
    ]),
  ).toEqual({ cut: 50, fill: 35, balance: 15 });
});
it("counts one opening, two leaves and leaf-specific hinges per double door", () => {
  expect(
    doorTakeoff(["P02"], [{ mark: "P02", leaves: 2, hardware: "Q1" }], {
      Q1: [{ part: "Paumelle", perOpening: 0, perLeaf: 3 }],
    }),
  ).toMatchObject({ openings: 1, leaves: 2, parts: [{ part: "Paumelle", quantity: 6 }], review: [] });
});

it("requires a supported grid for a narrow suspended ceiling", () => {
  expect(() => ceilingOrder(floor(1.1, 10), { width: 0.6, height: 0.6 }, 1.2, 1.2, 3.6)).toThrow("porteur");
});
