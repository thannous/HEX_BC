import { describe, expect, it } from "vitest";
import { drawingPageKind } from "./drawing-view";
import { fragmentViews, guardDrawingQuantities, hasLocatedDrawingCheck, viewInstructions } from "./drawing-reading";
import { compareItemViews } from "./drawing-comparison";
import { confirmedPreparationFixture } from "./preparation.test-utils";
import { normalizeTakeoffExchange } from "./exchange-normalization";
import type { TakeoffExchange } from "./types";

describe("méthodes de lecture", () => {
  it("retrouve le document et la page d'origine dans une sélection découpée", () => {
    const prep = confirmedPreparationFixture();
    prep.preparation.sources = ["a", "b"].map((id, i) => ({ ...prep.preparation.sources[0], document_id: id,
      kind: "plan", active: true, drawing_view: i ? { kind: "coupe" } : { kind: "mixte", pages: [{ page: 7, kind: "synoptique" }] } }));
    const views = fragmentViews({ bytes: new ArrayBuffer(0), mimeType: "application/pdf", fileName: "Extrait.pdf", preparationSnapshot: prep,
      sourceDocumentsByPage: ["a", "a", "b"].map(plan_file_id => ({ kind: "plan_file", plan_file_id })),
      sourcePageNumbersByPage: [3, 7, 1] }, { index: 1, startPage: 2, endPage: 3 });
    expect(views).toEqual(["synoptique", "coupe"]);
    expect(viewInstructions(views)).toContain("Pages 1 du fragment · Synoptique");
    expect(viewInstructions(views)).toContain("Pages 2 du fragment · Plan de coupe");
    const plan = { document_name: "Plan RDC.pdf", page_triage: { accepted: true, pages: [{ page: 1, type: "schema", proposal: "keep" }] } };
    expect(drawingPageKind(plan, 1)).toBe("synoptique");
    expect(drawingPageKind({ ...plan, drawing_view: { kind: "coupe", manual: true } }, 1)).toBe("coupe");
  });

  it("conserve un seul comptage, réindexe ses alertes et écarte les longueurs du schéma et les pages inconnues", () => {
    const item = { designation: "Vanne", quantity: 1, unit: "u", source_page: 1, confidence: 0.9, evidence: "V01 EFS" };
    const exchange: TakeoffExchange = { items: [item, { ...item, source_page: 2 }, { ...item, source_page: 3, quantity: 53, unit: "m" },
      { ...item, source_page: undefined }], warnings: [{ severity: "warning", code: "LOW_TEXT_QUALITY", message: "flou", item_index: 1 }],
      confidence: 0.9, metadata: { level: "C", file_type: "application/pdf", prompt_version: "v1", schema_version: "v1" } };
    const reference = guardDrawingQuantities(exchange, ["reference", "implantation", "coupe"]);
    expect(reference.items).toEqual([exchange.items[1]]);
    expect(reference.warnings[1].message).toContain("Référence uniquement");
    const guarded = guardDrawingQuantities(exchange, ["synoptique", "implantation", "coupe"]);
    expect(guarded.items).toEqual([exchange.items[1]]);
    const chunk = { index: 1, startPage: 5, endPage: 7 };
    expect(hasLocatedDrawingCheck(guarded, ["synoptique", "implantation", "coupe"], chunk)).toBe(true);
    expect(hasLocatedDrawingCheck(guarded, ["implantation", "coupe", "implantation"], chunk)).toBe(false);
    const invalid = guardDrawingQuantities({ ...exchange, items: [{ ...item, source_page: 99 }] }, ["synoptique"]);
    expect(hasLocatedDrawingCheck(invalid, ["synoptique"], chunk)).toBe(false);
    expect(guarded.warnings[0].item_index).toBe(0);
    expect(guarded.warnings[1].message).toContain("Page 1 : Synoptique");
    expect(guarded.warnings[2].message).not.toContain("53");
    expect(guarded.warnings[3].message).toContain("Page à préciser");
    expect(guardDrawingQuantities(exchange, [undefined])).toBe(exchange);
  });

  it("garde les repères et les cotes écrites sans mesurer à une échelle simplement repérée", () => {
    const pipe = { designation: "Tube", unit: "ml", quantity: 2.5, source_page: 1, confidence: 0.9, evidence: "Mesuré au 1/25" };
    const counted = { ...pipe, designation: "Pompe", quantity: 1, unit: "u", evidence: "P01 sur le plan au 1/25 et en coupe" };
    const written = { ...pipe, evidence: "Cote verticale 2,50 m, coupe A" };
    const exchange: TakeoffExchange = { items: [pipe, counted, { ...pipe, unit: "m²", evidence: "Surface au 1 : 25" }, written],
      warnings: [], confidence: 0.9, metadata: { level: "C", file_type: "application/pdf", prompt_version: "v1", schema_version: "v1" } };
    const result = guardDrawingQuantities(exchange, ["combined"]);
    expect(result.items).toEqual([counted, written]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0].message).toContain("échelle non vérifiée");
    expect(hasLocatedDrawingCheck(result, ["combined"], { index: 0, startPage: 1, endPage: 1 })).toBe(true);
  });

  // The reader's unit is free text: whatever the conversion after the guard stores as a length or an area, the guard holds.
  it.each([
    "ml", "m", "mètre", "mètres", "mètre linéaire", "mètres linéaires", "m linéaire", "meter", "linear meter", "linear meters", "centimètres",
    "ft", "in", "mm", "cm", "m²", "mètre carré", "mètres carrés", "sqm", "sq m", "square meters", "ha",
  ])("envoie au contrôle « %s » mesuré à une échelle non vérifiée et garde sa cote écrite", (unit) => {
    const measured = { designation: "Tube fictif", unit, quantity: 12, source_page: 1, confidence: 0.9, evidence: "Mesuré à 1/50 sur le plan" };
    const written = { ...measured, evidence: "Cote écrite 12, coupe A" };
    const result = guardDrawingQuantities({ items: [measured, written], warnings: [], confidence: 0.9,
      metadata: { level: "C", file_type: "application/pdf", prompt_version: "v1", schema_version: "v1" } }, ["combined"]);
    expect(result.items).toEqual([written]);
    expect(result.warnings).toEqual([expect.objectContaining({ code: "QUANTITE_A_VERIFIER", message: expect.stringContaining("échelle non vérifiée") })]);
  });

  it.each(["u", "pièces", "ens", "forfait", "kg", "heures"])("garde « %s », qui ne se mesure pas à l'échelle", (unit) => {
    const exchange: TakeoffExchange = { items: [{ designation: "Pompe fictive", unit, quantity: 2, source_page: 1, confidence: 0.9,
      evidence: "P01 sur le plan au 1/50" }], warnings: [], confidence: 0.9,
    metadata: { level: "C", file_type: "application/pdf", prompt_version: "v1", schema_version: "v1" } };
    expect(guardDrawingQuantities(exchange, ["combined"]).items).toEqual(exchange.items);
  });

  it.each([["linear meters", "ml"], ["m linéaires", "ml"], ["square meters", "m2"], ["centimètres", "cm"], ["mm", "mm"], ["mètres", "m"], ["ft", "ft"]])(
    "enregistre « %s » en « %s »", (unit, stored) => {
      const exchange: TakeoffExchange = { items: [{ designation: "Tube fictif", unit, quantity: 12, source_page: 1, confidence: 0.9,
        evidence: "Cote écrite 12" }], warnings: [], confidence: 0.9,
      metadata: { level: "C", file_type: "application/pdf", prompt_version: "v1", schema_version: "v1" } };
      const { itemsForInsert } = normalizeTakeoffExchange({ exchange, fileName: "plan-fictif.pdf", parseWarnings: [], sourceFileName: "plan-fictif.pdf" } as never);
      expect(itemsForInsert.map((item) => [item.quantity, item.unit])).toEqual([[12, stored]]);
    });

  it("signale deux lectures incompatibles du poste, sans comparer des longueurs à des comptages", () => {
    const plan = { planName: "Plan RDC.pdf", answer: { outcome: "measured" as const, candidate: null, reasonCode: null,
      quantity: { quantity: 2, unit: "u" }, observations: [{ page: 3, quantity: 2, unit: "u", evidence: "DN40", role: "contribution" as const }] } };
    const control = { planName: "Feuille A.pdf", answer: { outcome: "uncertain" as const, candidate: { quantity: 3, unit: "pcs" },
      quantity: null, reasonCode: "SCHEMATIC_REFERENCE", observations: [{ page: 2, quantity: 3, unit: "pcs", evidence: "DN 50", role: "candidate" as const }] } };
    const check = compareItemViews([plan, control]);
    expect(check?.differences).toEqual(["DN différents", "Comptages différents"]);
    const contextual = compareItemViews([plan, { ...control, answer: { ...control.answer,
      drawingPages: [{ page: 2, kind: "reference" }] } }]);
    expect(contextual?.differences).toEqual(check?.differences);
    expect(contextual?.evidence[1]).toContain("Référence uniquement");
    expect(check?.evidence[1]).toContain("Feuille A.pdf · p. 2 · 3 pcs · DN 50");
    expect(compareItemViews([plan, plan])).toBeNull();
    const mixed = compareItemViews([{ planName: "A.pdf", answer: { ...plan.answer,
      drawingPages: [{ page: 2, kind: "synoptique" }, { page: 3, kind: "implantation" }],
      observations: [...plan.answer.observations, { ...control.answer.observations[0], role: "alternative" }] } }]);
    expect(mixed?.differences).toEqual(["DN différents", "Comptages différents"]);
    expect(mixed?.evidence[1]).toContain("A.pdf · p. 2 · 3 pcs · DN 50");
    const observed = compareItemViews([{ planName: "A.pdf", answer: { ...plan.answer,
      drawingPages: [{ page: 2, kind: "synoptique", observed: true }, { page: 3, kind: "implantation", observed: true }] } }]);
    expect(observed?.differences ?? []).toEqual([]);
    const unobserved = compareItemViews([{ planName: "A.pdf", answer: { ...plan.answer,
      drawingPages: [{ page: 2, kind: "synoptique" }, { page: 3, kind: "implantation", observed: true }] } }]);
    expect(unobserved?.differences).toEqual(["Poste repéré sur une seule vue"]);
    control.answer.candidate.unit = "m";
    expect(compareItemViews([plan, control])?.differences).toEqual(["DN différents"]);
    expect(compareItemViews([plan, { ...control, answer: { ...control.answer, uncertainty: { planUnavailable: true, partial: true, reasons: [] } } }])).toBeNull();
  });
});
