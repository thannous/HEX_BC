import { describe, expect, it } from "vitest";

import {
  ITEM_TEMPLATE_AGENT_LIMITS, itemTemplateAgentList, itemTemplateAgentPage, itemTemplateAgentSummary, itemTemplatePreviewSummary,
  parseItemTemplateAgentRef, prepareItemTemplateLines,
} from "@/lib/assistant/item-template-contract";
import type { ItemListTemplatePreview } from "@/lib/takeoff/item-list-template-contracts";
import type { ItemTemplateDefinition, ItemTemplateLine } from "@/lib/takeoff/item-template";

// The agent's view of the item templates (TI-741). Ways it could mislead: a reference naming another template than the
// one listed, an answer too long for the model, an item dropped between two pages, a prepared item that lands in the
// wrong family, repeats a label or carries a field it was not given.
const OWN = "6c1e7a52-0c11-4b37-9d0f-0a6c2a1e0101";
const line = (id: string, label: string, extra: Partial<ItemTemplateLine> = {}): ItemTemplateLine => ({
  id, label, expectedUnit: "m", measurementBasis: null, qualifiers: {}, synonyms: [], ...extra,
});
const definition = (families: Array<{ title: string; lines: ItemTemplateLine[] }>): ItemTemplateDefinition => ({
  contract: 1, title: "Gabarit fictif", families: families.map((family, index) => ({ id: `f${index}`, ...family })),
});

describe("references of a template", () => {
  it("names the company's template by its key and a member's own by its identifier, and nothing else", () => {
    expect(parseItemTemplateAgentRef(" Entreprise:Plomberie ")).toEqual({ kind: "company", key: "plomberie" });
    expect(parseItemTemplateAgentRef(`personnel:${OWN.toUpperCase()}`)).toEqual({ kind: "personal", id: OWN });
    for (const value of ["entreprise:chauffage", "personnel:12", OWN, `personnel:${OWN} `.repeat(2), "plomberie"]) {
      expect(parseItemTemplateAgentRef(value)).toBeNull();
    }
  });
});

describe("a template read by page", () => {
  const many = definition([
    { title: "Eau froide", lines: Array.from({ length: 25 }, (_, index) => line(`ef-${index}`, `Tube EF ${index}`, {
      qualifiers: { network: "EF", diameter: `DN${index}` }, synonyms: ["EF", "Eau froide"] })) },
    { title: "Eau chaude", lines: Array.from({ length: 20 }, (_, index) => line(`ec-${index}`, `Tube EC ${index}`)) },
  ]);

  it("returns every item once, in order, page after page", () => {
    const seen: string[] = [];
    let offset: number | null = 0;
    while (offset !== null) {
      const page = itemTemplateAgentPage({ kind: "personal", id: OWN }, 3, many, offset);
      expect(page.postes.length).toBeLessThanOrEqual(ITEM_TEMPLATE_AGENT_LIMITS.linesPerPage);
      seen.push(...page.postes.map(({ designation }) => designation));
      offset = page.prochain_offset;
    }
    expect(seen).toEqual(many.families.flatMap((family) => family.lines.map(({ label }) => label)));
    expect(itemTemplateAgentPage({ kind: "personal", id: OWN }, 3, many, 0).postes[0]).toEqual({ famille: "Eau froide",
      designation: "Tube EF 0", unite: "m", base: null, discriminants: { reseau: "EF", diametre: "DN0" }, synonymes: ["EF", "Eau froide"] });
  });

  it("holds the answer within its characters, continuing where it stopped", () => {
    const long = definition([{ title: "Réseaux", lines: Array.from({ length: 20 }, (_, index) => line(`l-${index}`, `${"Canalisation ".repeat(30)}${index}`, {
      measurementBasis: "Longueur ".repeat(30), synonyms: Array.from({ length: 20 }, (_, n) => `Synonyme ${n} `.repeat(8)) })) }]);
    const first = itemTemplateAgentPage({ kind: "company", key: "plomberie" }, 1, long);
    expect(JSON.stringify(first).length).toBeLessThanOrEqual(ITEM_TEMPLATE_AGENT_LIMITS.characters);
    expect(first.postes.length).toBeGreaterThan(0);
    expect(first.prochain_offset).toBe(first.postes.length);
    expect(itemTemplateAgentPage({ kind: "company", key: "plomberie" }, 1, long, first.prochain_offset!).postes[0].designation)
      .toBe(`${"Canalisation ".repeat(30)}${first.postes.length}`.slice(0, ITEM_TEMPLATE_AGENT_LIMITS.labelChars));
  });

  it("lists the company's templates first, then the member's in title order, within its count and its characters", () => {
    const company = itemTemplateAgentSummary({ kind: "company", key: "plomberie" }, 4, definition([{ title: "Postes", lines: [] }]));
    const own = Array.from({ length: 40 }, (_, index) => itemTemplateAgentSummary({ kind: "personal", id: OWN.slice(0, -2) + String(index).padStart(2, "0") },
      1, { ...definition([{ title: "Postes", lines: [] }]), title: `${index % 2 ? "Zinc" : "Annexe"} ${"x".repeat(100)} ${index}` }));
    const listed = itemTemplateAgentList([company], own);
    expect(listed.gabarits[0]).toBe(company);
    expect(listed.gabarits.length + listed.autres).toBe(41);
    expect(listed.gabarits.length).toBeLessThanOrEqual(ITEM_TEMPLATE_AGENT_LIMITS.templates);
    expect(JSON.stringify(listed).length).toBeLessThanOrEqual(ITEM_TEMPLATE_AGENT_LIMITS.characters);
    const titles = listed.gabarits.slice(1).map(({ titre }) => titre);
    expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b, "fr")));
  });
});

