import { describe, expect, it } from "vitest";

import { unitFromDesignationEnd } from "@/lib/units/stated-unit";

describe("unitFromDesignationEnd", () => {
  it.each([
    // In parentheses.
    ["Tube cuivre 14/16 (ml)", "ml"],
    ["Carrelage grès (m²)", "m2"],
    ["Carrelage grès (M2)", "m2"],
    ["Béton de propreté (m³)", "m3"],
    ["Plinthe bois ( mètre linéaire )  ", "ml"],
    ["Coude PVC (U)", "u"],
    ["Forfait de mise en service (ft)", "fft"],
    ["Main-d’œuvre de pose (h)", "h"],
    // After a slash, when what stands before it is not a measure.
    ["Coude PVC 100 /u", "u"],
    ["Coude PVC 100 / u", "u"],
    ["Plinthe/ml", "ml"],
    ["Plinthe bois/ml", "ml"],
    ["Té réduit 28/u", "u"],
    ["Raccord laiton / pièce", "u"],
    ["Tube acier €/ml", "ml"],
    // After « le » or « par ».
    ["Tube PER 16 le ml", "ml"],
    ["Calorifuge, par ml", "ml"],
    ["Carrelage grès le m²", "m2"],
    ["Coude laiton par u", "u"],
    ["Tube PER 16 le m", "ml"],
    ["Tube cuivre 1/2 le ml", "ml"],
    ["Raccord le plus court, par pièce", "u"],
  ])("reads the unit closing « %s »", (designation, unit) => {
    expect(unitFromDesignationEnd(designation)).toBe(unit);
  });

  it.each([
    // Sizes and numbers are never units.
    "Tube cuivre 14/16",
    "Tube PVC DN 100",
    "Tube PVC (DN 100)",
    "Câble souple (2,5 mm)",
    "Fourreau (2,5 mm²)",
    "Vanne à sphère (100)",
    "Raccord 1/2 (\")",
    "Bride DN50/PN16",
    // A measure before the slash makes it a ratio, a flow or a size.
    "Circulateur double — Débit : 25 m3/h",
    "Circulateur 25 m³ / h",
    "Circulateur 25m3/h",
    "Chauffe-eau 3 kW/h",
    "Fer plat 5 kg/m",
    "Raccord m/f",
    // A number then a symbol of measure, even unknown to the referential, parentheses aside.
    "Ventilateur 25 dm³/h",
    "Pompe 12 gal/h",
    "Pompe 12gal/h",
    "Pompe 25 m³/(h)",
    "Pompe (25 m³)/h",
    // A lone capital letter is a thread or a shape; a lone « m » in parentheses or after a slash may be « mâle ».
    "Coude fileté mâle (M)",
    "Coude fileté mâle (m)",
    "Té égal (T)",
    "Mamelon/m",
    // A word glued to the slash makes one token: a unit written out in full there is a word of the designation.
    "Carnet de soudure : ID sur plan 2D, identification soudeur, date/heure",
    "Relevé jour/heure",
    "Raccord laiton/pièce",
    // « le » or « par » followed by anything but a unit.
    "Tube PER 16 le long",
    "Vendu par lot",
    "Coude par 10",
    "Coude fileté le M",
    "Raccord par soudure",
    // A unit inside the designation, or what is not a unit of the referential.
    "Tube (ml) cuivre 14/16",
    "Robinet d’arrêt (laiton)",
    "Coude PVC (mm)",
    "Article à chiffrer (PM)",
    "Prestation (hors lot)",
    "Tube cuivre ()",
    "",
  ])("reads no unit in « %s »", (designation) => {
    expect(unitFromDesignationEnd(designation)).toBeNull();
  });

  it("reads nothing without a designation", () => {
    expect(unitFromDesignationEnd(null)).toBeNull();
    expect(unitFromDesignationEnd(undefined)).toBeNull();
  });
});
