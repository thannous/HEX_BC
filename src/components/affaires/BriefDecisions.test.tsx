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
  it("unfolds a clarification and a saved reminder independently without changing the saved choice", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} review={{ ...review, accepted: [decisions[1].id] }} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: /1 proposition retenue/ }));
    const answer = screen.getByRole("button", { name: "Voir ma réponse" });
    const reminder = screen.getAllByRole("button", { name: "Voir le motif" })[1];
    expect(answer).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(answer);
    expect(screen.getByText(/Motif pour Étage/)).toBeVisible();
    expect(reminder).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(reminder);
    expect(screen.getByText(/Motif pour Tarif/)).toBeVisible();
    expect(answer).toHaveAttribute("aria-expanded", "true");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("groups optional reminders and only applies them on explicit confirmation", () => {
    const onSave = vi.fn();
    const quick = { ...review, items: review.items.slice(1) };
    const remaining = [{ id: projectId, code: null, status: "open" as const, label: "Ouvert", text: "Identité du client" }];
    render(<BriefDecisions {...props} review={quick} remaining={remaining} onSave={onSave} />);
    expect(screen.getByText("2 rappels facultatifs")).toBeVisible();
    expect(screen.getByRole("group", { name: "Chiffrage" })).toBeVisible();
    expect(screen.getByRole("group", { name: "Remise" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Identité du client" })).toHaveAttribute("href", expect.stringContaining(projectId));
    expect(screen.getByRole("button", { name: /réponse pour mémoire/ })).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/Motif pour Tarif/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Voir les motifs" }));
    expect(screen.getByText(/Motif pour Tarif/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Tout sélectionner" }));
    expect(screen.getAllByRole("checkbox", { checked: true })).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Tout désélectionner" }));
    expect(screen.getByRole("button", { name: "Continuer sans rappel" })).toBeEnabled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Tarif de référence/ }));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Continuer avec 1 rappel" }));
    expect(onSave).toHaveBeenCalledWith([decisions[1].id], undefined);
  });

  it("never includes a scope change in select all and preserves an edited instruction", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} onSave={onSave} />);
    fireEvent.click(screen.getByRole("button", { name: "Tout sélectionner" }));
    expect(screen.getByRole("checkbox", { name: /Ajouter à ma consigne/ })).not.toBeChecked();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /Ajouter à ma consigne/ }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Limite au hall nord." } });
    fireEvent.click(screen.getByRole("button", { name: "Tout désélectionner" }));
    expect(screen.getByRole("textbox")).toHaveValue("Limite au hall nord.");
    fireEvent.click(screen.getByRole("button", { name: /Appliquer ma sélection/ }));
    expect(onSave).toHaveBeenCalledWith([decisions[0].id], { mode: "filters", text: "Limite au hall nord." });
  });

  it("does not offer bulk changes or confirmation in read-only mode", () => {
    render(<BriefDecisions {...props} readOnly onSave={vi.fn()} />);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Tout sélectionner|Continuer|Appliquer|Conserver/ })).toBeNull();
    expect(screen.getByText("Tarif de référence")).toBeVisible();
  });

  it("keeps facts distinct from suggestions, with explicit technical and commercial choices", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} onSave={onSave} />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    expect(screen.getByText(/Plans incompatibles/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Préciser ma réponse/ })).toHaveAttribute("href", expect.stringContaining(decisions[4].id));
    fireEvent.click(screen.getByLabelText(/Rappeler à l'étape Chiffrage/));
    fireEvent.click(screen.getByLabelText(/Ajouter à ma consigne/));
    expect(screen.getByRole("textbox")).toHaveValue("Atelier\nPlafonds du hall uniquement.");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "a".repeat(901) } });
    expect(screen.getByRole("button", { name: /Appliquer ma sélection/ })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Plafonds de l'atelier uniquement." } });
    fireEvent.click(screen.getByRole("button", { name: /Appliquer ma sélection/ }));
    expect(onSave).toHaveBeenCalledWith([decisions[1].id, decisions[0].id], {
      text: "Plafonds de l'atelier uniquement.", mode: "filters",
    });
  });
  it("lets a reviewer correct a declined suggestion before confirmation", () => {
    const onSave = vi.fn();
    render(<BriefDecisions {...props} review={{ ...review, accepted: [] }} onSave={onSave} />);
    fireEvent.click(screen.getByText(/Ce que l'IA/));
    fireEvent.click(screen.getByRole("button", {name: "Revoir ma sélection"}));
    fireEvent.click(screen.getByLabelText(/Rappeler à l'étape Remise/));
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
