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
    expect(dossier.demands).toContainEqual(expect.objectContaining({ kind: "Métré", quantity: 6, targets: ["ligne"],
      source: expect.stringContaining("indice B") }));
    expect(dossier.demands).toContainEqual(expect.objectContaining({ kind: "DPGF", quantity: 4 }));
  });

  it.each(["ancien indice", "page retirée", "en attente", "en reprise"] as const)("ne valorise pas une réponse %s", reason => {
    const table = fixtureItemTable({ items: [item], readings: [{ ...reading,
      decision: reason === "en attente" ? null : reading.decision,
      attempt: reason === "en reprise" ? { unit: "running", reason: null } : null }] });
    const dossier = dossierReview();
    const proofs = reason === "ancien indice" ? new Map() : reason === "page retirée" ?
      new Map([[answer.answerId, { label: "Autre", pages: [2] }]]) : current;
    reviewTable(dossier, table.page.lines, proofs, [linked], true);
    expect(dossier.demands).toEqual([]);
    expect(dossier.notes.join(" ")).toContain("métré");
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
