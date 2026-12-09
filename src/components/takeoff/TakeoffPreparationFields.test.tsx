import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createEmptyTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparationUnknown } from "@/lib/takeoff/preparation";

import { TakeoffPreparationFields } from "./TakeoffPreparationFields";

afterEach(cleanup);

const source = (id: string, kind: "plan" | "dpgf" | "cctp" | "other") => takeoffPreparationSourceSchema.parse({
  document_id: id, document_name: `${id}.pdf`, kind, revision: "A", source_version: `${id}-a`, pages: [], active: true, confirmed: true });
const reservation = (id: string, piece: string | null): TakeoffPreparationUnknown => ({ id, question: `Hauteur ${id} ?`,
  impact: "reservation", status: "answered", answer: "2,50 m", responsible: null, source_document_id: piece, page: null });

// TI-775: a reservation of a piece no reading receives, or of a piece the preparation no longer holds, does not reach the
// reader of plans, answer included. The member is told so under it, from the reading rule (M653-02).
describe("the reservations of the preparation", () => {
  it("say under each one the reader of plans is not told, and why", () => {
    const draft = createEmptyTakeoffPreparation();
    draft.sources = [source("plan", "plan"), source("dpgf", "dpgf"), source("annexe", "other")];
    draft.unknowns = [reservation("membre", null), reservation("plan", "plan"), reservation("dpgf", "dpgf"),
      reservation("annexe", "annexe"), reservation("retiree", "piece-retiree")];
    render(<TakeoffPreparationFields draft={draft} onChange={vi.fn()} step={2} projectId="projet-fictif" availableSources={[]} pageEntries={{}} onPageEntry={vi.fn()} />);
    const said = (id: string) => within(screen.getByRole("group", { name: `Hauteur ${id} ?` })).queryByText(/^Non transmise au lecteur de plans/)
      ?.textContent ?? null;
    expect(["membre", "plan", "dpgf", "annexe", "retiree"].map(said)).toEqual([null, null,
      expect.stringContaining("pièce qu’aucune lecture ne reçoit"), expect.stringContaining("pièce qu’aucune lecture ne reçoit"),
      expect.stringContaining("n’est plus dans la préparation")]);
  });

  // A reservation raised from the CCTP is told as the CCTP is: without a planned quantity, a price or a lump sum.
  it("say under a reservation of the CCTP that carries a quantity that the reader of plans is not told it", () => {
    const draft = createEmptyTakeoffPreparation();
    draft.sources = [source("plan", "plan"), source("cctp", "cctp")];
    draft.unknowns = [{ ...reservation("prescrite", "cctp"), answer: "Sous plafond, en apparent." },
      { ...reservation("chiffrée", "cctp"), answer: "Le CCTP prévoit 120 m de tube." }];
    render(<TakeoffPreparationFields draft={draft} onChange={vi.fn()} step={2} projectId="projet-fictif" availableSources={[]} pageEntries={{}} onPageEntry={vi.fn()} />);
    const said = (id: string) => within(screen.getByRole("group", { name: `Hauteur ${id} ?` })).queryByText(/^Non transmise au lecteur de plans/)
      ?.textContent ?? null;
    expect(["prescrite", "chiffrée"].map(said)).toEqual([null, expect.stringContaining("rattachée au CCTP")]);
  });
});
