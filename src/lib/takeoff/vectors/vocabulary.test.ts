import { describe, expect, it } from "vitest";

import { classOfLayerName, layerHoldsNoPipe, mentionsNetwork, networkOfHead, networkOfLegendText, parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

// A pipe's label naming its network in full (vocabulary.ts networkOfLabelName). What could go wrong, written before the tests:
// - only the start of the label is read: a second network, a sleeve, a core drilling or a pipe to remove becomes a pipe of
//   the first network, in the size of the other thing;
// - the rest of an ordinary label (material, slope, insulation, room, level) hides its network.
// Every label is made of generic French trade words.

const networks = (labels: readonly string[]) => Object.fromEntries(labels.map((label) => [label, parsePipeLabel(label).network]));
const all = (labels: readonly string[], network: string | null) => Object.fromEntries(labels.map((label) => [label, network]));

describe("the network a pipe's label names in full", () => {
  it("is read with the material, slope, insulation, level or room written beside it", () => {
    const cold = [
      "Eau froide cuivre DN 22", "EAU FROIDE - CUIVRE - DN 22", "Eau froide calorifugée DN 32", "Eau froide cuivre DN 22 + c19", "Eau froide + calo DN 22",
      "Eau froide cuivre DN 28 + isolation 19 mm", "Eau froide (EF) cuivre DN 22", "Eau froide / cuivre / DN 22", "Eau froide PER 13/16 Ø 16",
      "Eau froide RDC / R+1 DN 32", "Eau froide étage et combles DN 20", "Eau froide bât. A/B DN 40", "Eau froide vers sanitaires Ø 20", "Eau froide à créer DN 20",
    ];
    expect(networks(cold)).toEqual(all(cold, "EF"));
    const waste = ["Eaux usées PVC Ø 100 pente 1 cm/m", "Eaux usées PVC pente 1cm/ml Ø 100", "Eaux usées PVC ép. 3,2 Ø 110", "Eaux usées cuisine Ø 100"];
    expect(networks(waste)).toEqual(all(waste, "EU"));
    expect(networks(["Eaux usées hydrocarbures DN 100", "Eaux usées / eaux vannes Ø 100", "Eaux usées / EV Ø 100", "Chauffage aller/retour DN 20", "Chauffage A/R DN 20"]))
      .toEqual({ "Eaux usées hydrocarbures DN 100": "EUH", "Eaux usées / eaux vannes Ø 100": "EUV", "Eaux usées / EV Ø 100": "EUV",
        "Chauffage aller/retour DN 20": "HW", "Chauffage A/R DN 20": "HW" });
    expect(networks(["EUR - Acier galva DN 65", "EUR-G - Acier galva DN 65", "EURH - Fonte DN 100", "Eaux usées relevées PVC Ø 63", "Recyclage eau chaude sanitaire cuivre DN 16"])).toEqual({
      "EUR - Acier galva DN 65": "EUR", "EUR-G - Acier galva DN 65": "EUR", "EURH - Fonte DN 100": "EUR", "Eaux usées relevées PVC Ø 63": "EUR",
      "Recyclage eau chaude sanitaire cuivre DN 16": "RECS",
    });
    expect(parsePipeLabel("Eau froide calorifugée DN 32")).toMatchObject({ dn: 32, notation: "DN", insulated: true });
  });

  it("never reads the currency of a price as pumped waste water", () => {
    for (const text of ["12,50 EUR", "PU EUR HT", "EUR/ml", "Prix unitaire (EUR)", "Tube PVC DN 40, 12,50 EUR", "98,50 eur"]) {
      expect([text, parsePipeLabel(text).network, networkOfHead(text), networkOfLegendText(text), mentionsNetwork(text)]).toEqual([text, null, null, null, false]);
    }
    expect(networkOfHead("Montant EUR Ø 63")?.network).toBe("EUR");
  });

  it("is none when a second network is written by its code, its name or a word of it, before the size or after", () => {
    const two = [
      "Eau froide et ECS DN 22", "Eau froide + ECS - Cuivre DN 16", "Eau froide & ECS DN 16", "Eau froide ECS DN 20", "Eau froide DN 22 et ECS DN 20",
      "Eau froide / eau chaude DN 20", "Eau froide et eau chaude DN 22", "Eau froide chaude Ø 20", "Eau froide DN 22 / eau chaude DN 20",
      "Chauffage et ECS DN 32", "Chauffage eau chaude DN 32", "Eaux usées et pluviales DN 160", "Eaux usées, pluviales DN 160", "Eaux usées et vannes DN 100",
      "Eaux usées DN 40, eaux vannes DN 100", "Eau chaude sanitaire bouclage DN 16", "Chauffage gaine soufflage Ø 200",
    ];
    expect(networks(two)).toEqual(all(two, null));
  });

  it("is the pipe's own when the others are those of what it serves", () => {
    const served = ["Chauffage retour CTA EC EG Ø 25 mm", "Chauffage retour batterie ECS DN 20"];
    expect(networks(served)).toEqual(all(served, "HW-R"));
    expect(networks(["Eau froide pour production ECS DN 40", "Eau froide pour fourreau Ø 63"])).toEqual({ "Eau froide pour production ECS DN 40": "EF", "Eau froide pour fourreau Ø 63": null });
  });

  it("is none when an unknown word is joined to it", () => {
    const joined = ["Eau froide et vidange DN 20", "Eau froide / process DN 20", "Eau froide + osmosée DN 20", "Eau froide cuivre & vidange DN 20", "Chauffage et climatisation Ø 200"];
    expect(networks(joined)).toEqual(all(joined, null));
  });

  it("is none for a pipe that is there already or goes away", () => {
    const kept = ["Eau froide existante DN 40", "Eau froide existante à déposer Ø 40", "Eau froide Ø 40 à déposer", "Eaux usées DN 100 (existant)", "Eaux usées déposées DN 100", "Chauffage DN 32 supprimé"];
    expect(networks(kept)).toEqual(all(kept, null));
    // A storeroom is no removal.
    expect(parsePipeLabel("Eau froide dépôt DN 20").network).toBe("EF");
  });

  it("is none when the size is a sleeve's, a core drilling's or another work's, and stays the pipe's when the work only says where it runs", () => {
    const works = [
      "Eau froide : fourreau Ø 63", "Eau froide sous fourreau Ø 63", "Eau froide Ø 63 fourreau", "Eau froide - carottage Ø 82", "Eaux usées réservations Ø 150",
      "Eaux usées siphon Ø 40", "Eaux pluviales regard Ø 1000", "Eaux pluviales chambre de visite Ø 1000", "Chauffage gaine Ø 250",
    ];
    expect(networks(works)).toEqual(all(works, null));
    expect(networks(["Eau froide PER Ø 16 sous fourreau", "Eau froide DN 32 en gaine technique", "Eaux usées PVC Ø 100 vers regard"]))
      .toEqual({ "Eau froide PER Ø 16 sous fourreau": "EF", "Eau froide DN 32 en gaine technique": "EF", "Eaux usées PVC Ø 100 vers regard": "EU" });
  });
});

// A layer named in words. What could go wrong: the layer of the apparatus, of a pipe already there or of two networks is
// taken for a network's pipes; « CH » outside the trade is a room or a chute.
describe("the network a layer names in words", () => {
  const classes = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, classOfLayerName(name)]));

  it("is read in full, or as « chauffage » beside its trade", () => {
    expect(classes(["PLB_EAU FROIDE étage - tracé", "PLB_EAU CHAUDE SANITAIRE", "PLB - Eaux usées - descentes", "PLB_EAUX_VANNES", "PLB_EAU DE PLUIE", "PLB_Eaux usées et eaux vannes",
      "CVC_CHAUFFAGE_DEPART", "CVC-Boucle CH", "CVC_CHF_RETOUR"]))
      .toEqual({ "PLB_EAU FROIDE étage - tracé": "EF", "PLB_EAU CHAUDE SANITAIRE": "ECS", "PLB - Eaux usées - descentes": "EU", "PLB_EAUX_VANNES": "EV", "PLB_EAU DE PLUIE": "EP",
        "PLB_Eaux usées et eaux vannes": "EUV", CVC_CHAUFFAGE_DEPART: "HW-S", "CVC-Boucle CH": "HW", CVC_CHF_RETOUR: "HW-R" });
  });

  it("is none for apparatus, a pipe already there, two networks or an unclear code", () => {
    const none = ["CVC_CHAUFFAGE_EQUIPEMENT", "CVC_CH_RADIATEURS", "PLB_Vannes eau froide", "PLB_EAU FROIDE EXISTANT", "PLB_EAUX USEES condensats", "CHAUFFAGE_PLANCHER", "PLB_CH", "CH 12", "CVC_CH_APPAREILS"];
    expect(classes(none)).toEqual(all(none, null));
    expect(classes(["TEXTE EAU FROIDE", "MUR LOCAL CHAUFFAGE"])).toEqual({ "TEXTE EAU FROIDE": "texte", "MUR LOCAL CHAUFFAGE": "mur" });
  });

  it("is none for the panels, works and marks drawn beside a network", () => {
    const none = ["CVC_CH_PLAFOND RAYONNANT", "CVC_CHAUFFAGE_PANNEAU", "EAUX USEES HACHURES", "EAUX USEES ANNOTATION", "EAUX PLUVIALES ETIQUETTES", "FLECHES EAUX USEES", "SYMB EAUX USEES",
      "CVC_GRILLE_CH", "EAUX USEES SIPHON", "EAUX PLUVIALES AVALOIRS", "CUVE EAU DE PLUIE", "EAU FROIDE COMPTEUR", "EAU FROIDE NOURRICE"];
    expect(classes(none)).toEqual(all(none, null));
  });

  it("is none for the sleeves, ducts, insulation, fixtures and places drawn beside a network, or that it serves: the layer asks", () => {
    const none = ["EAUX USEES CARNEAUX", "EAUX USEES FOURREAUX", "GAINES EAU FROIDE", "ISOLANT EAU CHAUDE SANITAIRE", "EAU GLACEE ISOLATION", "EAU FROIDE CALORIFUGE", "EAU FROIDE CALORIFUGEAGE",
      "LAVABOS EAU FROIDE", "EVIER EAU FROIDE", "EAUX VANNES WC", "CHAUFFAGE MOBILIER", "CVC_CH_SOUS STATION", "CVC-CHF-SOUS-STATION", "CHAUFFAGE TREMIES", "EAU FROIDE COUDES"];
    expect(classes(none)).toEqual(all(none, null));
    // An insulated pipe is a pipe, a code names its network whatever is beside it, and « GAINE » still tells the air ducts.
    expect(classes(["EAU FROIDE CALORIFUGEE", "PLB_EF_LAVABOS", "CVC_GAINE_SOUFFLAGE"])).toEqual({ "EAU FROIDE CALORIFUGEE": "EF", PLB_EF_LAVABOS: "EF", CVC_GAINE_SOUFFLAGE: "AS" });
  });

  it("reads « CHF » and « CHAUF » as the word « chauffage »: a pipe's, never apparatus, a pipe already there or a wall", () => {
    expect(classes(["CHF", "CHAUF_ALLER", "CVC_CHF_R", "CVC_CHAUFF_D"])).toEqual({ CHF: "HW", CHAUF_ALLER: "HW-S", CVC_CHF_R: "HW-R", CVC_CHAUFF_D: "HW-S" });
    const none = ["CVC_CHF_RADIATEURS", "CHAUF RADIATEURS", "CVC_CHAUFF_PANNEAUX", "CVC_CHF_EXISTANT"];
    expect(classes(none)).toEqual(all(none, null));
    // The codes of the other networks keep their class beside such a word, and a wall stays a wall.
    expect(classes(["PLB_EF_VANNES", "HW_CHF_RADIATEURS", "MUR CHF"])).toEqual({ PLB_EF_VANNES: "EF", HW_CHF_RADIATEURS: "HW", "MUR CHF": "mur" });
  });
});

