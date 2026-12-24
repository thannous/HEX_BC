import { describe, expect, it, vi } from "vitest";

import { readModelCsv } from "./model-csv";
import {
  buildModelCheck,
  defaultExcludedNetworks,
  modelCheckCsv,
  modelCheckTsv,
  reviseModelThreshold,
  type ModelCheckSettings,
  type RetainedQuantity,
  type TakeoffLocation,
} from "./model-comparison";
import * as identities from "./model-identity";
import { matchPoste, modelKeyOf, posteIdentityOf, splitModelLabel } from "./model-identity";

// A fictional model and a fictional takeoff: no customer document.
const MODEL = readModelCsv([
  "niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m",
  "SS4;oui;Tube EUH;100;55;69.3",
  "SS4;oui;Tube EUH;125;10;20",
  "SS4;oui;Tube SPK;50;30;100",
  "SS4;oui;Tube EF;20;12;8",
  "SS3;oui;Tube EUH;100;40;50",
  "RDC;non;Tube EP;100;5;10",
].join("\n")).rows;

const at = (level: string, building: string | null = null): TakeoffLocation =>
  ({ key: `${building ?? ""}|${level}`, building, level, label: building ? `${building} · ${level}` : level });
let ids = 0;
const postes = new Map<string, string>();
function retained(label: string, unit: string, quantity: number, location: TakeoffLocation | null, partial = false): RetainedQuantity {
  if (!postes.has(label)) postes.set(label, `poste-${(ids += 1)}`);
  return { itemId: postes.get(label)!, label, unit, quantity, partial, location };
}

const TAKEOFF = [
  retained("Chute EUH PVC Ø100", "ml", 70, at("SS4")),
  retained("Collecteur EUH PVC Ø100", "ml", 2, at("SS4")),
  retained("Chute EUH PVC Ø100", "ml", 40, at("Sous-sol 3")),
  retained("Chute EUH PVC Ø125", "ml", 30, at("SS4"), true),
  retained("Évacuation EU/EUH Ø100", "ml", 6, at("SS4")),
  retained("Tube EUH Ø150", "ml", 4, at("SS4")),
  retained("WC suspendu", "u", 3, at("SS4")),
  retained("Sprinkler SPK acier Ø50", "ml", 90, at("SS4")),
];

const settings = (extra: Partial<ModelCheckSettings> = {}): ModelCheckSettings => ({
  threshold: 10, excludedNetworks: defaultExcludedNetworks(MODEL), includeOutOfScope: false, byLevel: true, levelLinks: {},
  posteLinks: {}, ...extra,
});

const view = (check: ReturnType<typeof buildModelCheck>) => check.rows.map(({ levelLabel, label, takeoff, model, gap, gapPercent, status }) =>
  [levelLabel, label, takeoff, model, gap, gapPercent, status]);
const keyOf = (label: string, diameter: number) => modelKeyOf({ label, category: null, network: null, diameter }).key;

