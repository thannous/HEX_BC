import { describe, expect, it } from "vitest";

import { prescriptionPassage, scopeInstructionPassage, scopePassage, scopeWarningTerms } from "@/lib/takeoff/plan-reading-passages";

describe("plan references in a member's instruction", () => {
  it.each(["RDC selon A01.", "Selon le plan B12, ragréage P3.", "Prévoir la dépose (plan C02)."])(
    "admits a sheet number in context only in a scope: %s", text => {
      expect(scopeInstructionPassage(text)).toBe(text);
      expect(scopePassage(text)).toBeNull();
      expect(prescriptionPassage(text)).toBeNull();
    });
  it.each([
    "A01", "Plan 01", "Plan A01bis", "Selon A01 m²", "Selon A01, u", "Plan A01 : m", "Plan A01. m",
    "Plan A01\nm²", "Plan A01, 80 m²", "Selon A01, prix", "Selon A01, 20 €", "Selon A01, deux postes",
    "Selon A01. Total HT", "Plan A01.8", "Plan A01 et 2 portes", "Plan A01 / kg", "« Plan A01 » kg", "Plan A01 ? m²", "Selon A01, quantité prévue",
  ])("withholds %s", text => expect(scopeInstructionPassage(text)).toBeNull());

  it("does not flag contextual identifiers when another term prevents transmission", () => {
    expect(scopeWarningTerms("Lot 06 selon A01. Ragréage P3, prix pour 80 m²")).toEqual(["prix", "80", "m²"]);
    expect(scopeWarningTerms("Selon X012, ragréage P3.")).toEqual(["X012,"]);
  });
});

