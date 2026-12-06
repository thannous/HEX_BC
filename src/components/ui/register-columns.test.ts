import { describe, expect, it } from "vitest";

import { registerColumnTells, sharedRegisterValue } from "@/components/ui/register-columns";

// Fictional values of a fictional list.

describe("registerColumnTells", () => {
  it("drops a column whose every cell would be empty", () => {
    expect(registerColumnTells([null, null, undefined, ""])).toBe(false);
    expect(registerColumnTells([null, 12, null])).toBe(true);
  });

  it("drops a column that would repeat on every row what the line above says, and keeps a mixed one", () => {
    const above = (origin: string) => origin === "Gabarit, version 2";
    expect(registerColumnTells(["Gabarit, version 2", "Gabarit, version 2"], above)).toBe(false);
    expect(registerColumnTells(["Gabarit, version 2", "Ajouté le 20 nov."], above)).toBe(true);
    // Shared, but not said above: it still tells the reader something.
    expect(registerColumnTells(["Gabarit, version 3", "Gabarit, version 3"], above)).toBe(true);
    expect(registerColumnTells(["Gabarit, version 2", "Gabarit, version 2"])).toBe(true);
  });
});

describe("sharedRegisterValue", () => {
  it("gives the one value every row holds, nothing when they differ or there is no row", () => {
    expect(sharedRegisterValue(["a", "a"])).toBe("a");
    expect(sharedRegisterValue([null, null])).toBeNull();
    expect(sharedRegisterValue(["a", "b"])).toBeUndefined();
    expect(sharedRegisterValue([])).toBeUndefined();
  });
});
