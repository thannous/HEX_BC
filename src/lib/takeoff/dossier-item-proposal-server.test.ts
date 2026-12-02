import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { projectDossierPostes } from "./dossier-item-proposal-server";
import type { DossierModelItem } from "./dossier-item-proposal";

describe("postes proposés depuis les plans", () => {
  it("restitue les cinq étapes dans l’ordre et localise les repères dans les PDF d’origine", () => {
    const terminal: DossierModelItem = {
      stage: "terminals", label: "Cassette quatre voies", unit: "u", network: null, material: null, diameter: null, scope: "R+1",
      evidence: [{ page: 2, indication: "UI-3" }],
    };
    const [production, risers, metering, distribution] = [
      { ...terminal, stage: "technical_rooms", label: "CTA", evidence: [{ page: 1, indication: "CTA-1" }] },
      { ...terminal, stage: "risers", label: "Colonne primaire" },
      { ...terminal, stage: "metering", label: "Compteur d'énergie" },
      { ...terminal, stage: "floor_distribution", label: "Réseau de soufflage" },
    ] satisfies DossierModelItem[];
    const pages = [{ documentId: "plan-a", name: "Production.pdf", page: 4 }, { documentId: "plan-b", name: "R+1.pdf", page: 7 }];
    const output = projectDossierPostes([terminal, distribution, metering, risers, production,
      { ...terminal, label: "CASSETTE quatre voies", evidence: [{ page: 2, indication: "UI-4" }] },
      { ...terminal, label: "Hors des plans", evidence: [{ page: 3, indication: "REP-1" }] },
    ], pages);
    expect(output.map(({ label }) => label)).toEqual(["CTA", "Colonne primaire", "Compteur d'énergie",
      "Réseau de soufflage", "Cassette quatre voies"]);
    expect(output[0].evidence).toEqual([{ ...pages[0], indication: "CTA-1" }]);
    expect(output[4].evidence).toEqual([{ ...pages[1], indication: "UI-3" }, { ...pages[1], indication: "UI-4" }]);
  });
});
