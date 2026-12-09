import { describe, expect, it } from "vitest";

import { takeoffItemLocation } from "./scope-location";

// A vector line's designation prints the sub-network its plan labels print (« EF · EF-N2 cuivre DN 22 »): that text
// names a network, never the line's level or building. Fictional names.

const vectorLine = (designation: string, subNetwork?: string) => ({
  designation, source_file_name: "Plan fictif R+2.pdf",
  metadata: { rule_inputs: { version: 2, source: "vector", kind: "network", network: "EF", ...(subNetwork && { sub_network: subNetwork }),
    material: "cuivre", dn: "DN 22", non_observable: null, model_quantity: 4 } },
});

describe("takeoffItemLocation, a vector line printing a sub-network", () => {
  it("reads the level of its file, never one its sub-network prints", () => {
    expect(takeoffItemLocation(vectorLine("EF · EF-N2 cuivre DN 22", "EF-N2"))).toMatchObject({ level: "R+2", ambiguous: false });
    expect(takeoffItemLocation(vectorLine("EF · EF Bat B cuivre DN 22", "EF Bat B"))).toMatchObject({ building: null, level: "R+2" });
  });

  it("still reads a level the designation prints outside its sub-network", () => {
    expect(takeoffItemLocation(vectorLine("EF cuivre DN 22 N1"))).toMatchObject({ level: "N1" });
  });
});
