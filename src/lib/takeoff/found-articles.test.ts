import { describe, expect, it } from "vitest";

import { FOUND_COMPANIONS, foundArticleQualifiers, proposeFoundArticles, proposeFoundPostes } from "./found-articles";

// Fictional designations and evidence, written as a plan reading reports them.

const labels = (designation: string, evidence = "") => proposeFoundPostes({ designation, evidence }).postes
  .map(({ label, unit }) => `${label} [${unit}]`);

describe("proposeFoundPostes, the companion postes of a find", () => {
  it("splits an insulated run into the run and its insulation, the base designation cleaned", () => {
    const proposal = proposeFoundPostes({ designation: "Collecteur EP en fonte DN 150 calorifugé",
      evidence: "Annotations « EP – Fonte SMU DN 150 » suivies de « + calo »." });
    expect(proposal.postes).toEqual([
      { label: "Collecteur EP en fonte DN 150", unit: "m" },
      { label: "Calorifuge – Collecteur EP en fonte DN 150", unit: "m", companion: "calorifuge" },
    ]);
    // The person is told what the reading said, in its words.
    expect(proposal.companions).toEqual([{ key: "calorifuge", mention: "+ calo", seenIn: "evidence" }]);
  });

  it("reads an insulation the plan's quoted words attach, the designation and its unit left as they are", () => {
    expect(labels("Tube acier noir", "Repère « Tube acier noir +c20 »")).toEqual([
      "Tube acier noir []", "Calorifuge – Tube acier noir [m]",
    ]);
  });

  it("proposes a tracing and an insulation for each base, the words that tied them removed", () => {
    const proposal = proposeFoundPostes({ designation: "Collecteurs d'eaux grasses en fonte avec traçage et calorifuge", evidence: "" });
    expect(proposal.postes.map(({ label }) => label)).toEqual([
      "Collecteurs d'eaux grasses en fonte",
      "Calorifuge – Collecteurs d'eaux grasses en fonte",
      "Traçage électrique – Collecteurs d'eaux grasses en fonte",
    ]);
    expect(proposal.companions.map(({ key, seenIn }) => [key, seenIn])).toEqual([["calorifuge", "designation"], ["tracage", "designation"]]);
  });

  it("reads a sleeve, a fire-rated boxing and supports", () => {
    expect(labels("Réseau EF sous fourreau")).toEqual(["Réseau EF [m]", "Fourreau – Réseau EF [m]"]);
    expect(labels("Chute EU en PVC", "Le renvoi porte « Chute EU sous encoffrement CF ».")).toEqual([
      "Chute EU en PVC []", "Encoffrement coupe-feu – Chute EU en PVC [m]",
    ]);
    expect(labels("Vanne d'arrêt avec supports")).toEqual(["Vanne d'arrêt []", "Supportage – Vanne d'arrêt [ens]"]);
  });

  it("gives each listed diameter its own insulation, base then companion", () => {
    const proposal = proposeFoundPostes({ designation: "Évacuation EV en PVC Me DN 125 et DN 140 calorifugée", evidence: "" });
    expect(proposal.diameters).toEqual(["DN 125", "DN 140"]);
    expect(proposal.postes.map(({ label, companion }) => [label, companion])).toEqual([
      ["Évacuation EV en PVC Me – DN 125", undefined],
      ["Calorifuge – Évacuation EV en PVC Me – DN 125", "calorifuge"],
      ["Évacuation EV en PVC Me – DN 140", undefined],
      ["Calorifuge – Évacuation EV en PVC Me – DN 140", "calorifuge"],
    ]);
    // Each poste keeps its own diameter.
    expect(proposal.postes.map(({ label }) => foundArticleQualifiers(label)?.diameter)).toEqual(["DN 125", "DN 125", "DN 140", "DN 140"]);
  });

  it("proposes nothing more when no companion is named, nor for a find that is itself one", () => {
    expect(proposeFoundPostes({ designation: "Siphon de sol", evidence: "Repère « SS »." })).toEqual({
      postes: [{ label: "Siphon de sol", unit: "" }], diameters: [], companions: [],
    });
    expect(labels("Encoffrements coupe-feu des réseaux", "Trois renvois « Encoffrement CF ».")).toEqual(["Encoffrements coupe-feu des réseaux []"]);
    expect(labels("Calorifuge des réseaux ECS", "« + calo »")).toEqual(["Calorifuge des réseaux ECS []"]);
  });

  it("never reads a companion in a word, a fitting, the evidence's own sentence or the find's subject", () => {
    const alone = (designation: string, evidence = "") => {
      const proposal = proposeFoundPostes({ designation, evidence });
      expect(proposal.companions).toEqual([]);
      return proposal.postes;
    };
    expect(alone("Bâti-support WC suspendu")).toEqual([{ label: "Bâti-support WC suspendu", unit: "" }]);
    expect(alone("Raccordement par collier de prise en charge sur conduite PE DN 110"))
      .toEqual([{ label: "Raccordement par collier de prise en charge sur conduite PE DN 110", unit: "m" }]);
    expect(alone("Robinet de puisage", "Le robinet est posé au-dessus du support de vasque.")).toEqual([{ label: "Robinet de puisage", unit: "" }]);
    expect(alone("Robinet de puisage", "Repère « support de vasque »."))
      .toEqual([{ label: "Robinet de puisage", unit: "" }]);
    expect(alone("Siphon de sol", "Le siphon reçoit la chute calorifugée du niveau haut.")).toEqual([{ label: "Siphon de sol", unit: "" }]);
    expect(alone("Fourniture et pose de calorifuge sur réseaux ECS", "« + calo »"))
      .toEqual([{ label: "Fourniture et pose de calorifuge sur réseaux ECS", unit: "" }]);
  });

  it("reads no companion said absent, nor a tapping collar, and the designation stays whole", () => {
    for (const designation of ["Réseau EF cuivre non calorifugé", "Réseau EF cuivre (non calorifugé)", "Tube acier sans fourreau",
      "Conduite PE DN 110 avec collier de prise en charge"]) {
      const proposal = proposeFoundPostes({ designation, evidence: "" });
      expect(proposal.companions).toEqual([]);
      expect(proposal.postes.map(({ label }) => label)).toEqual([designation]);
    }
    expect(proposeFoundPostes({ designation: "Tube acier", evidence: "Repère « Tube acier non calorifugé »." }).companions).toEqual([]);
  });

  it("never measures an appliance or a fitting in metres, and counts its insulation", () => {
    expect(labels("Vanne d'arrêt DN 50 calorifugée")).toEqual(["Vanne d'arrêt DN 50 []", "Calorifuge – Vanne d'arrêt DN 50 [u]"]);
    expect(labels("Ballon tampon 500 L calorifugé")).toEqual(["Ballon tampon 500 L []", "Calorifuge – Ballon tampon 500 L [u]"]);
    expect(labels("Bouteille de découplage calorifugée")).toEqual(["Bouteille de découplage []", "Calorifuge – Bouteille de découplage [u]"]);
  });

  it("leaves no dangling comma or tie in the base designation", () => {
    expect(labels("Réseau EF cuivre, calorifugé, DN 20 et DN 25")).toEqual([
      "Réseau EF cuivre – DN 20 [m]", "Calorifuge – Réseau EF cuivre – DN 20 [m]",
      "Réseau EF cuivre – DN 25 [m]", "Calorifuge – Réseau EF cuivre – DN 25 [m]",
    ]);
    expect(labels("Tube cuivre DN 20 + calo")).toEqual(["Tube cuivre DN 20 [m]", "Calorifuge – Tube cuivre DN 20 [m]"]);
    expect(labels("Canalisation PEHD y compris supportage")).toEqual(["Canalisation PEHD []", "Supportage – Canalisation PEHD [ens]"]);
  });

  it("keeps the DN split it already made, and a reducer whole", () => {
    expect(proposeFoundArticles("Réduction DN 125/DN 100")).toEqual([{ label: "Réduction DN 125/DN 100", unit: "" }]);
    expect(proposeFoundPostes({ designation: "Évacuation EV en PVC Me DN 125 et DN 140", evidence: "" }).postes).toEqual([
      { label: "Évacuation EV en PVC Me – DN 125", unit: "m" }, { label: "Évacuation EV en PVC Me – DN 140", unit: "m" },
    ]);
  });

  it("builds each kind's designation from the base, with a chip and a unit", () => {
    for (const kind of FOUND_COMPANIONS) {
      expect(kind.chip).not.toBe("");
      expect(kind.unit).not.toBe("");
      expect(kind.designation("Tube cuivre")).toContain("Tube cuivre");
    }
  });
});

describe("foundArticleQualifiers, the network of a find", () => {
  it("keeps the sub-network a label prints, as printed, else the network's code", () => {
    expect(foundArticleQualifiers("EF-Nord - Inox 316L DN 42")).toEqual({ network: "EF-Nord", material: "Inox 316L", diameter: "DN 42" });
    expect(foundArticleQualifiers("ECS-Lot2 - cuivre DN 20")).toMatchObject({ network: "ECS-Lot2" });
    expect(foundArticleQualifiers("EF - Inox 316L DN 42")).toMatchObject({ network: "EF" });
    expect(foundArticleQualifiers("EU/EV - PVC DN 100")).toMatchObject({ network: "EUV" });
    // No « - » between the head and the material: the head stops before the material.
    expect(foundArticleQualifiers("CS-ESC B2 Acier Galva DN 65")).toMatchObject({ network: "CS-ESC B2", diameter: "DN 65" });
    expect(foundArticleQualifiers("EP ext - PVC DN 100")).toMatchObject({ network: "EP" });
  });
});
