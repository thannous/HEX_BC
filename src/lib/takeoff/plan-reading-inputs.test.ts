import { describe, expect, it } from "vitest";

import {
  PlanReadingReference, planReadingObjective, planReadingPreparation, planReadingReservations, planReadingRole, planReadingSources,
} from "@/lib/takeoff/plan-reading-inputs";
import { takeoffPreparationSourceSchema, type TakeoffPreparationUnknown } from "@/lib/takeoff/preparation";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";

const source = (id: string, kind: "plan" | "dpgf" | "cctp" | "other", active = true) => takeoffPreparationSourceSchema.parse({
  document_id: id, document_name: `${id}.pdf`, kind, revision: "A", source_version: `${id}-a`, pages: [], active, confirmed: true });
const SOURCES = [source("plan", "plan"), source("cctp", "cctp"), source("dpgf", "dpgf"), source("annexe", "other"),
  source("dpgf-ecartee", "dpgf", false)];

describe("the rule of what a reading of plans receives (M653-02)", () => {
  it("retains the active plans and CCTP of a preparation, whatever else it checked", () => {
    const retained = planReadingSources([...SOURCES, source("cctp-ecarte", "cctp", false)]);
    expect(retained.plans.map(({ document_id }) => document_id)).toEqual(["plan"]);
    expect(retained.references.map(({ document_id }) => document_id)).toEqual(["cctp"]);
  });

  // A kind added to the dossier later is received by no reading until this rule decides it.
  it("gives nothing of a kind of piece it does not know", async () => {
    expect(planReadingRole("devis")).toBeNull();
    await expect(PlanReadingReference.admit({ kind: "devis", documentId: "devis", name: "Devis.pdf", revision: null },
      { data: Buffer.from("%PDF-1.4"), mimeType: "application/pdf", provenance: "Pages du PDF joint." })).resolves.toBeNull();
  });

  it("tells a reading the reservations of a member or of a piece it receives, as their question, answer and status only", () => {
    const unknown = (id: string, piece: string | null): TakeoffPreparationUnknown => ({ id, question: `Question ${id} ?`, impact: "reservation",
      status: "answered", answer: `Réponse ${id}.`, responsible: "Camille Fictive", source_document_id: piece, page: 2 });
    const told = planReadingReservations({ sources: SOURCES, unknowns: [
      unknown("membre", null), unknown("du-plan", "plan"), unknown("du-cctp", "cctp"), unknown("source_revision:plan", null),
      // Raised from a piece no reading receives, retained or set aside, or from a piece the preparation no longer knows.
      unknown("de-la-dpgf", "dpgf"), unknown("de-l-annexe", "annexe"), unknown("de-la-dpgf-ecartee", "dpgf-ecartee"),
      unknown("d-une-piece-retiree", "piece-retiree"), unknown("source_revision:dpgf", null),
    ] });
    expect(told).toEqual(["membre", "du-plan", "du-cctp", "source_revision:plan"].map((id) => ({
      question: `Question ${id} ?`, answer: `Réponse ${id}.`, status: "answered" })));
  });

  it("asks a reading the plans' quantities where the member chose to compare with the DPGF, and what the plans print for documentary quantities", () => {
    expect(planReadingObjective("compare_dpgf")).toEqual({ objective: "read_plan_quantities",
      instructions: ["Relève sur les plans les quantités des ouvrages du périmètre, avec l’unité et la preuve propres à chaque ouvrage."] });
    const combined = planReadingObjective(["extract_quantities", "compare_dpgf", "count"]);
    expect(combined.objective).toEqual(["extract_quantities", "read_plan_quantities", "count"]);
    expect(combined.instructions[0]).toBe("Relève les quantités imprimées sur les plans (nomenclatures, tableaux, étiquettes) et conserve leur unité d’origine.");
    expect(JSON.stringify(combined)).not.toMatch(/dpgf|pièces? écrites?|document/iu);
    expect(planReadingObjective(null)).toEqual({ objective: null, instructions: [] });
  });

  it("serializes of a preparation the pieces a reading receives, and a calibration only on one of them", () => {
    const snapshot = confirmedPreparationFixture();
    snapshot.preparation.sources = SOURCES;
    const calibration = { page: 1, reference_length: 5, reference_unit: "m" as const, measured_span: 120, measured_span_unit: "pdf_points" as const };
    snapshot.preparation.conventions.calibration = { ...calibration, document_id: "plan" };
    const onPlan = planReadingPreparation(snapshot);
    expect(onPlan.sources.map(({ document_id }) => document_id)).toEqual(["plan", "cctp"]);
    expect(onPlan.conventions.calibration).toMatchObject({ document_id: "plan", reference_length: 5 });
    snapshot.preparation.conventions.calibration = { ...calibration, document_id: "dpgf" };
    expect(planReadingPreparation(snapshot).conventions.calibration).toBeNull();
  });
});
