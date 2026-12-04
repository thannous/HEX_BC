import { describe, expect, it } from "vitest";

import { prescriptionPassage } from "@/lib/takeoff/plan-reading-passages";

/** Fictional passages of plumbing and HVAC CCTP, as a PDF line, a text line or a table row gives them. */
describe("the passages of a CCTP a reading of plans receives (M653-02)", () => {
  it.each([
    // A material, a nominal diameter, a pressure class.
    "Canalisations d'évacuation en PVC DN 40, pose en apparent sur colliers.",
    "Robinets d’arrêt PN 16 sur chaque colonne, DN 100/125 en pied.",
    // A diameter alone, with its thickness, written out.
    "Tube cuivre écroui Ø 16 x 1,5 brasé.",
    "Collecteur de diamètre nominal de 40 mm.",
    // A pipe size, a fraction.
    "Tube acier galvanisé 20/27 et robinet 1/4 de tour 3/4\".",
    // A dimension, a slope, a pressure, a temperature, an angle, a power, a flow.
    "Calorifuge en coquilles de laine de roche, épaisseur 30 mm.",
    "Lavabo en porcelaine 60 x 45 cm, fixé sur consoles.",
    "Pente comprise entre 1 et 3 cm par mètre, jamais inférieure à 2 %.",
    "Réseau éprouvé à 10 bars, eau distribuée à 55 °C, coudes à 45°.",
    "Chaudière à condensation de 24 kW, extraction de 45 m³/h par bouche.",
    "Gaine souple de 80 à 125 mm.",
    // A standard and its number, an article, a page, a lot, a date.
    "Tubes conformes à la NF EN 1329-1 et au DTU 60.1 P1-1 de décembre 2012.",
    "Mise en œuvre selon la norme EN 806-2, la NF P 40-201 et l’arrêté du 30 novembre 2005.",
    "Voir l'article 3.2.1, page 12, et le lot n° 9 pour les percements.",
    // The three installation phrasings in metres.
    "Robinet de puisage posé à 1,20 m du sol fini.",
    "Colliers isophoniques tous les 2 m.",
    "Supports espacés de 0,80 m au maximum.",
  ])("transmits a prescription as written: %s", (passage) => {
    expect(prescriptionPassage(passage)).toBe(passage);
  });

  it.each([
    // A number before a quantity unit, in every writing of the unit.
    ["prévoir 120 m", "a length"],
    ["Tube PVC : 35 ml", "linear metres"],
    ["Faïence murale 12 m2 par salle d'eau", "an area written m2"],
    ["Faïence murale 12 m² par salle d'eau", "an area written m²"],
    ["Terrassement de 4,5 m³", "a volume"],
    ["Fourniture de 12 u de robinets d'arrêt", "units"],
    ["Colle PVC 2,5 kg", "a weight"],
    ["1 ens de raccordement", "a set"],
    ["Ballon d'eau chaude de 300 litres", "a capacity, read as a quantity"],
    // A number without a unit, a count, a quantity spoken of.
    ["Chaque logement comprend 1 WC, 1 lavabo et 1 baignoire", "counts"],
    ["Robinets d'arrêt : 12", "a bare number"],
    ["Quantité : une par logement", "a quantity without a figure"],
    ["Nombre d’appareils sanitaires selon plans", "a number spoken of"],
    ["Le total des colonnes figure au bordereau", "a total"],
    ["Fourniture de douze radiateurs", "a number in words"],
    // A price, an amount, a lump sum.
    ["Robinetterie au prix du bordereau", "a price without a figure"],
    ["Montant de l'ouvrage : 1 200,50 €", "an amount with a thousands separator"],
    ["Travaux réglés 4500 HT", "an amount before tax"],
    ["Raccordement au réseau : forfait", "a lump sum"],
    ["Les percements sont rémunérés forfaitairement", "a lump sum as an adverb"],
    // A prescription and a quantity in the same passage: the whole passage.
    ["Canalisations en PVC DN 40, prévoir 120 m en vide sanitaire.", "a prescription with a length"],
    // A row of a table: a quantity cell, a price cell.
    ["Tube PVC DN 40,ml,120,", "a table row with a quantity"],
    ["Tube PVC DN 40 ml 12,50", "a table row with a unit price"],
    // A number read as a characteristic only when nothing makes it a quantity.
    ["Tube cuivre Ø 22 x 35 m", "a length after a diameter"],
    ["Tube PVC DN 40 120", "a number after a diameter"],
    ["Calorifuge 12 200 mm", "a number before a dimension"],
    ["3.5 m de tube PVC", "a decimal that opens the line"],
    ["Gaine sur 2 m de hauteur", "a dimension in metres outside the installation phrasings"],
    ["Tous les 12 m2 de plancher chauffant", "an area after an installation phrasing"],
    ["Classement au feu M1", "a class code, withheld by caution"],
  ])("withholds %s (%s)", (passage) => {
    expect(prescriptionPassage(passage)).toBeNull();
  });

  it("transmits a title without the numbering that opens it", () => {
    expect(prescriptionPassage("3.2.1 Canalisations d'évacuation en PVC")).toBe("Canalisations d'évacuation en PVC");
    // The number that ended the line before, in a PDF: it is never transmitted.
    expect(prescriptionPassage("12. Les tubes sont posés sur colliers.")).toBe("Les tubes sont posés sur colliers.");
  });

  it("keeps a characteristic that opens the line, which is not a numbering", () => {
    expect(prescriptionPassage("2.5 mm d'épaisseur pour la tôle")).toBe("2.5 mm d'épaisseur pour la tôle");
  });
});
