import { describe, expect, it } from "vitest";

import { sheetScalesAppliedMessage } from "@/lib/takeoff/sheet-scales-message";

describe("what retaining the sheets' scales says", () => {
  it("counts the sheets retained, and those left without a ratio with why", () => {
    expect(sheetScalesAppliedMessage(3, 0, 0)).toBe("3 feuilles retenues avec leur rapport d’échelle, intégrées à la préparation.");
    expect(sheetScalesAppliedMessage(1, 1, 0)).toBe("1 feuille retenue avec son rapport d’échelle, intégrée à la préparation. "
      + "1 feuille reste sans rapport et en revue (1 non renseignée).");
    expect(sheetScalesAppliedMessage(4, 2, 1)).toBe("4 feuilles retenues avec leur rapport d’échelle, intégrées à la préparation. "
      + "3 feuilles restent sans rapport et en revue (2 non renseignées, 1 à plusieurs échelles locales).");
  });

  it("says that nothing changed when no sheet was retained, keeping the reasons", () => {
    expect(sheetScalesAppliedMessage(0, 1, 2)).toBe("Aucune échelle retenue : la préparation n’a pas changé. "
      + "3 feuilles restent sans rapport et en revue (1 non renseignée, 2 à plusieurs échelles locales).");
  });
});
