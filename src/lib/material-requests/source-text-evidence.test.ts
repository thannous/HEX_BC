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
    expect(readMaterialRequestTextEvidence(["Vannes ou Clapets"], answer)).toEqual([{}]);
  });
});
