import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { KeyFigure } from "@/components/ui/key-figure";
import { OneLine } from "@/components/ui/one-line";
import { StackedBar } from "@/components/ui/stacked-bar";
import { StateSign } from "@/components/ui/state-sign";

// Fictional figures of a fictional affaire.

describe("StateSign", () => {
  it("is hidden from assistive technologies: the word beside it carries the state", () => {
    const { container } = render(<span><StateSign kind="blocking" />Bloquant</span>);
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(container).toHaveTextContent(/^Bloquant$/);
  });
});

describe("StackedBar", () => {
  it("is named by its label and describes each part with its value", () => {
    render(
      <StackedBar
        label="Répartition du total HT"
        segments={[
          { value: 362.83, tone: "ink", label: "Fournitures", valueText: "362,83 €" },
          { value: 687.94, tone: "strong", label: "Main d'œuvre", valueText: "687,94 €" },
          { value: 0, tone: "soft", label: "Marge" },
        ]}
      />,
    );
    const bar = screen.getByRole("img", { name: "Répartition du total HT" });
    expect(bar).toHaveAccessibleDescription("Fournitures : 362,83 €, Main d'œuvre : 687,94 €, Marge : 0");
  });

  it("draws nothing for a zero part, and an empty track when every part is zero", () => {
    const { container, rerender } = render(
      <StackedBar label="Postes" segments={[{ value: 9, tone: "success", label: "Validés" }, { value: 0, tone: "danger", label: "Bloquants" }]} />,
    );
    expect(container.querySelectorAll("[data-segment]")).toHaveLength(1);
    expect(container.querySelector("[data-segment='danger']")).toBeNull();

    rerender(<StackedBar label="Postes" segments={[{ value: 0, tone: "success", label: "Validés" }]} />);
    expect(container.querySelectorAll("[data-segment]")).toHaveLength(0);
    expect(screen.getByRole("img", { name: "Postes" })).toHaveAccessibleDescription("Validés : 0");
  });
});

describe("KeyFigure", () => {
  it("shows its label, value, unit and note", () => {
    render(<KeyFigure size="atelier" label="Eau froide" value="48,60" unit="ml mesurés" note="DPGF 46,00 ml" />);
    expect(screen.getByText("Eau froide")).toBeVisible();
    expect(screen.getByText("48,60")).toBeVisible();
    expect(screen.getByText("ml mesurés")).toBeVisible();
    expect(screen.getByText("DPGF 46,00 ml")).toBeVisible();
  });
});

describe("DefinitionList", () => {
  it("is a description list with one term per item", () => {
    render(
      <DefinitionList
        items={[
          { term: "Mesuré sur le plan", value: "48,60 ml" },
          { term: "Écart", value: "+2,60 ml", tone: "warning" },
          { term: "Source", value: <a href="#p-201">P-201, p. 2</a>, mono: false },
        ]}
      />,
    );
    const terms = screen.getAllByRole("term");
    expect(terms).toHaveLength(3);
    const list = terms[0].parentElement as HTMLElement;
    expect(list.tagName).toBe("DL");
    expect(within(list).getAllByRole("definition")).toHaveLength(3);
    expect(within(list).getByRole("link", { name: "P-201, p. 2" })).toBeInTheDocument();
  });

  it("tells each value's tone as data, the value to check apart from the others", () => {
    render(<DefinitionList items={[{ term: "Mesuré", value: "48,60 ml" }, { term: "Écart", value: "+2,60 ml", tone: "warning" }]} />);
    expect(screen.getAllByRole("definition").map((value) => [value.textContent, value.dataset.tone]))
      .toEqual([["48,60 ml", "default"], ["+2,60 ml", "warning"]]);
  });
});

describe("Button", () => {
  it("tells its variant as data: the screen's ink action is read without its classes", () => {
    render(<><Button>Envoyer</Button><Button variant="outline">Annuler</Button></>);
    expect(screen.getByRole("button", { name: "Envoyer" })).toHaveAttribute("data-variant", "primary");
    expect(screen.getByRole("button", { name: "Annuler" })).toHaveAttribute("data-variant", "outline");
  });
});

describe("OneLine", () => {
  it("keeps the whole text in its title", () => {
    const name = "P-201_Plomberie_sanitaire_Rez-de-chaussee_indice_B_version_definitive_2026.pdf";
    render(<OneLine>{name}</OneLine>);
    expect(screen.getByText(name)).toHaveAttribute("title", name);
  });
});
