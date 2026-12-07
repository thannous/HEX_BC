import { describe, expect, it } from "vitest";

import {
  PlanReadingReference, planReadingObjective, planReadingPreparation, planReadingReferenceNames, planReadingReferenceSources,
  planReadingReservationReach, planReadingReservations, planReadingRole, type PlanReadingReferenceContent,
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
  it("gives nothing of a kind of piece it does not know", () => {
    expect(planReadingRole("devis")).toBeNull();
    expect(PlanReadingReference.admit({ kind: "devis", documentId: "devis", name: "Devis.pdf", revision: null },
      { passages: ["Canalisations en PVC DN 40."] })).toBeNull();
  });

  const CCTP = { kind: "cctp", documentId: "cctp", name: "CCTP plomberie.pdf", revision: "B" };

  it("makes a CCTP's reference of its passages of prescription alone, as text, and counts the passages it withholds", () => {
    const admission = PlanReadingReference.admit(CCTP, { passages: [
      "3.2 Évacuations", "Canalisations en PVC DN 40, pose en apparent sur colliers.", "", "  ,,, ",
      "Prévoir 120 m de tube en vide sanitaire.", "Tube PVC DN 40;ml;120;12,50 €", "Pente de 2 % vers le collecteur.",
    ] });
    expect(admission?.withheld).toBe(2);
    expect(admission?.reference?.file.mimeType).toBe("text/plain");
    expect(Buffer.from(admission!.reference!.file.data, "base64").toString("utf8")).toBe(
      "Évacuations\nCanalisations en PVC DN 40, pose en apparent sur colliers.\nPente de 2 % vers le collecteur.");
    expect(admission?.reference).toMatchObject({ kind: "cctp", documentId: "cctp", name: "CCTP plomberie.pdf", revision: "B" });
  });

  it("makes no reference of a CCTP without readable text, nor of one whose every passage is withheld", () => {
    expect(PlanReadingReference.admit(CCTP, { passages: ["", "   ", "—"] }))
      .toEqual({ reference: null, without: "text", withheld: 0, unreadPages: 0 });
    expect(PlanReadingReference.admit(CCTP, { passages: ["Prévoir 120 m de tube.", "Forfait de raccordement."] }))
      .toEqual({ reference: null, without: "prescription", withheld: 2, unreadPages: 0 });
  });

  // A line of a PDF or of a text cut between a number and its unit: neither half says a quantity alone.
  it("withholds a passage that ends on a number when the next one read opens with a unit of quantity", () => {
    const admit = (passages: (string | null)[]) => {
      const admission = PlanReadingReference.admit(CCTP, { passages });
      return { withheld: admission?.withheld, text: admission?.reference && Buffer.from(admission.reference.file.data, "base64").toString("utf8") };
    };
    // An empty line between the two halves does not hide the cut.
    expect(admit(["Pose sur colliers.", "Tube cuivre Ø 22 x 35", "  ", "m en vide sanitaire."]))
      .toEqual({ withheld: 1, text: "Pose sur colliers.\nm en vide sanitaire." });
    expect(admit(["Pose sur colliers.", "Tube cuivre Ø 22 x 35", "Mise en œuvre brasée."]))
      .toEqual({ withheld: 0, text: "Pose sur colliers.\nTube cuivre Ø 22 x 35\nMise en œuvre brasée." });
    // What the reader did not read whole (null) may have opened with the unit: it is no passage, transmitted or withheld.
    expect(admit(["Pose sur colliers.", "Tube cuivre Ø 22 x 35", "  ", null, "Mise en œuvre brasée."]))
      .toEqual({ withheld: 1, text: "Pose sur colliers.\nMise en œuvre brasée." });
    expect(PlanReadingReference.admit(CCTP, { passages: [null, null] }))
      .toEqual({ reference: null, without: "text", withheld: 0, unreadPages: 0 });
  });

  // A line break between an allowance and its percentage: an empty line between them does not hide it, and a line not
  // read whole may hold the allowance's word.
  it("withholds a passage that prints a percentage when the last one read before it ends on an allowance or was not read whole", () => {
    const text = (passages: (string | null)[]) => {
      const admission = PlanReadingReference.admit(CCTP, { passages });
      return { withheld: admission?.withheld, text: admission?.reference && Buffer.from(admission.reference.file.data, "base64").toString("utf8") };
    };
    expect(text(["Pose sur colliers.", "Prévoir une surlongueur de", "  ", "10 % pour les coupes.", "Mise en œuvre brasée."]))
      .toEqual({ withheld: 2, text: "Pose sur colliers.\nMise en œuvre brasée." });
    expect(text(["Compter des chutes de", null, "5 % sur les tubes.", "Pente de 2 % vers le collecteur."]))
      .toEqual({ withheld: 1, text: "Compter des chutes de\nPente de 2 % vers le collecteur." });
    // A line not read whole may itself have ended on the allowance's word: the percentage after it is withheld.
    expect(text(["Pose sur colliers.", null, "  ", "10 % pour les coupes.", "Pente de 2 % vers le collecteur."]))
      .toEqual({ withheld: 1, text: "Pose sur colliers.\nPente de 2 % vers le collecteur." });
  });

  // TI-780: a line of a page the member did not retain is read beside the passages it meets, never sent nor counted.
  it("reads a line outside what the member retained only as the neighbour of the passages it meets", () => {
    const text = (passages: PlanReadingReferenceContent["passages"]) => {
      const admission = PlanReadingReference.admit(CCTP, { passages });
      return { withheld: admission?.withheld, unreadPages: admission?.unreadPages,
        text: admission?.reference && Buffer.from(admission.reference.file.data, "base64").toString("utf8") };
    };
    const cut = ["Pose sur colliers.", "Tube cuivre Ø 22 x 35"];
    expect(text([...cut, { outside: "m en vide sanitaire." }]))
      .toEqual({ withheld: 1, unreadPages: 0, text: "Pose sur colliers." });
    expect(text([...cut, { outside: "Mise en œuvre brasée." }]))
      .toEqual({ withheld: 0, unreadPages: 0, text: "Pose sur colliers.\nTube cuivre Ø 22 x 35" });
    // A page beyond that gives no line read whole: its continuation is unknown.
    expect(text([...cut, { outside: null }])).toEqual({ withheld: 1, unreadPages: 0, text: "Pose sur colliers." });
    // The edge of the document: nothing follows.
    expect(text([...cut, { outside: "" }, "m en vide sanitaire."]))
      .toEqual({ withheld: 0, unreadPages: 0, text: "Pose sur colliers.\nTube cuivre Ø 22 x 35\nm en vide sanitaire." });

    const allowance = ["10 % pour les coupes.", "Pose sur colliers."];
    expect(text([{ outside: "Prévoir une surlongueur de" }, ...allowance]))
      .toEqual({ withheld: 1, unreadPages: 0, text: "Pose sur colliers." });
    // A page before that gives no line read whole may have ended on the allowance's word: its percentage is withheld.
    // At an edge, nothing precedes. The allowance's own line is withheld either way.
    expect(text([{ outside: null }, ...allowance])).toEqual({ withheld: 1, unreadPages: 0, text: "Pose sur colliers." });
    expect(text(["Pose sur colliers.", { outside: "Mise en œuvre brasée." }, { outside: null }, ...allowance]))
      .toEqual({ withheld: 1, unreadPages: 0, text: "Pose sur colliers.\nPose sur colliers." });
    expect(text(["Prévoir une surlongueur de", { outside: null }, ...allowance]))
      .toEqual({ withheld: 2, unreadPages: 0, text: "Pose sur colliers." });
    expect(text(["Prévoir une surlongueur de", { outside: "" }, ...allowance]))
      .toEqual({ withheld: 1, unreadPages: 0, text: allowance.join("\n") });

    // Lines outside alone: no text to attach, nothing withheld.
    expect(PlanReadingReference.admit(CCTP, { passages: [{ outside: "Pose en apparent." }, { outside: null }] }))
      .toEqual({ reference: null, without: "text", withheld: 0, unreadPages: 0 });
  });

  // TI-785: a running header or footer stands between the two halves of a line a page break cut. The rule reads each
  // passage both beside it and past it: reading past it can only withhold more.
  it("reads a passage both beside running headers and footers and past them", () => {
    const text = (passages: PlanReadingReferenceContent["passages"]) => {
      const admission = PlanReadingReference.admit(CCTP, { passages });
      return { withheld: admission?.withheld, text: admission?.reference && Buffer.from(admission.reference.file.data, "base64").toString("utf8") };
    };
    const cut = ["Pose sur colliers.", "Tube cuivre Ø 22 x 35"];
    // Of a retained page, a running line is a passage, transmitted or withheld by the rule (« /20 ») and counted.
    expect(text([...cut, { running: "Page 4/20" }, { running: "Lot 12 - Plomberie" }, "m en vide sanitaire."]))
      .toEqual({ withheld: 2, text: "Pose sur colliers.\nLot 12 - Plomberie\nm en vide sanitaire." });
    expect(text([...cut, { running: "Page 4/20" }, { running: "Lot 12 - Plomberie" }, "Pose en apparent."]))
      .toEqual({ withheld: 1, text: "Pose sur colliers.\nTube cuivre Ø 22 x 35\nLot 12 - Plomberie\nPose en apparent." });
    // Of a page outside, a running line is only a neighbour; past it, a page with no other line read whole is unknown.
    expect(text([...cut, { outside: "Lot 12 - Plomberie", running: true }, { outside: "m en vide sanitaire." }]))
      .toEqual({ withheld: 1, text: "Pose sur colliers." });
    expect(text([...cut, { outside: "Lot 12 - Plomberie", running: true }, { outside: "Pose en apparent." }]))
      .toEqual({ withheld: 0, text: cut.join("\n") });
    expect(text([...cut, { outside: "Lot 12 - Plomberie", running: true }, { outside: null }]))
      .toEqual({ withheld: 1, text: "Pose sur colliers." });
    // Before a passage: the allowance's word past a footer outside and a header retained.
    expect(text([{ outside: "Prévoir une surlongueur de" }, { outside: "Page 4/20", running: true }, { running: "Lot 12 - Plomberie" },
      "10 % pour les coupes.", "Pose sur colliers."])).toEqual({ withheld: 1, text: "Lot 12 - Plomberie\nPose sur colliers." });

    // A line wrongly taken for a running line withholds, beside it, what it withholds as any line.
    expect(text([...cut, { running: "m en vide sanitaire." }, "Pose en apparent."]))
      .toEqual({ withheld: 1, text: "Pose sur colliers.\nm en vide sanitaire.\nPose en apparent." });
    expect(text([...cut, { outside: "m en vide sanitaire.", running: true }, { outside: "Pose en apparent." }]))
      .toEqual({ withheld: 1, text: "Pose sur colliers." });
    expect(text([{ outside: "Pose en apparent." }, { outside: "Prévoir une surlongueur de", running: true }, "10 % pour les coupes.",
      "Pose sur colliers."])).toEqual({ withheld: 1, text: "Pose sur colliers." });
  });

  it("names a reference to a reading by its piece's name only if the rule transmits that name whole", () => {
    const named = (name: string) => PlanReadingReference.admit({ ...CCTP, documentId: name, name },
      { passages: ["Canalisations en PVC DN 40."] })!.reference!;
    expect(planReadingReferenceNames([named("CCTP plomberie.pdf"), named("CCTP_Lot12_Plomberie_48_logements.pdf"),
      named("CCTP lot 12 plomberie.pdf"), named("CCTP forfait 4500 HT.pdf")]))
      .toEqual(["CCTP plomberie.pdf", "Pièce de référence 2", "CCTP lot 12 plomberie.pdf", "Pièce de référence 4"]);
    expect(planReadingReferenceNames(undefined)).toEqual([]);
    expect(() => planReadingReferenceNames([{ kind: "cctp", documentId: "cctp", name: "CCTP.pdf", revision: null,
      provenance: "", file: { data: "", mimeType: "text/plain" } } as unknown as PlanReadingReference])).toThrow();
  });

  it("tells a reservation raised from the CCTP only if neither its question nor its answer carries a quantity or a price", () => {
    const raised = (id: string, question: string, answer: string | null, piece: string | null): TakeoffPreparationUnknown => ({
      id, question, impact: "reservation", status: answer ? "answered" : "open", answer, responsible: "Camille Fictive",
      source_document_id: piece, page: null });
    const unknowns = [
      raised("prescription", "Le CCTP impose-t-il le PVC DN 40 en apparent ?", "Oui, sur colliers isophoniques.", "cctp"),
      raised("question-chiffree", "Le CCTP prévoit 120 m de tube : est-ce le marché ?", "Oui.", "cctp"),
      raised("reponse-chiffree", "Quel réseau le CCTP décrit-il ?", "Le réseau PVC, au prix de 12,50 € le mètre.", "cctp"),
      raised("sans-reponse", "Le CCTP impose-t-il un calorifuge de 30 mm ?", null, "cctp"),
      // A member's own reservation is told as written, whatever it carries.
      raised("membre", "Faut-il compter 120 m de tube au sous-sol ?", "Oui, 120 m.", null),
    ];
    expect(planReadingReservations({ sources: SOURCES, unknowns }).map(({ question }) => question)).toEqual([
      "Le CCTP impose-t-il le PVC DN 40 en apparent ?", "Le CCTP impose-t-il un calorifuge de 30 mm ?",
      "Faut-il compter 120 m de tube au sous-sol ?"]);
    // What the preparation's screen says under each of them.
    expect(unknowns.map((unknown) => planReadingReservationReach(SOURCES, unknown)))
      .toEqual(["told", "content_withheld", "content_withheld", "told", "told"]);
    // A piece no reading receives is said first: the content of its reservation is not read.
    expect(planReadingReservationReach([source("double", "cctp"), source("double", "dpgf")],
      raised("du-double", "Le CCTP prévoit 120 m de tube : est-ce le marché ?", null, "double"))).toBe("piece_not_read");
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
    const reach = (id: string, piece: string | null) => planReadingReservationReach(SOURCES,
      { id, source_document_id: piece, question: "Les réseaux sont-ils en apparent ?", answer: null });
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
    const attached = [PlanReadingReference.admit({ kind: "cctp", documentId: "cctp", name: "CCTP_48_logements.pdf", revision: "A" },
      { passages: ["Canalisations en PVC DN 40."] })!.reference!];
    const onPlan = planReadingPreparation(snapshot, attached);
    // The CCTP attached is one of the pieces, under the name the prompt gives it: its file name carries a number.
    expect(onPlan.sources.map(({ document_id, document_name }) => [document_id, document_name]))
      .toEqual([["plan", "plan.pdf"], ["cctp", "Pièce de référence 1"]]);
    expect(onPlan.conventions.calibration).toMatchObject({ document_id: "plan", reference_length: 5 });
    snapshot.preparation.conventions.calibration = { ...calibration, document_id: "dpgf" };
    expect(planReadingPreparation(snapshot, attached).conventions.calibration).toBeNull();
    // A calibration that names no piece is the member's own convention: it is kept.
    snapshot.preparation.conventions.calibration = { ...calibration, document_id: null };
    expect(planReadingPreparation(snapshot, attached).conventions.calibration).toMatchObject({ document_id: null, reference_length: 5 });
  });

  // A member's confirmation keeps a CCTP of which nothing is attached (a scan): the reading is told nothing of it.
  it("serializes no reference of a preparation that its call does not attach", () => {
    const snapshot = confirmedPreparationFixture();
    snapshot.preparation.sources = SOURCES;
    snapshot.preparation.conventions.calibration = { page: 1, reference_length: 5, reference_unit: "m", measured_span: 120,
      measured_span_unit: "pdf_points", document_id: "cctp" };
    for (const references of [[], undefined]) {
      const told = planReadingPreparation(snapshot, references);
      expect(told.sources.map(({ document_id }) => document_id)).toEqual(["plan"]);
      expect(told.conventions.calibration).toBeNull();
    }
  });
});
