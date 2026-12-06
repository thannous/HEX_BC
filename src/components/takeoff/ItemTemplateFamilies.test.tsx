import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import type { ItemTemplateDefinition } from "@/lib/takeoff/item-template";

import { ItemTemplateFamilies } from "./ItemTemplateFamilies";

// A fictional two-family template.
const definition = {
  title: "Plomberie d’essai",
  families: [
    { id: "reseaux", title: "Réseaux", lines: [
      { id: "cu-22", label: "Tube cuivre Ø 22", expectedUnit: "m", measurementBasis: "Longueur suivant tracé",
        qualifiers: { network: "EF", material: "Cuivre" }, synonyms: ["Cuivre 22"] },
    ] },
    { id: "appareils", title: "Appareils", lines: [] },
  ],
} as unknown as ItemTemplateDefinition;

function Editor({ prepared }: { prepared?: ReadonlySet<string> }) {
  const [current, setCurrent] = useState(definition);
  return <ItemTemplateFamilies definition={current} setDefinition={setCurrent} usedLineIds={["cu-22"]} prepared={prepared} />;
}

describe("ItemTemplateFamilies", () => {
  it("shows each family as a card of lines, a line's discriminants and synonyms folded under it", () => {
    render(<Editor />);
    const reseaux = screen.getByRole("region", { name: "Réseaux" });
    expect(within(reseaux).getByText("1 poste")).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Désignation du poste cu-22" })).toHaveValue("Tube cuivre Ø 22");
    const details = screen.getByRole("button", { name: "Discriminants et synonymes du poste cu-22" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    expect(details).toHaveAttribute("title", "2 discriminants, 1 synonyme");
    expect(screen.queryByRole("textbox", { name: "Synonymes du poste cu-22" })).not.toBeInTheDocument();

    fireEvent.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "Synonymes du poste cu-22" })).toHaveValue("Cuivre 22");
    expect(screen.getByRole("textbox", { name: "Réseau du poste cu-22" })).toHaveValue("EF");
    expect(within(screen.getByRole("region", { name: "Appareils" })).getByText("Aucun poste : ajoutez le premier ci-dessous.")).toBeVisible();
  });

  it("adds a line to its family under a fresh identifier and removes a line by its name", () => {
    render(<Editor />);
    fireEvent.change(screen.getByRole("textbox", { name: "Nouveau poste de Appareils" }), { target: { value: "Lavabo" } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter à Appareils" }));
    const appareils = screen.getByRole("region", { name: "Appareils" });
    expect(within(appareils).getByRole("textbox", { name: "Désignation du poste lavabo" })).toHaveValue("Lavabo");
    expect(within(appareils).getByText("1 poste")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Retirer le poste cu-22" }));
    expect(screen.queryByRole("textbox", { name: "Désignation du poste cu-22" })).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Réseaux" })).getByText("0 poste")).toBeVisible();
  });

  it("opens a line the assistant prepared, marked to be checked", () => {
    render(<Editor prepared={new Set(["cu-22"])} />);
    expect(screen.getByRole("button", { name: "Discriminants et synonymes du poste cu-22" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Préparé par l’assistant · à vérifier")).toBeVisible();
  });

  it("keeps the mark of a prepared line when its details are folded", () => {
    render(<Editor prepared={new Set(["cu-22"])} />);
    fireEvent.click(screen.getByRole("button", { name: "Discriminants et synonymes du poste cu-22" }));
    const line = screen.getByRole("row", { name: "Poste cu-22" });
    expect(within(line).getByText("Préparé par l’assistant · à vérifier")).toBeVisible();
  });

  it("keeps a card in its place and its typed new line while lines are added elsewhere", () => {
    const three = {
      title: "Plomberie d’essai",
      families: [
        { id: "reseaux", title: "Réseaux", lines: [] },
        { id: "appareils", title: "Appareils", lines: [] },
        { id: "accessoires", title: "Accessoires", lines: [] },
      ],
    } as unknown as ItemTemplateDefinition;
    function ThreeFamilies() {
      const [current, setCurrent] = useState(three);
      return <ItemTemplateFamilies definition={current} setDefinition={setCurrent} usedLineIds={[]} />;
    }
    render(<ThreeFamilies />);
    const appareils = screen.getByRole("region", { name: "Appareils" });
    fireEvent.change(screen.getByRole("textbox", { name: "Nouveau poste de Appareils" }), { target: { value: "Lavabo" } });

    for (const label of ["Clapet", "Vanne", "Purgeur"]) {
      fireEvent.change(screen.getByRole("textbox", { name: "Nouveau poste de Accessoires" }), { target: { value: label } });
      fireEvent.click(screen.getByRole("button", { name: "Ajouter à Accessoires" }));
    }

    expect(within(screen.getByRole("region", { name: "Accessoires" })).getByText("3 postes")).toBeVisible();
    // The same card, not a new one: what was typed in it is still there.
    expect(screen.getByRole("region", { name: "Appareils" })).toBe(appareils);
    expect(screen.getByRole("textbox", { name: "Nouveau poste de Appareils" })).toHaveValue("Lavabo");
  });
});