describe("items prepared in the editor", () => {
  const two = definition([
    { title: "Eau froide", lines: [line("ef-1", "Tube cuivre DN 16")] },
    { title: "Évacuations", lines: [] },
  ]);
  let next = 0;
  const id = () => `n${++next}`;

  it("adds each item at the end of the family it names, without case or accents, with only the fields it was given", () => {
    const result = prepareItemTemplateLines(two, [
      { famille: "evacuations", designation: "Tube PVC 100", unite: "m", base: "Longueur développée",
        discriminants: { reseau: "EU", diametre: "100" }, synonymes: ["EU", "eu", "Eaux usées"] },
      { famille: "EAU FROIDE", designation: "Tube PER 16" },
    ], id);
    expect("definition" in result && result.definition.families).toEqual([
      { id: "f0", title: "Eau froide", lines: [line("ef-1", "Tube cuivre DN 16"),
        { id: expect.stringMatching(/^poste-n\d+$/), label: "Tube PER 16", expectedUnit: null, measurementBasis: null, qualifiers: {}, synonyms: [] }] },
      { id: "f1", title: "Évacuations", lines: [{ id: expect.stringMatching(/^poste-n\d+$/), label: "Tube PVC 100", expectedUnit: "m",
        measurementBasis: "Longueur développée", qualifiers: { network: "EU", diameter: "100" }, synonyms: ["EU", "Eaux usées"] }] },
    ]);
    expect("added" in result && result.added).toHaveLength(2);
  });

  it("reads and prepares an item's reference in the costing bible, as written", () => {
    const referenced = definition([{ title: "Réseaux", lines: [line("pvc-100", "Tube PVC 100", { reference: "K_TuyPVCDi_100" })] }]);
    expect(itemTemplateAgentPage({ kind: "personal", id: OWN }, 1, referenced).postes[0]).toEqual(expect.objectContaining({
      designation: "Tube PVC 100", reference: "K_TuyPVCDi_100" }));
    const result = prepareItemTemplateLines(referenced, [{ designation: "Raccord bride 250", unite: "u", reference: "Car.bri.250" }], id);
    expect("definition" in result && result.definition.families[0]!.lines[1]).toEqual(expect.objectContaining({
      label: "Raccord bride 250", reference: "Car.bri.250" }));
  });

  it("takes the only family when none is named, and asks for one when the template has several", () => {
    const single = definition([{ title: "Postes", lines: [] }]);
    expect("definition" in prepareItemTemplateLines(single, [{ designation: "Lavabo" }], id)).toBe(true);
    expect(prepareItemTemplateLines(two, [{ designation: "Lavabo" }], id)).toEqual({
      refusal: "Indiquez la famille de « Lavabo » : Eau froide, Évacuations." });
  });

  it("adds nothing when one item names an unknown family or repeats a label of its family", () => {
    expect(prepareItemTemplateLines(two, [{ famille: "Eau froide", designation: "Tube PER 20" }, { famille: "Gaz", designation: "Tube" }], id))
      .toEqual({ refusal: "Famille inconnue : « Gaz ». Familles du gabarit : Eau froide, Évacuations." });
    expect(prepareItemTemplateLines(two, [{ famille: "Eau froide", designation: "tube cuivre dn 16" }], id))
      .toEqual({ refusal: "« tube cuivre dn 16 » figure déjà dans la famille Eau froide." });
    expect(prepareItemTemplateLines(two, [{ famille: "Évacuations", designation: "Siphon" }, { famille: "Évacuations", designation: "Siphon" }], id))
      .toEqual({ refusal: "« Siphon » figure déjà dans la famille Évacuations." });
  });

  it("keeps a template within its 1 000 items", () => {
    const full = definition([{ title: "Postes", lines: Array.from({ length: 999 }, (_, index) => line(`p-${index}`, `Poste ${index}`)) }]);
    expect("definition" in prepareItemTemplateLines(full, [{ designation: "Dernier" }], id)).toBe(true);
    expect(prepareItemTemplateLines(full, [{ designation: "Dernier" }, { designation: "De trop" }], id))
      .toEqual({ refusal: "Un gabarit compte au plus 1 000 postes : rien n’a été ajouté." });
  });
});

it("summarizes a preview with its counts, never its review token", () => {
  const preview: ItemListTemplatePreview = { kind: "preview", review_token: "jeton-secret", expected_revision: 2,
    source: { kind: "personal", title: "Mon gabarit", version: 3 }, retained_count: 4,
    sections: [{ title: "Eau froide", lines: [{ label: "Tube", unit: "m", change: "added" }, { label: "Vanne", unit: "u", change: "unit_conflict", current_unit: "ens" }] },
      { title: "Eau chaude", lines: [{ label: "Tube EC", unit: "m", change: "retained" }] }] };
  const summary = itemTemplatePreviewSummary(preview);
  expect(summary).toEqual({ gabarit: { titre: "Mon gabarit", origine: "personnel", version: 3 }, postes_a_ajouter: 1,
    postes_de_l_affaire_conserves: 4, unites_conservees: 1, sections: [{ titre: "Eau froide", a_ajouter: 1 }, { titre: "Eau chaude", a_ajouter: 0 }],
    sections_non_citees: 0 });
  expect(JSON.stringify(summary)).not.toContain("jeton");
});
