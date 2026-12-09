import { describe, expect, it } from "vitest";

import { proposeManualPosteUnit } from "./poste-unit-proposal";

describe("proposeManualPosteUnit", () => {
  it.each([
    ["Portes", "u"],
    ["Lavabo sur colonne", "u"],
    ["Radiateurs acier", "u"],
    ["Bouche d’extraction", "u"],
    ["Mitigeur de lavabo", "u"],
    ["Plinthe bois", "ml"],
    ["Tube cuivre Ø 22", "ml"],
    ["Câbles R2V", "ml"],
    ["CABLE", "ml"],
    ["Tuyaux PVC", "ml"],
    // The run of a network named by its trade word.
    ["Tuyauterie PVC EU Ø125", "ml"],
    ["ZONE B – Tuyauterie PVC EU Ø125", "ml"],
    ["Tuyauteries cuivre", "ml"],
    ["Conduite gaz DN 25", "ml"],
    ["Goulotte", "ml"],
    ["Chemin de câbles", "ml"],
    ["Carrelage grès", "m²"],
    ["Peinture murs", "m²"],
    ["Faux plafond", "m²"],
    ["Faux-plafonds démontables", "m²"],
    ["Cloison placo", "m²"],
    ["Béton de propreté", "m³"],
    ["Remblai", "m³"],
    ["beton", "m³"],
    // Network components are counted.
    ["Colliers isophoniques", "u"],
    ["Supports muraux", "u"],
    ["Raccord laiton", "u"],
    ["Coude 90°", "u"],
    ["Té égal", "u"],
    ["Manchon", "u"],
    ["Bouchon de dégorgement", "u"],
    ["Nourrice", "u"],
    ["Collecteur principal", "u"],
    // Plumbing network runs are measured in length.
    ["Chute EU PVC Ø100", "ml"],
    ["Descentes EP zinc", "ml"],
    ["Colonne montante", "ml"],
    ["Alimentation EF", "ml"],
    ["Évacuation EU", "ml"],
    ["Réseau EC", "ml"],
    // A unit the name states at its end wins over its words.
    ["Coffrage béton (m²)", "m²"],
    ["Peinture des portes / u", "u"],
    ["Calorifuge laine de roche, le ml", "ml"],
    // A flow or a size at the end is no unit: the words decide.
    ["Tube cuivre 14/16", "ml"],
  ])("proposes for « %s » the unit %s", (name, unit) => {
    expect(proposeManualPosteUnit(name)).toBe(unit);
  });

  it.each([
    // Nothing recognised.
    "",
    "   ",
    "Divers",
    // Calorifuge is measured in length or in area: to be given.
    "Calorifuge laine de roche",
    // Two families: the member decides.
    "Peinture des portes",
    "Bouche en faux plafond",
    "Collier de fixation pour tube cuivre",
    "Coude de chute",
    "Robinet d’alimentation",
    // A word inside another is not that word.
    "Supportage",
    "Tubulure",
  ])("proposes nothing for « %s »", (name) => {
    expect(proposeManualPosteUnit(name)).toBeNull();
  });
});