describe("model identity", () => {
  it("splits the model's category from its network, a code it does not know kept as printed", () => {
    expect(splitModelLabel("Tube EUH")).toEqual({ category: "Tube", network: { key: "EUH", label: "EUH" } });
    expect(splitModelLabel("Tube EUX")).toEqual({ category: "Tube", network: { key: "EUX", label: "EUX" } });
    expect(splitModelLabel("Tube Eau froide")).toEqual({ category: "Tube", network: { key: "EF", label: "EF" } });
    expect(splitModelLabel("Sprinkler").network?.key).toBe("SPK");
    expect(splitModelLabel("Tube divers")).toEqual({ category: "Tube divers", network: null });
    // An uppercase category is never merged into a code: the network is the ending that names one.
    expect(splitModelLabel("TUBE EU")).toEqual({ category: "TUBE", network: { key: "EU", label: "EU" } });
    expect(splitModelLabel("TUBE EUH")).toEqual({ category: "TUBE", network: { key: "EUH", label: "EUH" } });
    expect(splitModelLabel("Tube EF / ECS").network?.key).toBe("EF/ECS");
  });

  it("matches an uppercase model row as its mixed-case spelling", () => {
    const keys = [modelKeyOf({ label: "TUBE EU", category: null, network: null, diameter: 100 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    expect(matchPoste(posteIdentityOf("Tube EU Ø100", "ml", networks), keys)).toMatchObject({ status: "matched", key: keys[0].key });
  });

  it("never gives one network to a designation that names two, though its first words name one", () => {
    const keys = [modelKeyOf({ label: "Tube EF", category: null, network: null, diameter: 20 }),
      modelKeyOf({ label: "Tube ECS", category: null, network: null, diameter: 20 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    for (const label of ["Tube EF et ECS Ø20", "EF / ECS Ø20"]) {
      expect(matchPoste(posteIdentityOf(label, "ml", networks), keys), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    }
    expect(matchPoste(posteIdentityOf("Tube EF Ø20", "ml", networks), keys)).toMatchObject({ status: "matched", key: keys[0].key });
  });

  it("reads a code with its direction as one network, never its family as a second one", () => {
    const keys = [modelKeyOf({ label: "Tube CHW-S", category: null, network: null, diameter: 50 }),
      modelKeyOf({ label: "Tube CHW-R", category: null, network: null, diameter: 50 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    for (const [label, key] of [["Tube CHW-S Ø50", keys[0].key], ["Tube CHW aller Ø50", keys[0].key], ["CHW-R Ø50", keys[1].key]]) {
      expect(matchPoste(posteIdentityOf(label, "ml", networks), keys), label).toMatchObject({ status: "matched", key });
    }
    expect(posteIdentityOf("Tube HW-R et GLY-S Ø32", "ml", []).networks.map(({ key }) => key).sort()).toEqual(["GLY-S", "HW-R"]);
    // The family named alone beside its direction stays a second mention.
    expect(posteIdentityOf("Tube CHW et CHW-S Ø50", "ml", networks).networks.map(({ key }) => key).sort()).toEqual(["CHW", "CHW-S"]);
  });

  it("reads a model's compound code as one network, never its known prefix as a second one", () => {
    const keys = [modelKeyOf({ label: "Tube ECS-NORD", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube ECS", category: null, network: null, diameter: 100 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string) => matchPoste(posteIdentityOf(label, "ml", networks), keys);
    expect(keys[0].network?.key).toBe("ECS-NORD");
    expect(match("Tube ECS-NORD Ø100")).toEqual({ status: "matched", key: keys[0].key, how: "printed", network: "label" });
    expect(match("Tube ECS Ø100")).toMatchObject({ status: "matched", key: keys[1].key });
    expect(matchPoste(posteIdentityOf("Tube cuivre Ø100", "ml", networks, ["Réseau ECS-NORD"]), keys))
      .toEqual({ status: "matched", key: keys[0].key, how: "printed", network: "section" });
    // The prefix named on its own elsewhere stays a second mention.
    expect(match("Tube ECS-NORD Ø100 et ECS")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    expect(match("Tube ECS et ECS-NORD Ø100")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    expect(match("Tube ECS-NORD et eau chaude sanitaire Ø100")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    expect(match("tube ecs-nord Ø100")).toMatchObject({ status: "matched", key: keys[0].key });
    // The prefix's own series still resolves the size: steel DN 100 is Ø 114,3.
    const steel = [modelKeyOf({ label: "Tube ECS-NORD", category: null, network: null, diameter: 114.3 }), keys[1]];
    expect(matchPoste(posteIdentityOf("Tube ECS-NORD acier DN100", "ml", networks), steel))
      .toEqual({ status: "matched", key: steel[0].key, how: "series", network: "label" });
  });

  it("reads a compound code only as written in full, its separator and its ends, never from a fragment", () => {
    const keys = [modelKeyOf({ label: "Tube ECS-NORD", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube ECS", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube NORD-EST", category: null, network: null, diameter: 100 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string, sections: string[] = []) => matchPoste(posteIdentityOf(label, "ml", networks, sections), keys);
    for (const label of ["Tube ECS/NORD Ø100", "Tube ECS-NORD-EST Ø100", "Tube ECS-NORD/EST Ø100", "Tube EST-ECS-NORD Ø100"]) {
      expect(match(label), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    }
    expect(match("Tube cuivre Ø100", ["Réseau ECS-NORD-EST"])).toEqual({ status: "absent" });
    expect(match("Tube ECS-NORD Ø100")).toMatchObject({ status: "matched", key: keys[0].key });
    expect(match("Tube NORD-EST Ø100")).toMatchObject({ status: "matched", key: keys[2].key });
    expect(match("Tube ECS-NORD et NORD-EST Ø100")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    // A separator spaced out still prolongs the code; a code in brackets, first or last, is written in full.
    for (const label of ["Tube ECS-NORD - EST Ø100", "Tube ECS-NORD / EST Ø100", "Tube ECS-NORD -EST Ø100", "Tube EST / ECS-NORD Ø100"]) {
      expect(match(label), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    }
    for (const label of ["Tube Ø100 (ecs-nord)", "ECS-NORD Ø100", "Tube Ø100 ECS-NORD"]) {
      expect(match(label), label).toMatchObject({ status: "matched", key: keys[0].key });
    }
    // Unicode dashes are hyphens (U+2010, U+2011, U+2012, U+2013, U+2212): they prolong a code, or write it.
    for (const dash of ["\u2010", "\u2011", "\u2012", "\u2013", "\u2212"]) {
      for (const label of [`Tube ECS-NORD${dash}EST Ø100`, `Tube EST${dash}ECS-NORD Ø100`]) {
        expect(match(label), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
      }
      expect(match(`Tube ECS${dash}NORD Ø100`), dash).toMatchObject({ status: "matched", key: keys[0].key });
    }
  });

  it("does not infer an exact network from the words of a different code, even without a known family", () => {
    const keys = ["ABC-NORD", "ABC-SUD"].map((network) => modelKeyOf({ label: "Tube", category: "Tube", network, diameter: 100 }));
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string, sections: string[] = []) => matchPoste(posteIdentityOf(label, "ml", networks, sections), keys);
    for (const label of ["ABC/NORD", "ABC-NORD-EST", "OUEST-ABC-NORD", "ABC NORD", "ABC+NORD", "ABC-NORD—EST", "OUEST—ABC-NORD", "ABC-NORD2"]) {
      expect(match(`Tube ${label} Ø100`, ["Réseau ABC-SUD"]), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
      expect(match("Tube Ø100", ["Réseau ABC-SUD", `Réseau ${label}`]), label).toEqual({ status: "absent" });
    }
    expect(match("Tube ABC-NORD Ø100")).toMatchObject({ status: "matched", key: keys[0].key });
    expect(match("Tube Ø100", ["Réseau ABC-NORD"])).toMatchObject({ status: "matched", key: keys[0].key });
  });

  it("does not fall back to the family when a compound code has been discarded beside insulation", () => {
    const keys = ["SPK+R1", "SPK"].map((network) => modelKeyOf({ label: "Tube", category: "Tube", network, diameter: 100 }));
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const poste = posteIdentityOf("Tube SPK+R1 + calo Ø100", "ml", networks);
    expect(matchPoste(poste, keys)).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    expect(poste.networks).toEqual([]);
    expect(matchPoste(posteIdentityOf("Tube SPK Ø100 + calo", "ml", networks), keys)).toMatchObject({ status: "matched", key: keys[1].key });
  });

  // Not plumbing only: a compound code of any lot the model holds, here a chilled-water loop beside the directed codes.
  it("reads a compound code of another lot as one network, the vocabulary's directed codes unchanged", () => {
    const keys = [modelKeyOf({ label: "Tube CHW-B2", category: null, network: null, diameter: 50 }),
      modelKeyOf({ label: "Tube CHW-S", category: null, network: null, diameter: 50 }),
      modelKeyOf({ label: "Tube SPK+R1", category: null, network: null, diameter: 50 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string) => matchPoste(posteIdentityOf(label, "ml", networks), keys);
    expect(networks.map(({ key }) => key)).toEqual(["CHW-B2", "CHW-S", "SPK+R1"]);
    expect(match("Tube acier CHW-B2 Ø50")).toEqual({ status: "matched", key: keys[0].key, how: "printed", network: "label" });
    expect(match("Tube CHW aller Ø50")).toMatchObject({ status: "matched", key: keys[1].key });
    expect(match("Tube acier SPK+R1 Ø50")).toMatchObject({ status: "matched", key: keys[2].key });
    // A network named beside the compound code, its own family in full included, is a second mention.
    for (const label of ["Tube CHW-B2 et CHW-S Ø50", "Tube CHW-B2-S Ø50", "Tube CHW-B2 / S Ø50", "Tube CHW-B2 eau glacée Ø50",
      "Tube sprinkler SPK+R1 Ø50"]) {
      expect(match(label), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    }
  });

  it("keeps a code written beside a compound one, whatever the punctuation stuck to it", () => {
    const keys = [modelKeyOf({ label: "Tube ECS-NORD", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube EF/ECS", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube EF", category: null, network: null, diameter: 100 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string) => matchPoste(posteIdentityOf(label, "ml", networks), keys);
    for (const label of ["Tube EF/ECS +EF Ø100", "Tube ECS-NORD +EF Ø100", "Tube ECS-NORD, EF Ø100", "Tube ECS-NORD (EF) Ø100",
      "Tube ECS-NORD Ø100 +EF", "Tube EF/ECS Ø100 (+EF)", "Tube ECS-NORD Ø100;EF"]) {
      expect(match(label), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    }
    expect(match("Tube EF/ECS Ø100")).toMatchObject({ status: "matched", key: keys[1].key });
  });

  it("keeps every network named outside a compound code, EU and EV never merged", () => {
    const keys = [modelKeyOf({ label: "Tube EV-NORD", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube EU", category: null, network: null, diameter: 100 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string) => matchPoste(posteIdentityOf(label, "ml", networks), keys);
    expect(keys[0].network?.key).toBe("EV-NORD");
    expect(match("Tube EV-NORD Ø100")).toEqual({ status: "matched", key: keys[0].key, how: "printed", network: "label" });
    expect(match("Tube EV-NORD et eaux usées Ø100")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    expect(match("Tube EV-NORD et EU Ø100")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
  });

  it("matches a model's code made of two known codes when written as it is, and only then", () => {
    const keys = [modelKeyOf({ label: "Tube EF/ECS", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube EF", category: null, network: null, diameter: 100 }),
      modelKeyOf({ label: "Tube ECS", category: null, network: null, diameter: 100 })];
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string) => matchPoste(posteIdentityOf(label, "ml", networks), keys);
    expect(keys[0].network?.key).toBe("EF/ECS");
    expect(match("EF/ECS Ø100")).toEqual({ status: "matched", key: keys[0].key, how: "printed", network: "label" });
    expect(match("Tube EF/ECS Ø100")).toMatchObject({ status: "matched", key: keys[0].key });
    for (const label of ["EF et ECS Ø100", "EF/ECS et EF Ø100", "Tube EF/ECS et eau froide Ø100"]) {
      expect(match(label), label).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    }
  });

  it("matches a poste by network and printed size, and never guesses between two", () => {
    const keys = MODEL.map(modelKeyOf);
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const match = (label: string, unit = "ml") => matchPoste(posteIdentityOf(label, unit, networks), keys);

    expect(match("Chute EUH PVC Ø100")).toEqual({ status: "matched", key: keyOf("Tube EUH", 100), how: "printed", network: "label" });
    expect(match("Collecteur EUH PVC Ø125")).toEqual({ status: "matched", key: keyOf("Tube EUH", 125), how: "printed",
      network: "label" });
    expect(match("Évacuation EU/EUH Ø100")).toEqual({ status: "ambiguous", keys: [], reason: "networks" });
    expect(match("Tube EUH Ø150").status).toBe("absent");
    expect(match("Calorifuge EUH ép. 19 Ø100").status).toBe("absent");
    expect(match("WC suspendu", "u").status).toBe("unread");
    expect(match("Robinet d’arrêt EUH", "u").status).toBe("unread");
    // A thickness is never the network EP.
    expect(posteIdentityOf("Calorifuge EF ép. 19 Ø20", "ml", networks).networks.map(({ key }) => key)).toEqual(["EF"]);
  });

  it("compares an insulated run as its run, never an insulation named first or alone", () => {
    const keys = [modelKeyOf({ label: "Tube ECS", category: null, network: null, diameter: 20 })];
    const match = (label: string) => matchPoste(posteIdentityOf(label, "ml", []), keys).status;
    for (const label of ["Tube ECS cuivre Ø20", "Tube ECS cuivre Ø20 + calo", "Tube ECS cuivre Ø20 calorifugé",
      "TUBE ECS CUIVRE Ø20 CALORIFUGE", "Réseau ECS cuivre calorifugé Ø20"]) expect(match(label), label).toBe("matched");
    for (const label of ["Calorifuge ECS Ø20", "Calorifuge de tube ECS cuivre Ø20", "Fourniture et pose de calorifuge sur réseaux ECS Ø20",
      "Tube ECS cuivre Ø20 + calo avec coudes"]) expect(match(label), label).toBe("absent");
  });

  it("reads one network named in full in the designation, before its section", () => {
    const keys = [modelKeyOf({ label: "Tube EF", category: null, network: null, diameter: 20 }),
      modelKeyOf({ label: "Tube ECS", category: null, network: null, diameter: 20 })];
    const match = (label: string, sections: string[] = []) => matchPoste(posteIdentityOf(label, "ml", [], sections), keys);
    expect(match("Tube cuivre eau froide Ø20")).toEqual({ status: "matched", key: keys[0].key, how: "printed", network: "label" });
    expect(match("Tube cuivre eau froide Ø20", ["Eau chaude sanitaire"])).toMatchObject({ key: keys[0].key, network: "label" });
    // A direction written in words is not read in full: the section still gives the network, as before.
    const chilled = [modelKeyOf({ label: "Tube CHW-R", category: null, network: null, diameter: 50 })];
    expect(posteIdentityOf("Tube acier retour eau glacée Ø50", "ml", [], ["CHW-R"]).networks.map(({ key }) => key)).toEqual(["CHW-R"]);
    expect(matchPoste(posteIdentityOf("Tube acier retour eau glacée Ø50", "ml", [], ["CHW-R"]), chilled).status).toBe("matched");
  });

  it("never gives one network to a designation that names two in full", () => {
    const keys = [modelKeyOf({ label: "Tube EF", category: null, network: null, diameter: 20 })];
    expect(matchPoste(posteIdentityOf("Tube cuivre EF eau chaude sanitaire Ø20", "ml", []), keys)).toEqual({ status: "ambiguous",
      keys: [], reason: "networks" });
  });
});

describe("model identity of a poste under its sections", () => {
  const keys = [modelKeyOf({ label: "Tube EU", category: null, network: null, diameter: 100 })];
  const match = (label: string, sections: string[], unit = "ml") => matchPoste(posteIdentityOf(label, unit, [], sections), keys);

  it("takes the network of the closest section that names one only, the designation's own first", () => {
    expect(match("Chute PVC Ø100", ["Plomberie", "Évacuations", "Eaux usées"])).toEqual({ status: "matched", key: keys[0].key,
      how: "printed", network: "section" });
    expect(match("Chute PVC Ø100", ["Réseau EU", "Divers"]).status).toBe("matched");
    expect(match("Chute EV PVC Ø100", ["Eaux usées"]).status).toBe("absent");
    // A section naming two networks gives none; nothing is read further up.
    expect(match("Chute PVC Ø100", ["Eaux usées", "EU / EV / EP"]).status).toBe("absent");
    // Written in full, two networks are as ambiguous: « Eaux usées » further up gives nothing. One network named among
    // other words is no ambiguity: the section further up still gives its own.
    expect(match("Chute PVC Ø100", ["Eaux usées", "Eaux usées et eaux pluviales"]).status).toBe("absent");
    expect(match("Chute PVC Ø100", ["Eaux usées", "Eaux usées sous dallage"]).status).toBe("matched");
    expect(match("Robinet d’arrêt", ["Eau froide"], "u").status).toBe("unread");
  });
});

describe("buildModelCheck", () => {
  it("compares per level the retained length with the model's, gaps beyond the threshold and one-sided rows named", () => {
    const check = buildModelCheck(MODEL, TAKEOFF, settings());

    expect(view(check)).toEqual([
      ["SS4", "Tube EF · Ø 20", null, 8, null, null, "absent_takeoff"],
      ["SS4", "Tube EUH · Ø 100", 72, 69.3, 2.7, 3.9, "ok"],
      ["SS4", "Tube EUH · Ø 125", 30, 20, 10, 50, "gap"],
      ["SS4", "Évacuation EU/EUH Ø100", 6, null, null, null, "unmatched"],
      ["SS4", "Tube EUH Ø150", 4, null, null, null, "absent_model"],
      ["SS3", "Tube EUH · Ø 100", 40, 50, -10, -20, "gap"],
    ]);
    expect(check.rows.find(({ label }) => label === "Tube EUH · Ø 125")?.partial).toBe(true);
    expect(check.rows.find(({ label }) => label === "Tube EUH · Ø 100")?.postes).toEqual(["Chute EUH PVC Ø100", "Collecteur EUH PVC Ø100"]);
    // The sprinkler is excluded by default, the row out of the model's scope left out, the WC compared to nothing.
    expect(check.networks.find(({ key }) => key === "SPK")).toMatchObject({ excluded: true, modelRows: 1, postes: 1 });
    expect(check.outOfScopeRows).toBe(1);
    expect(check.postes.find(({ label }) => label === "WC suspendu")?.verdict.status).toBe("unread");
  });

  it("follows the threshold, the exclusions and the model's scope as the estimator sets them", () => {
    const check = buildModelCheck(MODEL, TAKEOFF, settings({ threshold: 60, excludedNetworks: new Set(), includeOutOfScope: true }));

    expect(check.rows.find(({ label }) => label === "Tube EUH · Ø 125")?.status).toBe("ok");
    expect(view(check)).toContainEqual(["SS4", "Tube SPK · Ø 50", 90, 100, -10, -10, "ok"]);
    expect(view(check)).toContainEqual(["RDC", "Tube EP · Ø 100", null, 10, null, null, "absent_takeoff"]);
  });

  it("applies the estimator's corrections of a poste for the session, unlinking included", () => {
    const ambiguous = postes.get("Évacuation EU/EUH Ø100")!;
    const chute125 = postes.get("Chute EUH PVC Ø125")!;
    const check = buildModelCheck(MODEL, TAKEOFF, settings({
      posteLinks: { [ambiguous]: keyOf("Tube EUH", 100), [chute125]: null },
    }));

    expect(view(check)).toContainEqual(["SS4", "Tube EUH · Ø 100", 78, 69.3, 8.7, 12.6, "gap"]);
    expect(view(check)).toContainEqual(["SS4", "Tube EUH · Ø 125", null, 20, null, null, "absent_takeoff"]);
    expect(view(check)).toContainEqual(["SS4", "Chute EUH PVC Ø125", 30, null, null, null, "unmatched"]);
    expect(check.postes.find(({ itemId }) => itemId === ambiguous)).toMatchObject({ auto: null, chosen: keyOf("Tube EUH", 100),
      corrected: true });
  });

  it("links a level only when its code is the same, and lets the estimator link another", () => {
    const takeoff = [retained("Chute EUH PVC Ø100", "ml", 50, at("R-3"))];
    const unlinked = buildModelCheck(MODEL, takeoff, settings());

    expect(unlinked.locations).toEqual([{ location: at("R-3"), auto: null, chosen: null, corrected: false }]);
    expect(view(unlinked)).toContainEqual(["R-3", "Tube EUH · Ø 100", 50, null, null, null, "absent_model"]);

    const ss3 = unlinked.levels.find(({ level }) => level === "SS3")!.key;
    const linked = buildModelCheck(MODEL, takeoff, settings({ levelLinks: { [at("R-3").key]: ss3 } }));
    expect(view(linked)).toContainEqual(["SS3", "Tube EUH · Ø 100", 50, 50, 0, 0, "ok"]);
  });

  it("leaves a level the model holds for several tranches unlinked unless the building names one", () => {
    const model = readModelCsv("niveau;tranche;categorie;reseau;diametre_mm;nombre;longueur_etage_m\nSS4;A;Tube;EUH;100;1;10\n"
      + "SS4;B;Tube;EUH;100;1;30\n").rows;
    const check = buildModelCheck(model, [retained("Chute EUH PVC Ø100", "ml", 12, at("SS4", "A")),
      retained("Chute EUH PVC Ø100", "ml", 3, at("SS4"))], settings({ excludedNetworks: new Set() }));

    expect(check.locations.map(({ location, chosen }) => [location.label, chosen])).toEqual([["A · SS4", "A|SS4"], ["SS4", null]]);
    expect(view(check)).toEqual([
      ["A · SS4", "Tube EUH · Ø 100", 12, 10, 2, 20, "gap"],
      ["B · SS4", "Tube EUH · Ø 100", null, 30, null, null, "absent_takeoff"],
      ["SS4", "Tube EUH · Ø 100", 3, null, null, null, "absent_model"],
    ]);
  });

  it("keeps two free levels that differ by a sign apart, each location linked to its own label", () => {
    const model = readModelCsv("niveau;tranche;categorie;reseau;diametre_mm;nombre;longueur_etage_m\nL01.A;;Tube;EUH;100;1;10\n"
      + "L01/A;;Tube;EUH;100;1;20\n").rows;
    const check = buildModelCheck(model, [retained("Chute EUH PVC Ø100", "ml", 30, at("L01.A"))], settings({ excludedNetworks: new Set() }));

    expect(check.levels.map(({ level }) => level).sort()).toEqual(["L01.A", "L01/A"]);
    expect(check.locations.map(({ chosen }) => chosen)).toEqual(["|L01.A"]);
    expect(view(check)).toEqual([
      ["L01.A", "Tube EUH · Ø 100", 30, 10, 20, 200, "gap"],
      ["L01/A", "Tube EUH · Ø 100", null, 20, null, null, "absent_takeoff"],
    ]);
  });

  it("adds every level together when asked, a quantity without location included", () => {
    const takeoff = [...TAKEOFF, retained("Chute EUH PVC Ø100", "ml", 8, null)];
    const check = buildModelCheck(MODEL, takeoff, settings({ byLevel: false }));

    expect(view(check)).toContainEqual(["Tous niveaux", "Tube EUH · Ø 100", 120, 119.3, 0.7, 0.6, "ok"]);
  });

  it("compares the threshold with the exact gap, the rounded one only shown", () => {
    const model = readModelCsv("niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m\n"
      + "RDC;oui;Tube EU;100;4;10000\n").rows;
    const beyond = buildModelCheck(model, [retained("Chute EU PVC Ø100", "ml", 11004, at("RDC"))], settings());
    expect(view(beyond)).toEqual([["RDC", "Tube EU · Ø 100", 11004, 10000, 1004, 10, "gap"]]);
    const strict = buildModelCheck(model, [retained("Chute EU PVC Ø100", "ml", 10004, at("RDC"))], settings({ threshold: 0 }));
    expect(view(strict)).toEqual([["RDC", "Tube EU · Ø 100", 10004, 10000, 4, 0, "gap"]]);
    const within = buildModelCheck(model, [retained("Chute EU PVC Ø100", "ml", 11000, at("RDC"))], settings());
    expect(view(within)[0].at(-1)).toBe("ok");
  });

  it("compares a count with the model's number of elements when the postes count", () => {
    const model = readModelCsv("niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m\n"
      + "RDC;oui;Siphon EU;50;4;\n").rows;
    const check = buildModelCheck(model, [retained("Siphon de sol EU Ø50", "u", 5, at("RDC"))], settings());

    expect(view(check)).toEqual([["RDC", "Siphon EU · Ø 50", 5, 4, 1, 25, "gap"]]);
    expect(check.rows[0].unit).toBe("u");
  });

  it("shows a gap against a fully excluded DN only when a retained quantity is positive", () => {
    const model = readModelCsv("niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m\n"
      + "SS1;oui;Tube EF;54;;0\n").rows;
    const scoped = settings({ modelZeroIsMeasurement: true });
    expect(buildModelCheck(model, [], scoped).rows).toEqual([]);
    const check = buildModelCheck(model, [retained("Tube EF Ø54", "ml", 8, at("SS1"))], scoped);
    expect(view(check)).toEqual([["SS1", "Tube EF · Ø 54", 8, 0, 8, null, "gap"]]);
  });

  // A tube row without its length: the model's total is partial, never an agreement, nor an absence from the model.
  it("says a model total partial when rows lack the value compared, never within the threshold", () => {
    const heading = "niveau;perimetre;categorie_ou_reseau;diametre_ou_epaisseur_mm;nombre;longueur_etage_m\n";
    const partial = readModelCsv(`${heading}RDC;oui;Tube EU;100;4;10\nRDC;oui;Tube EU;100;6;\n`).rows;
    const check = buildModelCheck(partial, [retained("Chute EU PVC Ø100", "ml", 10, at("RDC"))], settings());
    expect(view(check)).toEqual([["RDC", "Tube EU · Ø 100", 10, 10, 0, 0, "model_partial"]]);
    expect(check.rows[0].modelMissing).toBe(1);

    const empty = readModelCsv(`${heading}RDC;oui;Tube EU;100;6;\n`).rows;
    const unknown = buildModelCheck(empty, [retained("Chute EU PVC Ø100", "ml", 10, at("RDC"))], settings());
    expect(view(unknown)).toEqual([["RDC", "Tube EU · Ø 100", 10, null, null, null, "model_partial"]]);

    // A count compared is not partial for a row without a length.
    const counted = buildModelCheck(readModelCsv(`${heading}RDC;oui;Siphon EU;50;4;\n`).rows,
      [retained("Siphon de sol EU Ø50", "u", 4, at("RDC"))], settings());
    expect(view(counted)).toEqual([["RDC", "Siphon EU · Ø 50", 4, 4, 0, 0, "ok"]]);
    expect(counted.rows[0].modelMissing).toBe(0);
  });
});

describe("export", () => {
  it("writes a CSV a spreadsheet opens as is, and text to paste, each level's note beside its rows", () => {
    const check = buildModelCheck(MODEL, TAKEOFF, settings());
    const rows = check.rows.filter(({ levelLabel }) => levelLabel === "SS3");
    const notes = { [rows[0].levelKey]: "tubes décalés entre plans et maquette" };

    expect(modelCheckCsv(rows, notes)).toBe("\uFEFFNiveau;Réseau et diamètre;Unité;Métré MergeOne;Maquette;Écart;Écart (%);Statut;"
      + "Postes MergeOne;Note du niveau\r\nSS3;Tube EUH · Ø 100;m;40;50;-10;-20;Écart au-delà du seuil;Chute EUH PVC Ø100;"
      + "tubes décalés entre plans et maquette\r\n");
    expect(modelCheckTsv(rows, notes).split("\n")[1]).toBe(
      "SS3\tTube EUH · Ø 100\tm\t40\t50\t-10\t-20\tÉcart au-delà du seuil\tChute EUH PVC Ø100\ttubes décalés entre plans et maquette");
  });

  it("pastes a text a spreadsheet would run as text, numbers and negative gaps as they are", () => {
    const check = buildModelCheck(MODEL, TAKEOFF, settings());
    const rows = check.rows.filter(({ levelLabel }) => levelLabel === "SS3").map((row) => ({ ...row, levelLabel: "=1+1" }));
    const pasted = modelCheckTsv(rows, { [rows[0].levelKey]: "@note\tsur deux\ncolonnes" }).split("\n")[1].split("\t");
    expect(pasted[0]).toBe("'=1+1");
    expect(pasted.slice(3, 7)).toEqual(["40", "50", "-10", "-20"]);
    expect(pasted.at(-1)).toBe("'@note sur deux colonnes");
  });

  it("writes texts as text and negative gaps as numbers in both formats", () => {
    const rows = buildModelCheck(MODEL, TAKEOFF, settings()).rows.filter(({ levelLabel }) => levelLabel === "SS3")
      .map((row) => ({ ...row, levelLabel: "\u200b-SS3" }));
    const line = ["'\u200b-SS3", "Tube EUH · Ø 100", "m", "40", "50", "-10", "-20", "Écart au-delà du seuil", "Chute EUH PVC Ø100", ""];
    expect(modelCheckCsv(rows, {}).split("\r\n")[1]).toBe(line.join(";"));
    expect(modelCheckTsv(rows, {}).split("\n")[1]).toBe(line.join("\t"));
  });
});

describe("A comparison across repeated model keys and levels", () => {
  it("reads a repeated model identity once, while summing every row at its own level", () => {
    const model = Array.from({ length: 128 }, (_, i) => ({
      ...MODEL[3], line: i + 2, level: "R+" + (i % 4 + 1), length: 0.5,
    }));
    const options = settings();
    const key = vi.spyOn(identities, "modelKeyOf");
    try {
      const excludedNetworks = defaultExcludedNetworks(model);
      const check = buildModelCheck(model, [], { ...options, excludedNetworks });
      expect(check.networks).toMatchObject([{ key: "EF", modelRows: 128 }]);
      expect(check.rows.map((row) => row.model)).toEqual([16, 16, 16, 16]);
      expect(key.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      key.mockRestore();
    }
  });

  it("retains the order of compound codes and ambiguous sizes, even when excluded", () => {
    const rows = ["Tube ZX-2", "Tuyau ZX-2", "Tube ZX-1", "Tube ZX-2", "Tube EF", "Tuyau EF"]
      .map((label, line) => ({ ...MODEL[0], line: line + 2, label, category: null, network: null, diameter: 20 }));
    const keys = rows.map(modelKeyOf);
    const networks = keys.flatMap(({ network }) => network ? [network] : []);
    const named = posteIdentityOf("Tube ZX-1, ZX-2 et ZX-1 Ø20", "m", networks);
    expect(named.networks.map((network) => network.key)).toEqual(["ZX-2", "ZX-1"]);
    const queries = [
      retained("Tube ZX-2 Ø20", "m", 1, at("SS4")),
      retained("Tube ZX-2-EST Ø20", "m", 1, at("SS4")),
      retained("Tube EF Ø20", "m", 1, at("SS4")),
      { ...retained("Tube Ø20", "m", 1, at("SS4")), sections: ["Réseau ZX-1"] },
    ];
    const check = buildModelCheck(rows, queries, settings({ excludedNetworks: new Set(["ZX-2"]) }));
    for (const q of queries) {
      const identity = posteIdentityOf(q.label, q.unit, networks, q.sections);
      expect(check.postes.find((p) => p.itemId === q.itemId)?.verdict).toEqual(matchPoste(identity, keys));
    }
    expect(check.postes.find((p) => p.itemId === queries[0].itemId)).toMatchObject({
      excluded: true, verdict: { status: "ambiguous", keys: [keys[0].key, keys[1].key] },
    });
  });

  it("keeps conflicting units across locations even when a later poste has the first unit", () => {
    const lines = [
      retained("Tube EUH Ø100", "m", 12, at("SS4")),
      retained("Pièces du réseau", "u", 1, at("SS3")),
      retained("Liaison supplémentaire", "ml", 2, at("SS4")),
    ];
    const posteLinks = Object.fromEntries(lines.map((p) => [p.itemId, keyOf("Tube EUH", 100)]));
    for (const order of [lines, [...lines].reverse()]) {
      const result = buildModelCheck([MODEL[0], MODEL[4]], order, settings({ posteLinks }));
      expect(result.rows.map((row) => row.status)).toEqual(["unit_mismatch", "unit_mismatch"]);
      expect(result.rows.every((row) => row.model === null && row.takeoff === null && row.gap === null)).toBe(true);
    }
  });
});

describe("A change of the comparison threshold", () => {
  it("uses the unrounded share at both sides of the limit and preserves all other verdicts", () => {
    const model = [{ ...MODEL[0], length: 10 }, { ...MODEL[4], length: 0 }, MODEL[1], { ...MODEL[1], length: null }];
    const quantities = [
      retained("Tube EUH Ø100", "ml", 11.004, at("SS4")),
      retained("Tube EUH Ø100", "ml", 1, at("SS3")),
      retained("Tube EUH Ø125", "ml", 20, at("SS4")),
    ];
    const options = settings({ modelZeroIsMeasurement: true });
    const check = buildModelCheck(model, quantities, options);
    const target = check.rows.find((row) => row.model === 10)!;
    expect(target).toMatchObject({ status: "gap", gapPercent: 10 });
    expect(check.rows.find((row) => row.model === 0)).toMatchObject({ status: "gap", gapPercent: null });
    expect(check.rows.some((row) => row.status === "model_partial")).toBe(true);
    for (const threshold of [0, 10.03, 10.05, 1000]) {
      const updated = reviseModelThreshold(check, threshold);
      expect(updated).toEqual(buildModelCheck(model, quantities, { ...options, threshold }));
      expect(updated.rows.find((row) => row.id === target.id)?.status).toBe(threshold > 10.04 ? "ok" : "gap");
      expect(updated.postes).toBe(check.postes);
      expect(updated.rows.filter((row) => row.id !== target.id).every((row) => check.rows.includes(row))).toBe(true);
      expect(reviseModelThreshold(updated, 10)).toEqual(check);
    }
    expect(target.status).toBe("gap");
  });
});
