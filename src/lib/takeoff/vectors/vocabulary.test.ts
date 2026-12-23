import { describe, expect, it } from "vitest";

import { mentionsNetwork, networkOfHead, networkOfLegendText, parsePipeLabel } from "@/lib/takeoff/vectors/vocabulary";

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
