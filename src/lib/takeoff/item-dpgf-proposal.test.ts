import { describe, expect, it } from "vitest";

import { itemDpgfProposal } from "./item-dpgf-proposal";
import type { ItemLineVerticalPart } from "./item-table";

const part = (active: boolean): ItemLineVerticalPart => ({ id: "00000000-0000-4000-8000-000000000900", revision: 1, active,
  measure: "length", quantity: 2, unit: "ml", scope: { kind: "all" }, lines: [{ nature: "EU", materialKey: "", diameterKey: "",
    material: null, diameter: null }], verticals: 1, leftOut: 0, registerRevision: 1, stackRevision: 0, listRevision: 1,
  setBy: "00000000-0000-4000-8000-000000000001", setAt: "2026-12-09T08:00:00.000Z", status: active ? "counted" : "withdrawn" });

// A poste of a DPGF with no quantity of its own: its reference can be offered as an entry.
const line = { reference: { quantity: 12, dpgfReference: "1.1" }, origin: "dpgf" as const, expectedUnit: "ml", observed: null,
  readings: [], entry: null, decision: "none" as const };

describe("the automatic proposal of a DPGF quantity", () => {
  it("offers the reference of a poste with no quantity", () => {
    expect(itemDpgfProposal(line)).toEqual({ quantity: 12, unit: "ml", reference: "1.1" });
  });

  it("is not offered on a poste that holds an active vertical part: it already has a quantity (lot 2c)", () => {
    expect(itemDpgfProposal({ ...line, verticalPart: part(true) })).toBeNull();
    // A withdrawn part adds nothing: the poste is again without a quantity.
    expect(itemDpgfProposal({ ...line, verticalPart: part(false) })).toEqual({ quantity: 12, unit: "ml", reference: "1.1" });
  });
});
