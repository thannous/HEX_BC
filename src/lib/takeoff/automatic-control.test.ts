import { strictOpenAiSchema } from "@/lib/ai/access/openai-api";
import { describe, expect, it } from "vitest";
import { applyAutomaticControl, controlPrompt, controlForm } from "./automatic-control";
import { compareAutomaticPlans } from "./automatic-marks";
import { preparationMethod } from "./preparation-method";
import type { TakeoffExchange } from "./types";

const item = { designation: "Pompe P12", quantity: 37, unit: "u", evidence: "Local ouest", source_page: 1, confidence: 0.99 };
const exchange: TakeoffExchange = {
  items: [item], warnings: [],
  metadata: { level: "C", prompt_version: "test", file_type: "application/pdf", schema_version: "v1" },
};
const reading = { page: 1, id: 1, evidence: "Local est", quantity: 36, unit: "u" };
const pages = [{ page: 1, marks: [], issues: [{ kind: "omission" as const, evidence: "Vanne visible V1" }] }];

describe("Métré sans liste", () => {
  it("écarte une échelle de détail non validée au contrôle sans perdre la cote écrite du premier relevé", () => {
    const first = { ...exchange, items: [{ ...item, designation: "Tube", unit: "m", evidence: "Cote 37 m" }] };
    const form = controlForm(first, 1, ["combined"]);
    const check = (evidence: string) => form.decode({ p1: { marks: [], issues: [] },
      p1_i1: { measure: { quantity: 37, unit: "m" }, evidence } });
    const invalid = check("Mesuré sur le détail à l’échelle 1:2");
    expect(invalid.readings[0]).toMatchObject({ quantity: null, unit: null });
    const result = applyAutomaticControl(first, invalid, 1);
    expect(result.items[0].quantity).toBe(37);
    expect(result.items[0].confidence).toBeLessThan(0.8);
    expect(result.warnings[0].message).toContain("Échelle non vérifiée");
    expect(check("Cote 37 m sur tube 1/2 pouce").readings[0].quantity).toBe(37);
  });

  it.each(["mètre linéaire", "meter", "sqm"])("n'accepte pas un contrôle en « %s » à une échelle non vérifiée", (unit) => {
    const first = { ...exchange, items: [{ ...item, designation: "Tube", unit, evidence: "Cote 37" }] };
    const check = (evidence: string) => controlForm(first, 1, ["combined"]).decode({ p1: { marks: [], issues: [] },
      p1_i1: { measure: { quantity: 37, unit }, evidence } }).readings[0];
    expect(check("Mesuré sur le plan à 1/50")).toMatchObject({ quantity: null, unit: null });
    expect(check("Cote 37 écrite")).toMatchObject({ quantity: 37, unit });
  });

  it("préserve une demande antérieure et ne contourne pas une DPGF en attente", () => {
    const empty = { dpgf: { state: "none" as const }, ready: false, revision: 0, canWrite: true, current: null,
      canProposeFromPlans: false, planSets: [] };
    const previous = { kind: "automatic" as const, list_revision: 0 };
    const proposal = { ...empty, dpgf: { state: "usable" as const, filename: "Essai.csv" }, proposalDigest: "a".repeat(64) };
    expect(preparationMethod(proposal, undefined).needsConfirmation).toBe(true);
    const confirmed = preparationMethod(proposal, undefined).method;
    expect(confirmed?.proposal_digest).toBe(proposal.proposalDigest);
    expect(preparationMethod(proposal, confirmed).needsConfirmation).toBe(false);
    expect(preparationMethod({ ...proposal, proposalDigest: "b".repeat(64) }, confirmed).needsConfirmation).toBe(true);
    expect(preparationMethod(empty, undefined).automatic).toBe(true);
    expect(preparationMethod(empty, undefined, true).offered).toBe(false);
    expect(preparationMethod({ ...empty, revision: 1 }, previous)).toMatchObject({ automatic: false, needsConfirmation: true });
    for (const state of ["choose", "empty"] as const) {
      expect(preparationMethod({ ...empty, dpgf: { state } }, previous)).toMatchObject({ automatic: false, needsConfirmation: true });
    }
  });

  it("conserve le repère mais sépare les deux relevés et ne remplace aucune quantité", () => {
    const prompt = controlPrompt("RDC", exchange);
    expect(prompt).toContain("Pompe P12");
    expect(prompt).not.toContain("37");
    expect(prompt).not.toContain("Local ouest");
    const result = applyAutomaticControl(exchange, { pages, readings: [reading] }, 1);
    expect(result.items).toHaveLength(1);
    expect(result.items[0].quantity).toBe(37);
    expect(result.items[0].evidence).toContain("Contrôle indépendant 36 u");
    expect(result.items[0].confidence).toBeLessThan(0.8);
    expect(result.warnings.map(row => row.message)).toEqual([
      expect.stringContaining("Page 1 : Oubli possible"), expect.stringContaining("Relevé 37 u · Contrôle indépendant 36 u"),
    ]);
  });

  it("impose chaque page et chaque ouvrage sans exposer la quantité du premier relevé", () => {
    const pair = { ...exchange, items: [item, { ...item, source_page: 2 }] };
    const form = controlForm(pair, 2);
    expect(strictOpenAiSchema(form.schema)).toMatchObject({
      required: ["p1", "p2", "p1_i1", "p2_i2"], additionalProperties: false,
    });
    const page = { issues: [], marks: [] };
    const count = { measure: { quantity: 36, unit: "u" }, evidence: "Local B" };
    const reply = { p1: page, p2: page, p1_i1: count, p2_i2: { measure: null, evidence: "Masqué" } };
    expect(form.schema.safeParse({ ...reply, p2: undefined }).success).toBe(false);
    expect(form.schema.safeParse({ ...reply, p1_i1: undefined }).success).toBe(false);
    expect(form.schema.safeParse({ ...reply, p1_i2: count }).success).toBe(false);
    expect(form.schema.safeParse({ ...reply, p1_i1: { ...count, measure: { unit: "u" } } }).success).toBe(false);
    expect(form.decode(reply).readings[1]).toEqual({ page: 2, id: 2, quantity: null, unit: null, evidence: "Masqué" });
    const controlled = applyAutomaticControl(pair, form.decode(reply), 2);
    expect(controlled.items.map(row => row.quantity)).toEqual([37, 37]);
    expect(controlled.items[1].confidence).toBeLessThan(0.8);
    expect(controlled.warnings[1].message).toContain("non vérifiable");
  });

  it("isole un contrôle inexploitable sans changer le schéma fournisseur ni la mesure des autres lignes", () => {
    const pair = { ...exchange, items: [item, { ...item, source_page: 2 }] };
    const form = controlForm(pair, 2);
    expect(strictOpenAiSchema(form.partialSchema)).toEqual(strictOpenAiSchema(form.schema));
    const page = { issues: [], marks: [] };
    const valid = { measure: { quantity: 37, unit: "u" }, evidence: "Repère P12" };
    const partial = { p1: page, p2: page, p2_i2: valid };
    for (const value of [partial, { ...partial, p1_i1: { measure: { quantity: 0 }, evidence: "" } }]) {
      const saved = form.partialSchema.parse(value);
      expect(form.partialSchema.parse(saved)).toEqual(saved);
      const checked = form.decode(saved);
      expect(checked.readings[0]).toMatchObject({ id: 1, page: 1, quantity: null, unit: null });
      expect(checked.readings[1]).toMatchObject({ id: 2, page: 2, quantity: 37, evidence: valid.evidence });
      const result = applyAutomaticControl(pair, checked, 2);
      expect(result.items.map(row => row.quantity)).toEqual([37, 37]);
      expect(result.items.map(row => row.confidence)).toEqual([0.79, 0.99]);
    }
    const single = controlForm(exchange, 1);
    expect(single.decode(single.partialSchema.parse({ p1: page })).readings[0].quantity).toBeNull();
    for (const bad of [{}, { ...partial, p3_i1: valid }, { ...partial, p1: undefined },
      { ...partial, p1: { ...page, issues: "illisible" } }]) {
      expect(form.partialSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("refuse une couverture incomplète ou un contrôle dupliqué", () => {
    expect(() => applyAutomaticControl(exchange, { pages, readings: [reading] }, 2)).toThrow();
    expect(() => applyAutomaticControl(exchange, { pages, readings: [reading, reading] }, 1)).toThrow();
    expect(() => applyAutomaticControl(exchange, { pages, readings: [{ ...reading, page: 2 }] }, 1)).toThrow();
  });

  it("conserve les deux preuves d’un éventuel doublon avant le regroupement des lignes", () => {
    const result = applyAutomaticControl({ ...exchange, items: [item, { ...item, quantity: 7, evidence: "Salle B" }] },
      { pages, readings: [reading, { ...reading, id: 2, quantity: 7 }] }, 1);
    expect(result.warnings.some(row => /Double comptage.*37 u.*Local ouest.*7 u.*Salle B/.test(row.message))).toBe(true);
  });

  it("rapproche les repères d’une même demande, sans additionner les références", () => {
    const plan = (file: string, reference: boolean, dn: number, request = "A") => ({ fileId: file, file, request, pages: [
      { page: 3, reference, marks: [{ tag: "P12", dn, quantity: 2, unit: "u", evidence: "Liaison" }] },
    ] });
    const first = plan("Local", false, 40);
    expect(compareAutomaticPlans([first, plan("Schéma", true, 40)])).toEqual([]);
    expect(compareAutomaticPlans([first, plan("Ancienne version", true, 60, "B")])).toEqual([]);
    const [homonyms] = compareAutomaticPlans([first, { ...first, fileId: "second" }]);
    expect(homonyms.reasons).toEqual(["Double comptage possible"]);
    expect(new Set(homonyms.sources).size).toBe(2);
    const [mismatch] = compareAutomaticPlans([first, plan("Schéma", true, 32), plan("Niveau", false, 40)]);
    expect(mismatch.reasons).toEqual(["Double comptage possible", "DN différents"]);
    expect(mismatch.sources[1]).toContain("Schéma · p. 3 · référence sans cumul");
  });
});
