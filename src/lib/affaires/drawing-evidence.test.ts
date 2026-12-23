import { describe, expect, it } from "vitest";
import { inspectDrawing, compareDrawings, readDrawingMark } from "./drawing-evidence";
import { getHeuristicAffaireDocumentClassification } from "./intake";

function drawing(fileName: string, ...texts: string[]) {
  return { documentId: fileName, fileName, extractedMetadata: inspectDrawing({
    fileName, pages: texts.map((text, index) => ({ page: index + 1, text, textTruncated: false })), pageCount: texts.length,
  }) };
}

describe("pré-analyse des vues", () => {
  it.each([["PLAN_IMPLANTATION_SS1.pdf", "implantation"], ["synoptique.pdf", "synoptique"],
    ["Schéma_de_principe.pdf", "synoptique"], ["Coupe A-A.pdf", "coupe"]])("classe %s même sans texte", (fileName, kind) => {
    expect(getHeuristicAffaireDocumentClassification({ fileName }).documentKind).toBe("plans");
    expect(drawing(fileName, "").extractedMetadata).toMatchObject({ drawingView: { kind }, drawingPartial: true });
  });

  it("distingue deux pages d'un PDF et respecte le choix du chiffreur", () => {
    const doc = drawing("extrait.pdf", "Plan d'implantation\nV-01 EFS DN50", "Schéma de principe\nV01 EFS DN 40");
    expect(doc.extractedMetadata.drawingView.kind).toBe("mixte");
    const result = compareDrawings([doc]);
    expect(result.applicable).toBe(true);
    expect(result.checks).toMatchObject([{ title: "V-01", state: "difference", message: "DN · 50 / 40",
      evidence: [{ page: 1, kind: "implantation" }, { page: 2, kind: "synoptique" }] }]);
    const manual = inspectDrawing({ fileName: "synoptique.pdf", manual: { manual: true, kind: "coupe" },
      pages: [{ text: "Synoptique", page: 1, textTruncated: false }], pageCount: 2 });
    expect(manual).toMatchObject({ drawingView: { manual: true, kind: "coupe" }, drawingPartial: true });
  });

  it("rapproche des preuves complémentaires sans multiplier les quantités ni inventer d'absence", () => {
    const layout = drawing("Plan RDC.pdf", "Vanne V-01 EFS\nVanne V-01 EFS\nP-02");
    const scheme = drawing("Synoptique.pdf", "V01 EFS DN 50");
    const section = drawing("Coupe.pdf", "V-01 DN 50");
    const { checks } = compareDrawings([layout, scheme, section]);
    expect(checks).toHaveLength(2);
    expect(checks[0]).toMatchObject({ state: "shared", title: "V-01" });
    expect(checks[0].evidence).toHaveLength(3);
    expect(checks[1]).toMatchObject({ state: "check", message: expect.stringContaining("Non repéré sur le synoptique") });
    expect(compareDrawings([scheme, drawing("Plan RDC.pdf", "")]).partial).toBe(true);
    expect(compareDrawings([layout, drawing("Plan R+1.pdf", "V01")]).applicable).toBe(false);
  });

  it("montre le réseau, le nombre et le raccordement contradictoires pour le même repère", () => {
    const { checks } = compareDrawings([drawing("Plan de niveau.pdf", "2 vannes V01 EFS vers P01"),
      drawing("Schéma.pdf", "Vanne V-01 ECS QTÉ 3 -> P-02")]);
    expect(checks[0]).toMatchObject({ state: "difference", message: "Réseau · EFS / ECS · Quantité · 2 / 3 · Raccordement · P01 / P02" });
    expect(readDrawingMark("Lot 12 DN 50 SS1")).toBeNull();
    expect(readDrawingMark("V01 V02 EFS")).toBeNull();
    expect(readDrawingMark("2 vannes EFS")).toMatchObject({ family: "VANNE", quantity: "2" });
    // « EUR » is pumped waste water, or the currency of a price.
    expect(readDrawingMark("Pompe EUR DN 50")).toMatchObject({ family: "POMPE", circuit: "EUR" });
    expect(readDrawingMark("Pompe DN 50 EUR")).toMatchObject({ circuit: "EUR" });
    expect(readDrawingMark("V01 Vanne DN 50, 45,00 EUR HT")?.circuit).toBeUndefined();
  });

  it("présente les DN de matériels non repérés comme rapprochement à contrôler", () => {
    const { checks } = compareDrawings([drawing("Plan de niveau.pdf", "Vanne EFS DN 40"),
      drawing("Schéma.pdf", "Vanne EFS DN 50")]);
    expect(checks).toMatchObject([{ state: "check", message: expect.stringContaining("DN · 40 / 50") }]);
  });

  it("ignore les preuves hors PDF, les noms ambigus et les identifiants de norme", () => {
    const result = inspectDrawing({ fileName: "coupe-feu.pdf", pageCount: 1, pages: [],
      notes: [{ page: 2, text: "V01 EFS" }, { page: 1, text: "ISO123 DN 20" }] });
    expect(result).toMatchObject({ drawingView: { kind: "autre" }, drawingNotes: [], drawingPartial: true });
  });
});