describe("a floor levelling class in the member's scope only", () => {
  it("accepts the product class in context, without modifying a CCTP passage", () => {
    const text = "Lot 06, salle polyvalente au RDC uniquement. Dépose et évacuation, ragréage P3, sol PVC acoustique collé, plinthes hors porte et seuil aluminium.";
    expect(scopePassage(text)).toBe(text);
    expect(scopePassage("Ragréage P3")).toBe("Ragréage P3");
    expect(prescriptionPassage(text)).toBeNull();
    expect(prescriptionPassage("Ragréage P3")).toBeNull();
  });
  it.each([
    "P3", "Au P3", "Sol PVC P3", "Ragréage au P3", "Ragréage P 3", "Ragréage P30", "Ragréage P3a",
    "Ragréage P3, 80 m²", "Ragréage P3 m", "Ragréage P3, u", "Ragréage P3 m²", "Ragréage P3, prix à définir",
    "Ragréage P3, 8,50 €", "Ragréage P3, deux sacs", "Ragréage P3. Total HT", "3 sacs de ragréage P3",
  ])("withholds %s", text => expect(scopePassage(text)).toBeNull());
});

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
    // A number alone or a range before a unit of characteristic, a percentage that counts nothing.
    "Puissance installée 48 kW.",
    "Ventilation de 100 % des logements, débit de 15 à 30 m3/h par bouche.",
    // « Chute » is the waste pipe of a building before it is an offcut.
    "Chutes EU en PVC DN 100, raccordées en pied de colonne.",
    // « Perte » is a loss of pressure or of heat before it is an allowance.
    "Pertes de charge limitées à 15 mm par mètre.",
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
    // A product before a unit of characteristic counts ouvrages: its first factor is a quantity.
    ["Bouches d'extraction 6 x 30 m3/h", "a count of air outlets"],
    ["Diffuseurs 8 x 120 m3/h", "a count of diffusers"],
    ["Aérothermes 4 x 15 kW", "a count of heaters"],
    ["Radiateurs électriques 6 x 1000 W", "a count of radiators"],
    ["Radiateurs électriques 6×1000W", "a count written with a multiplication sign"],
    ["Radiateurs électriques 6x1000W", "a count written without a space"],
    ["Chaufferie en cascade 3 x 90 kW", "a count of boilers"],
    ["Groupe froid 2 x 300 kW", "a count of chillers"],
    ["Unité extérieure 2 x 12,5 kW", "a count before a decimal power"],
    ["Pompes doubles (2 x 100 %)", "a count before a percentage"],
    ["Grilles 2 x 400 x 200 mm", "a count before a dimension"],
    // The separator of a table's cells between a number and its unit of quantity.
    ["Tube cuivre Ø 22 x 35;m", "a length whose unit is the next cell"],
    ["Tube cuivre Ø 22 x 35 | m", "a length whose unit follows a bar"],
    // An abbreviation with dots or a dash is no unit: its letters are not watts or volts.
    ["Prévoir 4 W.C. suspendus", "a count of W.C."],
    ["Fourniture de 12 W-C suspendus", "a count of W-C"],
    ["3 W.-C.", "a count of W.-C."],
    ["Ensemble 4 V.M.C.", "a count of V.M.C."],
    // An approximate or a regional number, written in words.
    ...["vingtaine", "quinzaine", "trentaine", "quarantaine", "cinquantaine", "soixantaine", "huitaine"]
      .map((word) => [`Une ${word} de radiateurs en acier`, "an approximate number"]),
    ...["milliers", "millions"].map((word) => [`Des ${word} de colliers`, "an order of magnitude"]),
    ...["septante", "octante", "huitante", "nonante"].map((word) => [`Fourniture de ${word} colliers`, "a regional number"]),
    ["Une paire de vannes d'isolement par colonne", "a pair"],
    // An allowance on a quantity is a convention of quantity, with or without a figure.
    ["Prévoir 10 % de surlongueur", "an overlength"],
    ["Longueurs majorées de 5 % pour les coupes", "an increase"],
    ["Majoration de 5 % sur les tubes", "an increase as a noun"],
    ["Compter une marge de 10 %", "a margin"],
    ["Foisonnement des terres : 25 %", "a bulking"],
    ["Compter 5 % de chutes sur les tubes", "offcuts beside a percentage"],
    ["Prévoir 5 % de pertes", "losses beside a percentage"],
  ])("withholds %s (%s)", (passage) => {
    expect(prescriptionPassage(passage)).toBeNull();
  });

  it.each([
    ["Tube cuivre Ø 22 x 35", "m en vide sanitaire."],
    ["Tube PVC en DN 40", "ml selon tracé."],
    ["Robinets d'arrêt PN 16", "— u par colonne."],
  ])("withholds a passage cut before its unit of quantity: %s / %s", (passage, next) => {
    expect(prescriptionPassage(passage, next)).toBeNull();
    // Before a passage its reader did not read whole, the unit may be in what is missing.
    expect(prescriptionPassage(passage, null)).toBeNull();
    // The same passage before a line that opens with no unit is a prescription.
    expect(prescriptionPassage(passage, "Mise en œuvre sur colliers.")).toBe(passage);
    expect(prescriptionPassage(passage)).toBe(passage);
  });

  it("transmits a passage that ends on no number, whatever opens the next one", () => {
    const passage = "Canalisations en PVC, pose en apparent.";
    expect(prescriptionPassage(passage, "m en vide sanitaire.")).toBe(passage);
    expect(prescriptionPassage(passage, null)).toBe(passage);
  });

  // A line break between the word of an allowance and its percentage: the percentage alone reads as a characteristic.
  it.each([
    ["Prévoir une surlongueur de", "10 % pour les coupes."],
    ["Longueurs majorées de", "5 % pour les coupes."],
    ["Foisonnement :", "25 % du volume en place."],
    ["Compter une marge d'environ", "10 % sur les longueurs."],
    ["Compter des chutes de", "5 % sur les tubes."],
    ["Pertes de l'ordre de", "5 ‰."],
  ])("withholds the percentage a line break cut from its allowance: %s / %s", (allowance, percentage) => {
    expect(prescriptionPassage(percentage, undefined, allowance)).toBeNull();
    // The same percentage after a line that ends on no allowance is a characteristic.
    expect(prescriptionPassage(percentage, undefined, "Canalisations en PVC, pose en apparent.")).toBe(percentage);
    expect(prescriptionPassage(percentage)).toBe(percentage);
  });

  it("withholds a line that ends on an allowance and carries a number, before its percentage or a line not read whole", () => {
    const line = "Tubes PVC DN 40, compter des chutes de";
    expect(prescriptionPassage(line, "5 % sur les tubes.")).toBeNull();
    expect(prescriptionPassage(line, null)).toBeNull();
    expect(prescriptionPassage(line, "Mise en œuvre sur colliers.")).toBe(line);
    // Without a number, the line says nothing of a quantity alone.
    expect(prescriptionPassage("Compter des chutes de", "5 % sur les tubes.")).toBe("Compter des chutes de");
  });

  // « Chute » is a waste pipe there, and the line ends on its diameter: the slope that follows is a prescription.
  it("transmits a waste pipe and the slope printed on the next line", () => {
    const pipe = "Chutes EU en PVC DN 100";
    const slope = "Pente 1 % minimum";
    expect(prescriptionPassage(pipe, slope)).toBe(pipe);
    expect(prescriptionPassage(slope, undefined, pipe)).toBe(slope);
    // An allowance that prints its own percentage is whole: the percentage of the next line is not its own.
    expect(prescriptionPassage(slope, undefined, "Compter 5 % de chutes")).toBe(slope);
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
