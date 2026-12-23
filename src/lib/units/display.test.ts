import { expect, it } from "vitest";

import { displayUnit } from "./display";

it.each([
  ["m2", "m²"], ["m3", "m³"], ["M2", "M²"], ["cm2", "cm²"], ["h/m2", "h/m²"], ["€/m3", "€/m³"], ["kg/m2.K", "kg/m².K"],
  ["m²", "m²"], ["ml", "ml"], ["u", "u"], ["pce", "pce"], ["m20", "m20"], ["Lot m2a", "Lot m2a"], ["", ""], [null, ""], [undefined, ""],
])("shows %j as %j", (unit, shown) => {
  expect(displayUnit(unit)).toBe(shown);
});
