import { describe, expect, it } from "vitest";

import {
  PlanReadingReference, planReadingObjective, planReadingPreparation, planReadingReferenceSources, planReadingReservationReach,
  planReadingReservations, planReadingRole,
} from "@/lib/takeoff/plan-reading-inputs";
import { takeoffPreparationSourceSchema, type TakeoffPreparationUnknown } from "@/lib/takeoff/preparation";
import { confirmedPreparationFixture } from "@/lib/takeoff/preparation.test-utils";

const source = (id: string, kind: "plan" | "dpgf" | "cctp" | "other", active = true) => takeoffPreparationSourceSchema.parse({
  document_id: id, document_name: `${id}.pdf`, kind, revision: "A", source_version: `${id}-a`, pages: [], active, confirmed: true });
const SOURCES = [source("plan", "plan"), source("cctp", "cctp"), source("dpgf", "dpgf"), source("annexe", "other"),
  source("dpgf-ecartee", "dpgf", false)];

describe("the rule of what a reading of plans receives (M653-02)", () => {
  it("attaches the active CCTP of a preparation beside its plans, whatever else it checked", () => {
    const references = planReadingReferenceSources([...SOURCES, source("cctp-ecarte", "cctp", false)]);
    expect(references.map(({ document_id }) => document_id)).toEqual(["cctp"]);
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

  // The screen of the preparation says it under each reservation from this function, so both read one rule.
  it("says of each reservation whether a reading is told it, and why not", () => {
    const reach = (id: string, piece: string | null) => planReadingReservationReach(SOURCES, { id, source_document_id: piece });
    expect([reach("membre", null), reach("du-plan", "plan"), reach("du-cctp", "cctp"), reach("source_revision:plan", null),
      reach("de-la-dpgf", "dpgf"), reach("de-l-annexe", "annexe"), reach("de-la-dpgf-ecartee", "dpgf-ecartee"),
      reach("source_revision:dpgf", null), reach("d-une-piece-retiree", "piece-retiree"), reach("source_revision:retiree", null)])
      .toEqual(["told", "told", "told", "told", "piece_not_read", "piece_not_read", "piece_not_read", "piece_not_read",
        "piece_missing", "piece_missing"]);
  });

  it("tells no reservation of an identifier one of whose sources no reading receives", () => {
    const twice = [source("double", "plan"), source("double", "dpgf")];
    const unknown: TakeoffPreparationUnknown = { id: "du-double", question: "Hauteur ?", impact: "reservation", status: "answered",
      answer: "2,50 m", responsible: null, source_document_id: "double", page: null };
    expect(planReadingReservationReach(twice, unknown)).toBe("piece_not_read");
    expect(planReadingReservationReach([...twice].reverse(), unknown)).toBe("piece_not_read");
    expect(planReadingReservations({ sources: twice, unknowns: [unknown] })).toEqual([]);
  });

  it("asks a reading the plans' quantities where the member chose to compare with the DPGF, and points it at no piece", () => {
    const alone = planReadingObjective("compare_dpgf");
    expect(alone.objective).toBe("read_plan_quantities");
    const combined = planReadingObjective(["extract_quantities", "compare_dpgf", "count"]);
    expect(combined.objective).toEqual(["extract_quantities", "read_plan_quantities", "count"]);
    expect(combined.instructions).toHaveLength(3);
    // No instruction names the DPGF, nor sends the reading to a piece or a document for a quantity.
    expect(JSON.stringify([alone, combined])).not.toMatch(/dpgf|pièce|document/iu);
    expect(planReadingObjective(null)).toEqual({ objective: null, instructions: [] });
  });

  // An objective chosen alone is told by its key, as before this rule; the rule adds an instruction only to the two
  // objectives whose meaning it changes.
  it("adds an instruction to an objective chosen alone only where the rule changes what it means", () => {
    for (const objective of ["measure_all", "count", "measure_length", "measure_area", "prepare_purchase", "estimate"] as const) {
      expect(planReadingObjective(objective)).toEqual({ objective, instructions: [] });
    }
    expect(planReadingObjective("extract_quantities").instructions).toHaveLength(1);
    expect(planReadingObjective("compare_dpgf").instructions).toHaveLength(1);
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
    // A calibration that names no piece is the member's own convention: it is kept.
    snapshot.preparation.conventions.calibration = { ...calibration, document_id: null };
    expect(planReadingPreparation(snapshot).conventions.calibration).toMatchObject({ document_id: null, reference_length: 5 });
  });
});
