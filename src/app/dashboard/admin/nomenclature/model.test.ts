import { describe, expect, it } from "vitest";

import { defaults, namingInput, preview, suggestCode } from "./model";

const settings = {
  tenantId: "a9370000-0000-4000-8000-000000000101", revision: 0, issuer: "XYZ",
  options: defaults, codes: {}, amendments: {},
};

describe("Nomenclature", () => {
  it("uses separate yearly series and a distinct DEV for each amendment", () => {
    const counters = { DEV: 3, COM: 27 };
    expect(preview("order", settings, "2612", counters).filename).toBe("XYZ-COM-2612-28_ORION_TUBEX.pdf");
    expect(preview("quote", settings, "2612", counters).filename).toBe("XYZ-DEV-2612-4_ORION_BATI_PLOMBERIE_V2.pdf");
    expect(preview("amendment", settings, "2701", {}).filename).toBe("XYZ-DEV-2701-1_ORION_BATI_AVT_1_PLOMBERIE_V2.pdf");
    expect(counters).toEqual({ DEV: 3, COM: 27 });
  });
  it("normalizes names and keeps the company and entity formats separate", () => {
    expect(suggestCode("SAS Équipements du Centre 42")).toBe("EC42");
    expect(suggestCode("École 7")).toBe("ECOLE-7");
    expect(namingInput.safeParse(settings).success).toBe(true);
    expect(namingInput.safeParse({ ...settings, issuer: "TOOLONG" }).success).toBe(false);
    for (const code of ["FG", "A--B", "CLIENT12345", "ABC/DEF"]) {
      expect(namingInput.safeParse({ ...settings, codes: { ["supplier:" + settings.tenantId]: code } }).success).toBe(false);
    }
  });
});
