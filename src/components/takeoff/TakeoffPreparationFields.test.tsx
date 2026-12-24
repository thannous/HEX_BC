import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createEmptyTakeoffPreparation, takeoffPreparationSourceSchema, type TakeoffPreparationUnknown } from "@/lib/takeoff/preparation";

import { PagesField, sourceRole, TakeoffPreparationFields } from "./TakeoffPreparationFields";

afterEach(cleanup);

const source = (id: string, kind: "plan" | "dpgf" | "cctp" | "other") => takeoffPreparationSourceSchema.parse({
  document_id: id, document_name: `${id}.pdf`, kind, revision: "A", source_version: `${id}-a`, pages: [], active: true, confirmed: true });
const reservation = (id: string, piece: string | null): TakeoffPreparationUnknown => ({ id, question: `Hauteur ${id} ?`,
  impact: "reservation", status: "answered", answer: "2,50 m", responsible: null, source_document_id: piece, page: null });

it("explains an unsupported CCTP without promising its transmission", () => {
  const word = { ...source("spec", "cctp"), document_name: "Specification.docx" };
  expect(sourceRole(word)).toContain("Décochez cette pièce");
  expect(sourceRole({ ...word, active: false })).toContain("reste disponible dans le dossier");
  expect(sourceRole(source("spec", "cctp"))).toContain("prescription technique");
});

// TI-775: a reservation of a piece no reading receives, or of a piece the preparation no longer holds, does not reach the
// reader of plans, answer included. The member is told so under it, from the reading rule (M653-02).
describe("the reservations of the preparation", () => {
  it("say under each one the reader of plans is not told, and why", () => {
    const draft = createEmptyTakeoffPreparation();
    draft.sources = [source("plan", "plan"), source("dpgf", "dpgf"), source("annexe", "other")];
    draft.unknowns = [reservation("membre", null), reservation("plan", "plan"), reservation("dpgf", "dpgf"),
      reservation("annexe", "annexe"), reservation("retiree", "piece-retiree")];
    render(<TakeoffPreparationFields draft={draft} onChange={vi.fn()} step={2} projectId="projet-fictif" availableSources={[]} pageEntries={{}} onPageEntry={vi.fn()} />);
    const said = (id: string) => within(screen.getByRole("group", { name: `Hauteur ${id} ?` })).queryByText(/^Non transmise, réponse comprise/)
      ?.textContent ?? null;
    expect(["membre", "plan", "dpgf", "annexe", "retiree"].map(said)).toEqual([null, null,
      expect.stringContaining("sa pièce (DPGF ou annexe) n’est pas lue"), expect.stringContaining("sa pièce (DPGF ou annexe) n’est pas lue"),
      expect.stringContaining("n’est plus dans la préparation")]);
  });

  // A reservation raised from the CCTP is told as the CCTP is: without a planned quantity, a price or a lump sum.
  it("say under a reservation of the CCTP that carries a quantity that the reader of plans is not told it", () => {
    const draft = createEmptyTakeoffPreparation();
    draft.sources = [source("plan", "plan"), source("cctp", "cctp")];
    draft.unknowns = [{ ...reservation("prescrite", "cctp"), answer: "Sous plafond, en apparent." },
      { ...reservation("chiffrée", "cctp"), answer: "Le CCTP prévoit 120 m de tube." }];
    render(<TakeoffPreparationFields draft={draft} onChange={vi.fn()} step={2} projectId="projet-fictif" availableSources={[]} pageEntries={{}} onPageEntry={vi.fn()} />);
    const said = (id: string) => within(screen.getByRole("group", { name: `Hauteur ${id} ?` })).queryByText(/^Non transmise, réponse comprise/)
      ?.textContent ?? null;
    expect(["prescrite", "chiffrée"].map(said)).toEqual([null, expect.stringContaining("un nombre du CCTP")]);
  });
});

// N26: the pages field never hands the preparation pages the estimator did not type, and never keeps a hold on an entry
// that names pages.
describe("the pages field", () => {
  it("keeps a half-typed range as typed, and shows stored pages as ranges", () => {
    const onChange = vi.fn(), onEntry = vi.fn();
    render(<PagesField name="plan.pdf" pages={[3, 1, 2, 7]} entry={null} onChange={onChange} onEntry={onEntry} />);
    const field = screen.getByRole("textbox", { name: "Pages de plan.pdf" });
    expect(field).toHaveValue("1-3, 7");
    fireEvent.change(field, { target: { value: "1-" } });
    expect(field).toHaveValue("1-");
    expect(onEntry).toHaveBeenLastCalledWith({ text: "1-", message: "« 1- » n’est ni une page ni une plage de pages." });
    expect(onChange).not.toHaveBeenCalled();
  });

  it("retains a held entry as typed once the piece's page count reaches it", () => {
    const onChange = vi.fn(), onEntry = vi.fn();
    const entry = { text: "1-4", message: "« 1-4 » dépasse la dernière page de la pièce (3)." };
    const { rerender } = render(<PagesField name="plan.pdf" pages={[1, 2]} pageCount={3} entry={entry} onChange={onChange} onEntry={onEntry} />);
    const field = screen.getByRole("textbox", { name: "Pages de plan.pdf" });
    expect(field).toHaveValue("1-4");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(onEntry).not.toHaveBeenCalled();
    rerender(<PagesField name="plan.pdf" pages={[1, 2]} pageCount={4} entry={entry} onChange={onChange} onEntry={onEntry} />);
    expect(onEntry).toHaveBeenCalledWith(null);
    expect(onChange).toHaveBeenCalledWith([1, 2, 3, 4]);
    expect(field).toHaveValue("1-4");
  });
});
