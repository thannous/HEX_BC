import { describe, expect, it } from "vitest";
import { fixtureAnswer, fixtureItemId, fixtureItemTable, fixturePoste, fixtureReading, FIXTURE_MEMBER } from "@/lib/takeoff/item-table.test-fixtures";
import { dossierReview } from "./before-send-documents";
import { reviewTable, mappedDemands } from "./before-send-takeoff";
import type { Item } from "./lines";

const item = fixturePoste(1, "Robinet mural", { origin: "dpgf", referenceQuantity: 4, dpgfReference: "3.1" });
const answer = fixtureAnswer("measured", 6);
answer.observations[0].row!.isVerified = true;
const reading = fixtureReading(1, "plan-rdc", answer,
  { kind: "accepted", actorId: FIXTURE_MEMBER, revision: 1, at: "2026-03-01T10:00:00Z" });
const linked = { id: "ligne", item_type: "line", source_metadata: { takeoff_item_send: { item_id: fixtureItemId(1) } } } as unknown as Item;
const current = new Map([[answer.answerId, { label: "Plan A · indice B", pages: [1, 2] }]]);

describe("Pièces de métré avant envoi", () => {
  it("réutilise l’écart du tableau et sa preuve, avec la quantité acceptée", () => {
    const table = fixtureItemTable({ items: [item], readings: [reading] });
    const dossier = dossierReview();
    reviewTable(dossier, table.page.lines, current, [linked], false);
    expect(dossier.cards[0]).toMatchObject({ poste: item.id, page: 1, plan: "plan-rdc", lecture: answer.jobId });
    expect(dossier.cards[0].constat).toMatch(/4 u.*6 u/);
    expect(dossier.cards[0].constat).toContain("indice à confirmer");
    expect(dossier.demands).toContainEqual(expect.objectContaining({ kind: "Métré", quantity: 6, targets: ["ligne"],
      source: expect.stringContaining("indice B") }));
    expect(dossier.demands).toContainEqual(expect.objectContaining({ kind: "DPGF", quantity: 4 }));
  });

  it.each(["ancien indice", "page retirée", "page ajoutée", "sans repère", "règle", "en attente", "en reprise"] as const)("ne valorise pas une réponse %s", reason => {
    const table = fixtureItemTable({ items: [item], readings: [{ ...reading,
      decision: reason === "en attente" ? null : reading.decision,
      attempt: reason === "en reprise" ? { unit: "running", reason: null } : null }] });
    const dossier = dossierReview();
    const line = structuredClone(table.page.lines[0]);
    if (reason === "règle") line.readings[0].answer!.anomalies = ["rules_stale"];
    if (reason === "sans repère") line.readings[0].answer!.observations[0].page = null;
    const proofs = reason === "ancien indice" ? new Map() : reason === "page ajoutée" ?
      new Map([[answer.answerId, { label: "Autre", pages: [1, 2, 3] }]]) : reason === "page retirée" ?
      new Map([[answer.answerId, { label: "Autre", pages: [2] }]]) : current;
    reviewTable(dossier, [line], proofs, [linked], true);
    expect(dossier.demands).toEqual([]);
    expect(dossier.notes.join(" ")).toContain("métré");
  });

  it.each([2, 1, 3, null, 2_000_000])("confirme la lecture du plan entier uniquement si sa pagination est prouvée · %s", pageCount => {
    const { page } = fixtureItemTable({ items: [item], readings: [reading] });
    const dossier = dossierReview();
    reviewTable(dossier, page.lines, new Map([[answer.answerId, { label: "Plan", pages: [], pageCount }]]), [linked], true);
    expect(dossier.demands).toHaveLength(pageCount === 2 ? 1 : 0);
  });

  it("n’attribue pas la saisie de l’affaire à la page d’une ancienne lecture", () => {
    const [line] = fixtureItemTable({ items: [item], readings: [reading] }).page.lines;
    const dossier = dossierReview();
    reviewTable(dossier, [{ ...line, decision: "entered", wholeEntry: { quantity: 25, unit: "u", included: true },
      retained: { source: "entered", quantity: 25, unit: "u", partial: false } }], current, [linked], false);
    expect(dossier.demands.at(-1)?.source).toContain("Saisie");
    expect(dossier.demands.at(-1)?.access.page).toBeUndefined();
    expect(dossier.cards[0].constat).not.toContain("Lecture des plans");
  });

  it("compare une saisie incluse même sans réponse de plan, jamais une hypothèse non retenue ou un total partiel", () => {
    const [line] = fixtureItemTable({ items: [item], readings: [] }).page.lines;
    for (const [included, partial] of [[true, false], [true, true], [false, false]]) {
      const dossier = dossierReview();
      reviewTable(dossier, [{ ...line, decision: "none", wholeEntry: { quantity: 13, unit: "u", included },
        retained: { source: "entered", quantity: 13, unit: "u", partial } }], new Map(), [linked], true);
      if (included && !partial) {
        expect(dossier.demands).toEqual([expect.objectContaining({ kind: "Métré", quantity: 13, source: expect.stringContaining("Saisie") })]);
        expect(dossier.demands[0].access).toEqual({ poste: item.id });
      } else expect(dossier.demands).toHaveLength(0);
    }
  });

  it("écarte la référence historique si un import à jour existe ou si la saisie retenue annule l’écart", () => {
    const [line] = fixtureItemTable({ items: [item], readings: [reading] }).page.lines;
    const dossier = dossierReview();
    reviewTable(dossier, [line], current, [linked], true);
    reviewTable(dossier, [{ ...line, decision: "entered", wholeEntry: { quantity: 4, unit: "u", included: true },
      retained: { source: "entered", quantity: 4, unit: "u", partial: false } }], current, [linked], false);
    expect(dossier.cards).toEqual([]);
  });

  it("ignore une part verticale périmée", () => {
    const [line] = fixtureItemTable({ items: [item], readings: [reading] }).page.lines;
    const dossier = dossierReview();
    reviewTable(dossier, [{ ...line, verticalPart: { active: true, status: "counted", leftOut: 0, registerRevision: 1,
      stackRevision: 1 } as NonNullable<typeof line.verticalPart> }], current, [linked], true, { revision: 2, stack_revision: 1 });
    expect(dossier.demands).toEqual([]);
  });

  it("ne transforme ni Pour mémoire ni Sans objet en obligations", () => {
    const dossier = dossierReview();
    const rows = ["PM", "Sans objet"].map((unit, i) => ({ id: "r" + i, payload: { row_index: i + 2,
      mapped_row: { designation: "Conduite " + i, unit } } }));
    mappedDemands(dossier, rows, { id: "imp", filename: "Prix.xlsx" }, [], []);
    expect(dossier.demands.map(d => d.treatment)).toEqual(["for_memory", "not_applicable"]);
  });

  it("conserve l’article de la DPGF même sans ligne liée et distingue une case vide de zéro", () => {
    const dossier = dossierReview();
    const rows = [null, 0, "4,5"].map((quantity, i) => ({ id: "r" + i, payload: { row_index: i + 2,
      mapped_row: { designation: "Conduite " + i, quantity, unit: "ml" } } }));
    const item = { ...linked, source_provider: "dpgf", source_metadata: { mapped_row_id: "r1", import_id: "imp" } };
    mappedDemands(dossier, rows, { id: "imp", filename: "Prix.xlsx" }, [item], []);
    expect(dossier.demands.map(d => d.quantity)).toEqual([null, 0, 4.5]);
    expect(dossier.demands[1]).toMatchObject({ targets: ["ligne"], source: expect.stringContaining("ligne 3") });
  });
});
