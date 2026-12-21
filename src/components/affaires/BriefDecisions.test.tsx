import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDecisionReview } from "@/lib/affaires/brief-decisions";
import { BriefDecisions, DecisionGuidance } from "./BriefDecisions";

const projectId = "22222222-2222-4222-8222-222222222222";
const decisions = ["Plafonds", "Tarif", "Annexe", "Doublon", "Étage"].map((subject, index) => ({
  id: projectId.slice(0, -1) + index, subject, reason: "Motif pour " + subject, source: null,
  status: index === 3 ? "rejected" as const : "validated" as const,
}));
const effects = ["takeoff", "estimate", "submission", "scope", "takeoff"].map((target, index) => ({
  id: decisions[index].id, target, conflict: index === 4 ? "Plans incompatibles." : null,
  effect: ["Plafonds du hall uniquement.", "Tarif de référence", "Joindre la fiche", "À ignorer", "Clarifier la zone"][index],
}));
const review = buildDecisionReview(decisions, effects);
const props = { review, projectId, current: { mode: "filters" as const, text: "Atelier" }, pending: false, readOnly: false };
afterEach(cleanup);

describe("décisions du brief", () => {
  it("keeps facts distinct from suggestions, with explicit technical and commercial choices", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} onSave={onSave} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByText(/Plans incompatibles/)).toBeVisible();
    expect(screen.getAllByRole("link")[0]).toHaveAttribute("href",expect.stringContaining(decisions[0].id));
    fireEvent.click(screen.getByLabelText(/Rappeler à l’étape Chiffrage/));
    fireEvent.click(screen.getByLabelText(/Ajouter à ma consigne/));
    expect(screen.getByRole("textbox")).toHaveValue("Atelier\nPlafonds du hall uniquement.");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a".repeat(901) } });
    expect(screen.getByRole("button", { name: /Appliquer ma sélection/ })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Plafonds de l’atelier uniquement." } });
    fireEvent.click(screen.getByRole("button", { name: /Appliquer ma sélection/ }));
    expect(onSave).toHaveBeenCalledWith([decisions[1].id, decisions[0].id], {
      text: "Plafonds de l’atelier uniquement.", mode: "filters",
    });
  });
  it("lets a reviewer correct a declined suggestion before confirmation", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} review={{ ...review, accepted: [] }} onSave={onSave} />);
    fireEvent.click(screen.getByText(/Ce que l’IA/));
    fireEvent.click(screen.getByRole("button", {name: "Revoir ma sélection"}));
    fireEvent.click(screen.getByLabelText(/Rappeler à l’étape Remise/));
    fireEvent.click(screen.getByRole("button", { name: /Appliquer ma sélection/ }));
    expect(onSave).toHaveBeenCalledWith([decisions[2].id], undefined);
  });
  it("shows only explicitly approved reminders for that stage", () => {
    const approved = { ...review, accepted: [decisions[1].id] };
    const { container, rerender } = render(<DecisionGuidance review={approved} section="estimate" />);
    expect(container).toHaveTextContent("Tarif de référence");
    expect(container).not.toHaveTextContent("Joindre la fiche");
    rerender(<DecisionGuidance review={approved} section="submission" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<DecisionGuidance review={approved} section="takeoff" />);
    expect(container).toBeEmptyDOMElement();
  });
  it("allows explicit review without passing off a partial result as AI analysis", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} review={buildDecisionReview(decisions, effects.slice(1))} onSave={onSave} />);
    expect(screen.getByText(/sans synthèse IA/)).toBeVisible();
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Conserver le brief sans ajout" }));
    expect(onSave).toHaveBeenCalledWith([], undefined);
  });
});