describe("the class of a layer, by the words left in its name (relecture 1699)", () => {
  it("reads « CHAUF » as the trade, before the network that follows", () => {
    expect(["CHAUF_COND", "CHAUF_EG_DEPART", "CHAUF_VMC", "CHAUF_VENT_SOUFFLAGE", "CHAUF_DEPART"].map(classOfLayerName)).toEqual(["COND", "CHW-S", "VMC", "AS", "HW-S"]);
  });
  it("asks for a layer of two fluids, of a loop, of a pumped or greasy drain, or of the sheet's marks", () => {
    const names = ["EAUX USEES ET PLUVIALES", "EAU FROIDE ET CHAUDE", "EAU CHAUDE SANITAIRE BOUCLAGE", "EAU CHAUDE RETOUR", "EAUX USEES REFOULEMENT", "EAUX USEES GRAISSES",
      "CARTOUCHE EAU FROIDE", "CADRE EAU FROIDE", "EAU FROIDE TXT", "EAUX USEES A DEMOLIR"];
    expect(names.filter((name) => classOfLayerName(name) !== null)).toEqual([]);
  });
});

// « Neuf » is new work, and « air neuf » a duct's; « reprise », « rejet », « extrait » and « soufflage » are said of the air and
// of pipes. What could go wrong: new heating pipes measured as ducts, which nobody is asked about; or a true duct lost.
describe("the words of a layer that mean an air duct or new work", () => {
  const classes = (names: readonly string[]) => names.map(classOfLayerName);
  it("reads « neuf » after a trade or a network as new work", () => {
    expect(classes(["CVC_NEUF", "CVC NEUVE", "CVC_A NEUF", "CVC_TUYAUTERIE_NEUF", "CVC_RESEAU NEUF", "PLB_NEUF", "AIR COMPRIME NEUF", "PLB_GAINE TECHNIQUE_NEUF"])).toEqual(Array(8).fill(null));
    expect(classes(["CVC_CHAUFFAGE_NEUF", "CVC_CH_NEUF", "CVC_CHAUFFAGE NEUF DEPART", "CVC_CONDENSATS_NEUF", "VENTILATION PRIMAIRE NEUF", "CVC_EF_NEUF"])).toEqual(["HW", "HW", "HW-S", "COND", "VP", "EF"]);
    // Its « à » is no « aller ».
    expect(classes(["CVC_CHF_A NEUF", "CVC_EC_à neuf", "CVC_EC_A_NEUF"])).toEqual(["HW", "HW", "HW-S"]);
  });
  it("still reads it as fresh air after « air », or beside a duct", () => {
    expect(classes(["CVC_AIR NEUF", "AIR_NEUF", "CVC_AN", "CVC_AN_NEUF", "CVC_GAINE_NEUF", "PRISE AIR NEUF"])).toEqual(Array(6).fill("AN"));
    // A duct named by its use may be new.
    expect(classes(["CVC_SOUFFLAGE_NEUF", "CVC_REPRISE_NEUF", "CVC_VMC_NEUF"])).toEqual(["AS", "AR", "VMC"]);
  });
  it("leaves to the member the words of air beside pipes that no duct bears out", () => {
    expect(classes(["CVC_CHAUFFAGE_REPRISE", "CVC_CH_REJET", "CVC_CHF_SOUFFLAGE", "CVC_CHAUFFAGE_EXTRAIT", "CVC_CH_AR", "CVC_EAU GLACEE_REPRISE", "CVC_PLB_REPRISE", "CONDENSATS VMC",
      "CVC_CUIVRE_REPRISE", "CVC_RADIATEURS_REPRISE", "CVC_PLANCHER CHAUFFANT_REPRISE", "CVC_MULTICOUCHE_REJET"])).toEqual(Array(12).fill(null));
    expect(classes(["CVC_AIR REPRIS", "CVC_CTA_REJET", "CVC_EXTRAIT", "CVC_CTA_SOUFFLAGE", "CVC_AS", "CHAUF_VENT_SOUFFLAGE", "CVC_GAINE_REPRISE"])).toEqual(["AR", "AREJ", "AEX", "AS", "AS", "AS", "AR"]);
    expect(classes(["CHF_REPRISE", "PLB_REPRISE EF", "PLB_REJET EU", "CVC_CH_RETOUR"])).toEqual(["HW", "EF", "EU", "HW-R"]);
  });
});

