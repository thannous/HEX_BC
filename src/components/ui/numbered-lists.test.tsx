import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { describe, expect, it } from "vitest";

import { Badge } from "@/components/ui/badge";
import { NumberedItems } from "@/components/ui/numbered-items";
import { Steps, type Step } from "@/components/ui/steps";

// Steps and points of a fictional affaire.
const PLAN_TO_PRICE: Step[] = [
  { id: "pieces", title: "Pièces reçues", description: "3 plans, la DPGF et le CCTP", state: "done", end: <Badge variant="success">Terminé</Badge> },
  {
    id: "lecture",
    title: "Lecture des plans",
    description: "P-202 en cours",
    state: "current",
    progress: { value: 0.62, label: "Lecture des plans", valueText: "3 passes sur 5" },
    content: <p>Détail de la lecture</p>,
  },
  { id: "revue", title: "Revue des quantités", state: "upcoming", end: "9 / 23" },
];

describe("Steps", () => {
  it("is an ordered list named by its label, and marks the current step", () => {
    render(<Steps label="Du plan au prix" steps={PLAN_TO_PRICE} />);
    const list = screen.getByRole("list", { name: "Du plan au prix" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
    // The current step shows its content; the others keep it to themselves.
    expect(screen.getByText("Détail de la lecture")).toBeVisible();
  });

  it("keeps a stopped step the current one: it says so and shows what it asks; a step passed by opens nothing", () => {
    render(<Steps label="Du plan au prix" steps={[
      { id: "pieces", title: "Pièces reçues", state: "done" },
      { id: "preparation", title: "Préparation du métré", description: "Métré non utilisé", state: "skipped", content: <p>Préparer</p> },
      { id: "lecture", title: "Lecture des plans", state: "blocked", content: <p>Relancer la lecture</p> },
      { id: "revue", title: "Revue des quantités", state: "upcoming" },
    ]} />);
    const items = within(screen.getByRole("list", { name: "Du plan au prix" })).getAllByRole("listitem");
    expect(items[2]).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Relancer la lecture")).toBeVisible();
    expect(items[1]).not.toHaveAttribute("aria-current");
    expect(within(items[1]).getByText("Métré non utilisé")).toBeVisible();
    expect(screen.queryByText("Préparer")).not.toBeInTheDocument();
  });

  it("names a stopped step's link as the current step, whatever it leads to", () => {
    render(<Steps label="Du plan au prix" steps={[
      { id: "lecture", title: "Lecture des plans", state: "blocked", href: "#metre", content: <p>Relancer</p> },
    ]} />);
    expect(screen.getByRole("link", { name: "1. Lecture des plans" })).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("Relancer")).toBeVisible();
  });

  it("describes the progress of a running step", () => {
    render(<Steps label="Du plan au prix" steps={PLAN_TO_PRICE} />);
    const bar = screen.getByRole("progressbar", { name: "Lecture des plans" });
    expect(bar).toHaveAttribute("aria-valuenow", "62");
    expect(bar).toHaveAttribute("aria-valuetext", "3 passes sur 5");
  });

  it("lets the keyboard reach and choose a selectable step, skipping one not yet reachable", async () => {
    function Preparation() {
      const [step, setStep] = React.useState("documents");
      const steps: Step[] = [
        { id: "documents", title: "Mes documents", end: <Badge variant="success">Prêt</Badge> },
        { id: "mesures", title: "Ce que je veux mesurer", end: <Badge variant="warning">À compléter</Badge> },
        { id: "lancer", title: "Vérifier et lancer", disabled: true },
      ].map((item) => ({ ...item, state: item.id === step ? "current" as const : "upcoming" as const }));
      return <Steps label="Étapes de préparation du métré" navigation mode="select" onSelect={setStep} steps={steps} />;
    }
    const user = userEvent.setup();
    render(<Preparation />);
    const navigation = screen.getByRole("navigation", { name: "Étapes de préparation du métré" });
    expect(within(navigation).getAllByRole("listitem")).toHaveLength(3);
    const measure = screen.getByRole("button", { name: "2. Ce que je veux mesurer" });
    expect(measure).toHaveAccessibleDescription("À compléter");
    expect(screen.getByRole("button", { name: "1. Mes documents" })).toHaveAttribute("aria-current", "step");

    await user.tab();
    await user.tab();
    expect(measure).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(measure).toHaveAttribute("aria-current", "step");
    expect(screen.getByRole("button", { name: "1. Mes documents" })).not.toHaveAttribute("aria-current");

    await user.tab();
    expect(screen.getByRole("button", { name: "3. Vérifier et lancer" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "3. Vérifier et lancer" })).not.toHaveFocus();
  });

  it("keeps a row's custom name and still describes it", () => {
    render(
      <Steps
        label="Étapes"
        mode="select"
        onSelect={() => {}}
        steps={[{ id: "a", title: "Mes documents", name: "Étape 1, Mes documents", state: "current", end: "Prêt" }]}
      />,
    );
    expect(screen.getByRole("button", { name: "Étape 1, Mes documents" })).toHaveAccessibleDescription("Prêt");
  });
});

describe("NumberedItems", () => {
  it("lists named points with their tag, sentence and action", () => {
    render(
      <NumberedItems
        label="Points à traiter"
        items={[
          { id: "echelle", title: "Échelle absente sur P-203", tag: <Badge variant="danger">Bloquant</Badge>, sentence: "Le sous-sol ne peut pas être mesuré.", action: <a href="#p-203">Ouvrir le plan</a> },
          { id: "marque", title: "Marque de robinetterie imposée", sign: "manual", tag: <Badge>À noter</Badge> },
        ]}
      />,
    );
    const list = screen.getByRole("list", { name: "Points à traiter" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(within(items[0]).getByText("Bloquant")).toBeVisible();
    expect(within(items[0]).getByText("Le sous-sol ne peut pas être mesuré.")).toBeVisible();
    expect(within(items[0]).getByRole("link", { name: "Ouvrir le plan" })).toBeInTheDocument();
    expect(within(items[1]).getByText("Marque de robinetterie imposée")).toHaveAttribute("title", "Marque de robinetterie imposée");
  });

  it("holds what an item opens under its action, inside that item", () => {
    render(
      <NumberedItems
        label="Points à traiter"
        items={[
          { id: "echelle", title: "Échelle absente sur P-203", action: <button type="button">Assumer</button>, content: <label>Note<textarea /></label> },
          { id: "marque", title: "Marque de robinetterie imposée" },
        ]}
      />,
    );
    const [opened, closed] = within(screen.getByRole("list", { name: "Points à traiter" })).getAllByRole("listitem");
    expect(within(opened).getByRole("textbox", { name: "Note" })).toBeVisible();
    expect(within(closed).queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("makes a choice to make one group: its title and sentence read with its choices", () => {
    render(
      <NumberedItems
        label="Choix à faire avant l'envoi"
        items={[{ id: "page-2", title: "Page 2 : déjà au devis", sentence: "Une page n'entre qu'une fois au devis.",
          bodyProps: { role: "group", "aria-label": "Page 2 : déjà au devis", "data-testid": "page-2" },
          action: <label><input type="radio" name="page-2" />Remplacer</label> }]}
      />,
    );
    const group = screen.getByRole("group", { name: "Page 2 : déjà au devis" });
    expect(group).toHaveTextContent(/^Page 2 : déjà au devis\s*Une page n'entre qu'une fois au devis\.\s*Remplacer$/);
    expect(within(group).getByRole("radio", { name: "Remplacer" })).toBeInTheDocument();
    expect(screen.getByTestId("page-2")).toBe(group);
  });
});
