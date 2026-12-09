import { describe, expect, it } from "vitest";

import type { TakeoffPlanArea } from "../plan-areas";
import { rectangleOutline } from "../shared-bands/geometry";
import { REGISTERED_AXES_HEADINGS, readRegisteredAxes, registeredAxisLengths } from "./registered-axes";

const hash = "a".repeat(64);
const exclusion: TakeoffPlanArea = {
  id: "c85115f5-4024-4920-ad2d-241b14a30001", document_id: "plan-a", source_sha256: hash, page: 1, label: "Local AEP", mode: "exclude",
  outline: rectangleOutline({ x: 0.3, y: 0.2 }, { x: 0.6, y: 0.8 }),
};
const csv = [REGISTERED_AXES_HEADINGS, `axe-1;${hash};1;SS1;EF-SG;54;20;0;0,5;1;0,5`,
  `axe-2;${hash};1;SS1;EF-SG;54;2;0,3;0,5;0,3;0,5`, `axe-3;${hash};2;RDC;EF-SG;54;8;0;0,5;1;0,5`].join("\n");

describe("axes recalés sur le PDF", () => {
  it("applies the contour on the right page, including vertical axes on its edge", () => {
    const rows = registeredAxisLengths(readRegisteredAxes(csv)!, [exclusion]);
    expect(rows.map(({ gross }) => gross)).toEqual([20, 2, 8]);
    expect(rows[0]?.length).toBeCloseTo(14);
    expect(rows.map(({ length }) => length).slice(1)).toEqual([0, 8]);
    expect(rows[0]).toMatchObject({ diameter: 54, count: null, network: "EF-SG", level: "SS1" });
  });

  it("combines overlapping inclusions and exclusions without subtracting a segment twice", () => {
    const included: TakeoffPlanArea = { ...exclusion, mode: "include",
      outline: rectangleOutline({ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }) };
    const overlap: TakeoffPlanArea = { ...exclusion, outline: rectangleOutline({ x: 0.5, y: 0.1 }, { x: 0.7, y: 0.9 }) };
    expect(registeredAxisLengths(readRegisteredAxes(csv)!, [included, exclusion, overlap])[0]?.length).toBeCloseTo(8);
  });

  it("cannot apply a contour to unfamiliar bytes or count duplicate segments", () => {
    expect(() => registeredAxisLengths(readRegisteredAxes(csv)!, [{ ...exclusion, source_sha256: "b".repeat(64) }]))
      .toThrow(/pages délimitées/);
    expect(() => readRegisteredAxes(csv.replace("axe-2", "axe-1"))).toThrow(/en double/);
    expect(() => readRegisteredAxes(csv.replace(";20;0;", ";20;1,01;"))).toThrow(/Segment invalide/);
    const mixed = readRegisteredAxes(csv.replace(`axe-3;${hash}`, `axe-3;${"b".repeat(64)}`))!;
    expect(() => registeredAxisLengths(mixed, [exclusion], [{ hash, pages: [], count: 2 }])).toThrow(/absente du cadrage/);
    expect(readRegisteredAxes("niveau;reseau\nSS1;EF-SG")).toBeNull();
  });
});