// A layer whose name alone says it holds no pipe is not asked of a paid reader. What could go wrong: a pipe's layer is taken
// for a wall's or a duct's because of one word, and its pipe is never proposed. When in doubt, the layer is asked.
describe("the layers that hold no pipe by their name alone", () => {
  const none = (names: readonly string[]) => names.filter((name) => !layerHoldsNoPipe(name));
  it("are the title, the building, the structure, the electricity and the air ducts, in French and in English", () => {
    expect(none(["BET_CARTOUCHE", "Logo client", "A-ANNO-TTLB", "TITRE", "A-DOOR", "plan-archi$0$A-GLAZ", "Portes et fenêtres", "MEUBLES", "A-FURN", "A-WALL", "fond|VOILES BA",
      "Retouches archi", "COTES", "S-PORTEES", "Escalier", "A-FLOR-HRAL", "S-BEAM", "ELEC_CFO", "Luminaires", "E-LITE", "CLIM-Soufflage", "CLIM_REPRISE", "Gaines", "M-DUCT",
      "CVC-CTA", "CVC_CAISSON VMC", "CVC-GAINE"])).toEqual([]);
  });
  it("are never one that can hold a pipe", () => {
    expect(["0", "Calque1", "PLB-EM", "RESEAUX", "PLOMBERIE", "CVC", "CHAUFFAGE", "DEPART", "RETOUR", "L5", "REPRISE", "PLANCHER", "TOITURE", "Appareils", "AXES", "XREF", "FOND",
      "EP - Gaine technique", "Gaine technique", "EU sous escalier", "ELEC-GAZ", "PLB_PORTE_TUYAUX", "CTA-DEPART", "CIRCUIT CTA", "CLIM_RETOUR_REPRISE", "Canalisations portées", "ECS$0$CONDENSATS CLIM",
      // New work, or a plumber's « reprise », « rejet » and « gaine », are no air duct.
      "PLB_NEUF", "PLB_PROJET_NEUF", "VRD_NEUF", "CLIM_NEUF", "PLB_REPRISE", "VRD_REJET", "PLB-GAINE", "Gaine palière", "Gaine montante", "Fourreaux gaines",
      "CVC_NEUF", "CVC_CH_REPRISE", "CVC_TUYAUTERIE_REPRISE", "CVC_PLB_REPRISE", "CONDENSATS VMC", "CVC_RADIATEURS_REPRISE",
      // A post, a wall or a grid beside a word of pipes, in French and in English.
      "Poteau incendie", "SSI SPRINKLAGE", "EVAC_VOILE", "VIDANGE_MEUBLE", "Mur chauffant", "Plancher chauffant trame", "UNDERFLOOR HEATING GRID", "PIPEWORK_GRID", "DRAINAGE_FRAME", "COLD WATER WALL", "SVP_DUCT"]
      .filter(layerHoldsNoPipe)).toEqual([]);
  });
});
