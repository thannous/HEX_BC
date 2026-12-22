import { describe, expect, it } from "vitest";

import { ilikeLiteral, orIlike } from "./ilike";

/** What PostgreSQL reads of the pattern PostgREST hands it: « * » becomes « % », then « \ » takes the next sign as it is. */
function matches(pattern: string, text: string) {
  const regex = pattern.replaceAll("*", "%").replace(/\\([\s\S])|%|_|([^\\%_])/g, (sign, escaped?: string, plain?: string) =>
    escaped ?? plain ? (escaped ?? plain)!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : sign === "%" ? "[\\s\\S]*" : "[\\s\\S]");
  return new RegExp(`^${regex}$`, "iu").test(text);
}

describe("a text searched as it is written", () => {
  it.each(["Robinet d'arrêt", "Vanne (laiton), DN 20", "Glycol 50%", "K_Tuy", "A\\B", "Tube 2\"", "A*B"])("finds « %s » (#1657)", (text) => {
    expect(matches(`%${ilikeLiteral(text)}%`, `Lot 1 · ${text.toUpperCase()} · neuf`)).toBe(true);
  });

  it("reads none of its signs as a wildcard", () => {
    expect(matches(`%${ilikeLiteral("50%")}%`, "500 mm")).toBe(false);
    expect(matches(ilikeLiteral("K_Tuy"), "KaTuy")).toBe(false);
    expect(matches(ilikeLiteral("A*B"), "A entre B")).toBe(false);
  });

  it("stays one value per column of the filter", () => {
    expect(orIlike(["designation", "reference"], `%${ilikeLiteral("d'arrêt (2\"), 5%")}%`))
      .toBe(String.raw`designation.ilike."%d'arrêt (2\"), 5\\%%",reference.ilike."%d'arrêt (2\"), 5\\%%"`);
  });
});
