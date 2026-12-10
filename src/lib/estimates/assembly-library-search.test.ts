import { describe, expect, it } from "vitest";

import { assemblyLibrarySearchFilter } from "@/lib/estimates/assembly-library-search";

const filter = (value: string) => ["name", "description", "reference_code"].map((column) => `${column}.imatch.${value}`).join(",");

describe("assemblyLibrarySearchFilter", () => {
  it("searches the name, the description and the code, an underscore being a plain character", () => {
    expect(assemblyLibrarySearchFilter("K_TuyI4LseDi_15")).toBe(filter('"K_TuyI4LseDi_15"'));
  });

  it("keeps a dimension with commas and parentheses as one quoted value, the parentheses taken literally", () => {
    expect(assemblyLibrarySearchFilter(" 18,0x1,0 (DN15) ")).toBe(filter('"18,0x1,0 \\\\(DN15\\\\)"'));
  });

  it("takes « % », « * », « . », quotes and backslashes literally", () => {
    // Regex escape first (« * » → « \* », « \ » → « \\ »), then PostgREST quoting (each « \ » and « " » escaped).
    expect(assemblyLibrarySearchFilter('50% A*B 1.5 2" A\\B')).toBe(filter('"50% A\\\\*B 1\\\\.5 2\\" A\\\\\\\\B"'));
  });

  it("gives nothing for an empty text", () => {
    expect(assemblyLibrarySearchFilter("   ")).toBeNull();
  });
});
