import { describe, expect, it } from "vitest";

import { capitalTerms, labelTokens, ownCitedTerms, quotedTerms } from "./cited-terms";
import * as labels from "./count-mark-labels";

// Fictional evidences, as a poste reading writes them.
describe("what an evidence cites", () => {
  it("is the server locator's own reading: count-mark-labels re-exports these helpers unchanged", () => {
    expect(labels.quotedTerms).toBe(quotedTerms);
    expect(labels.capitalTerms).toBe(capitalTerms);
    expect(labels.labelTokens).toBe(labelTokens);
  });

  it("reads the quotes first, else the capital words, never the poste's own label", () => {
    expect(ownCitedTerms("En haut à gauche, « SEPARATEUR EU GRAISSE » relié au réseau")).toEqual(["SEPARATEUR EU GRAISSE"]);
    expect(ownCitedTerms("Le schéma type H indique un LAVABO et un LM.")).toEqual(["LAVABO", "LM"]);
    expect(ownCitedTerms("Schéma TYPE E : alimentation DN 20 en PER, ET retour EF.")).toEqual([]);
    expect(ownCitedTerms("Quatre appareils comptés sur le schéma fictif")).toEqual([]);
  });

  it("drops a long quote the page does not hold, the capital words standing in", () => {
    const evidence = "Le cartouche dit « Bac à graisse enterré sous la voirie côté cour » et SEPARATEUR";
    expect(ownCitedTerms(evidence)).toEqual(["Bac à graisse enterré sous la voirie côté cour"]);
    expect(ownCitedTerms(evidence, () => false)).toEqual(["SEPARATEUR"]);
    // A short quote stays, held or not: a quote the plan does not hold locates nothing.
    expect(ownCitedTerms("« WC » près du LAVABO", () => false)).toEqual(["WC"]);
  });

  it("gives the server's cited terms unchanged, its fallback on the poste's label included", () => {
    expect(labels.citedTerms("« WC » près du LAVABO", "WC suspendu (fictif)")).toEqual({ terms: ["WC"], fallback: false });
    expect(labels.citedTerms("Quatre appareils comptés", "WC suspendu (fictif)").fallback).toBe(true);
  });
});
