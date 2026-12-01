import { describe, expect, it } from "vitest";

import { materialRequestTextAnswerSchema, readMaterialRequestTextEvidence } from "./source-text-evidence";

const blank = { product_type: null, dimension: null, material: null, material_precision: null, reference: null };

describe("material request text evidence", () => {
  it("only keeps whole spans from the matching row and leaves quantities to the parser", () => {
    const texts = ["Robinet DN 25 en laiton réf. R-205", "Tube de 6 m"];
    const answer = { lines: [
      { ...blank, index: 0, product_type: "robinet", dimension: "DN 25", material: "Cuivre", reference: "R-20" },
      { ...blank, index: 1, product_type: "robinet", dimension: "6 m", material: "laiton" },
    ] };
    expect(readMaterialRequestTextEvidence(texts, answer)).toEqual([
      { product_type: "robinet", dimension: "DN 25" },
      {},
    ]);
    expect(materialRequestTextAnswerSchema.safeParse({ lines: [{ ...blank, index: 1, quantity: 6 }] }).success).toBe(false);
  });

  it("leaves all fields empty when the model offers two readings for one source", () => {
    const answer = { lines: [
      { ...blank, index: 0, product_type: "Vannes" },
      { ...blank, index: 0, product_type: "Clapets" },
    ] };
    expect(readMaterialRequestTextEvidence(["Vannes"], answer)).toEqual([{}]);
  });

  it.each([
    "2 coudes DN20 inox ou 3 vannes DN25 cuivre",
    "2 coudes DN20 inox / 3 vannes DN25 cuivre",
    "2 coudes DN20 inox et/ou 3 vannes DN25 cuivre",
    "3 coudes DN20 inox 304L/316L",
    "3 coudes DN20/DN25 inox",
    "3 coudes DN20 cuivre/PVC",
    "2 coudes DN20 inox/3 coudes DN25 cuivre",
  ])("keeps all fields empty for the unresolved choice %s", (source) => {
    const material = source.includes("inox") ? "inox" : "PVC";
    const answer = { lines: [{ ...blank, index: 0, product_type: "coudes", dimension: "DN20", material }] };
    expect(readMaterialRequestTextEvidence([source], answer)).toEqual([{}]);
  });

  it("accepts the written diameter pair of a reduction and a reference with a slash", () => {
    const line = { product_type: "té réduit", dimension: "DN20/15", reference: "R/123" };
    const answer = { lines: [{ ...blank, index: 0, ...line }] };
    expect(readMaterialRequestTextEvidence(["Réf. R/123 té réduit DN20/15 inox"], answer)).toEqual([line]);
  });
});
