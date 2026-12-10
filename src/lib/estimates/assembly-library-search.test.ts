import { describe, expect, it } from "vitest";

import { assemblyLibrarySearchFilter } from "@/lib/estimates/assembly-library-search";

describe("assemblyLibrarySearchFilter", () => {
  it("searches the name, the description and the code", () => {
    expect(assemblyLibrarySearchFilter("K_TuyI4LseDi_15")).toBe(
      'name.ilike."%K_TuyI4LseDi_15%",description.ilike."%K_TuyI4LseDi_15%",reference_code.ilike."%K_TuyI4LseDi_15%"'
    );
  });

  it("keeps a dimension with commas and parentheses as one quoted value", () => {
    expect(assemblyLibrarySearchFilter(" 18,0x1,0 (DN15) ")).toBe(
      'name.ilike."%18,0x1,0 (DN15)%",description.ilike."%18,0x1,0 (DN15)%",reference_code.ilike."%18,0x1,0 (DN15)%"'
    );
  });

  it("escapes quotes and backslashes, drops « % » and gives nothing for an empty text", () => {
    expect(assemblyLibrarySearchFilter('DN50 2" \\ 100%')).toBe(
      'name.ilike."%DN50 2\\" \\\\ 100%",description.ilike."%DN50 2\\" \\\\ 100%",reference_code.ilike."%DN50 2\\" \\\\ 100%"'
    );
    expect(assemblyLibrarySearchFilter(" % ")).toBeNull();
  });
});
