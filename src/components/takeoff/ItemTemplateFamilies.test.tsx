import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { UiLanguageProvider } from "@/components/i18n/ui-copy";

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
    const details = screen.getByRole("button", { name: "Discriminants et synonymes du poste cu-22 : 1 synonyme" });
    expect(details).toHaveAttribute("aria-expanded", "false");
    expect(details).toHaveTextContent("1 synonyme");
    expect(screen.queryByRole("textbox", { name: "Synonymes du poste cu-22" })).not.toBeInTheDocument();

    fireEvent.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "Synonymes du poste cu-22" })).toHaveValue("Cuivre 22");
    expect(screen.getByRole("textbox", { name: "Réseau du poste cu-22" })).toHaveValue("EF");
    expect(within(screen.getByRole("region", { name: "Appareils" })).getByText("Aucun poste : ajoutez le premier ci-dessous.")).toBeVisible();
  });

  it("shows a line's discriminants as chips under its designation, read with the row, and none when it has none", () => {
    const three = {
      title: "Réducteurs d’essai",
      families: [{ id: "robinetterie", title: "Robinetterie", lines: [
        { id: "red-20", label: "Réducteur de pression", expectedUnit: "u", measurementBasis: null,
          qualifiers: { network: "EF", material: "Inox 316L serti", diameter: "DN20" }, synonyms: ["Détendeur", "Régulateur"] },
        { id: "red-25", label: "Réducteur de pression", expectedUnit: "u", measurementBasis: null,
          qualifiers: { diameter: "DN25", scope: "Logements" }, synonyms: [] },
        { id: "vanne", label: "Vanne", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
      ] }],
    } as unknown as ItemTemplateDefinition;
    function Three() {
      const [current, setCurrent] = useState(three);
      return <ItemTemplateFamilies definition={current} setDefinition={setCurrent} />;
    }
    render(<Three />);
    const first = screen.getByRole("row", { name: "Poste red-20" });
    expect(within(first).getByText("Réseau EF")).toBeVisible();
    expect(within(first).getByText("Matériau Inox 316L serti")).toBeVisible();
    expect(within(first).getByText("DN20")).toBeVisible();
    expect(within(first).getByText("Réseau EF").closest("p")).toHaveTextContent("Discriminants : Réseau EF, Matériau Inox 316L serti, DN20");
    // Focused, the designation is described by its chips: the lines are told apart by more than their identifier.
    expect(screen.getByRole("textbox", { name: "Désignation du poste red-20" }))
      .toHaveAccessibleDescription("Discriminants : Réseau EF, Matériau Inox 316L serti, DN20");
    expect(screen.getByRole("textbox", { name: "Désignation du poste vanne" })).not.toHaveAttribute("aria-describedby");
    const second = screen.getByRole("row", { name: "Poste red-25" });
    expect(within(second).getByText("DN25").closest("p")).toHaveTextContent("Discriminants : DN25, Périmètre Logements");
    expect(within(second).queryByText("Réseau EF")).toBeNull();
    expect(within(screen.getByRole("row", { name: "Poste vanne" })).queryByText(/^Discriminants :/)).toBeNull();
  });

  it("names the synonyms in their column, and opens the line's discriminants and synonyms from it", () => {
    const two = { ...definition, families: [{ ...definition.families[0]!, lines: [{ ...definition.families[0]!.lines[0]!, synonyms: ["Cuivre 22", "Cu 22"] }] }] };
    function Two() {
      const [current, setCurrent] = useState(two);
      return <ItemTemplateFamilies definition={current} setDefinition={setCurrent} usedLineIds={["cu-22"]} />;
    }
    render(<Two />);
    expect(screen.getByRole("columnheader", { name: "Synonymes" })).toBeVisible();
    const details = screen.getByRole("button", { name: /^Discriminants et synonymes du poste cu-22/ });
    expect(details).toHaveTextContent("2 synonymes");
    fireEvent.click(details);
    expect(details).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("textbox", { name: "Synonymes du poste cu-22" })).toHaveValue("Cuivre 22, Cu 22");
    expect(screen.getByRole("textbox", { name: "Réseau du poste cu-22" })).toHaveValue("EF");
    // One word for the material, in the detail as on the chips.
    expect(screen.getByRole("textbox", { name: "Matériau du poste cu-22" })).toHaveValue("Cuivre");
    expect(screen.queryByText("Matière")).toBeNull();
  });

  it("keeps a designation on one line: Enter adds none, and a pasted line break becomes a space", () => {
    render(<Editor />);
    const designation = screen.getByRole("textbox", { name: "Désignation du poste cu-22" });
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    designation.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    const composing = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, isComposing: true });
    designation.dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(false);
    fireEvent.change(designation, { target: { value: "Tube cuivre\nØ 22" } });
    expect(screen.getByRole("textbox", { name: "Désignation du poste cu-22" })).toHaveValue("Tube cuivre Ø 22");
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

  it("shows each line's reference in the costing bible in its row, editable, and drops it when cleared", () => {
    const seen: ItemTemplateDefinition[] = [];
    const latest = () => seen.at(-1)!;
    function Watched() {
      const [current, setCurrent] = useState(definition);
      useEffect(() => { seen.push(current); }, [current]);
      return <ItemTemplateFamilies definition={current} setDefinition={setCurrent} usedLineIds={["cu-22"]} />;
    }
    render(<Watched />);
    const line = screen.getByRole("row", { name: "Poste cu-22" });
    const reference = within(line).getByRole("textbox", { name: "Référence du poste cu-22" });
    expect(reference).toHaveValue("");
    fireEvent.change(reference, { target: { value: "K_TuyCuDi_22" } });
    expect(latest().families[0]!.lines[0]!.reference).toBe("K_TuyCuDi_22");
    fireEvent.change(reference, { target: { value: "" } });
    expect(JSON.stringify(latest().families[0]!.lines[0])).not.toContain("reference");
  });

  it("opens a line the assistant prepared, marked to be checked", () => {
    render(<Editor prepared={new Set(["cu-22"])} />);
    expect(screen.getByRole("button", { name: "Discriminants et synonymes du poste cu-22 : 1 synonyme" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Préparé par l’assistant · à vérifier")).toBeVisible();
  });

  it("keeps the mark of a prepared line when its details are folded", () => {
    render(<Editor prepared={new Set(["cu-22"])} />);
    fireEvent.click(screen.getByRole("button", { name: "Discriminants et synonymes du poste cu-22 : 1 synonyme" }));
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

  it("reads in English: the synonyms counted, the chips' names translated and the member's values as written", async () => {
    vi.stubGlobal("fetch", async (url: string) => new Response(readFileSync(resolve("public", "." + url), "utf8")));
    localStorage.setItem("mergeone.ui.language", "en");
    try {
      const english: ItemTemplateDefinition = { ...definition, families: [{ ...definition.families[0]!, lines: [{ ...definition.families[0]!.lines[0]!,
        qualifiers: { network: "EF", material: "Cuivre écroui", diameter: "DN22", scope: "Logements" }, synonyms: ["Cuivre 22", "Cu 22"] }] }] };
      function English() {
        const [current, setCurrent] = useState(english);
        return <ItemTemplateFamilies definition={current} setDefinition={setCurrent} usedLineIds={["cu-22"]} />;
      }
      render(<UiLanguageProvider><English /></UiLanguageProvider>);
      await waitFor(() => expect(document.documentElement.lang).toBe("en"));
      const line = screen.getByRole("row", { name: "Poste cu-22" });
      expect(within(line).getByText("2 synonyms")).toBeVisible();
      for (const chip of ["Network EF", "Material Cuivre écroui", "DN22", "Perimeter Logements"]) expect(within(line).getByText(chip)).toBeVisible();
      expect(screen.getByRole("textbox", { name: "Désignation du poste cu-22" }))
        .toHaveAccessibleDescription("Distinguishing features: Network EF, Material Cuivre écroui, DN22, Perimeter Logements");
    } finally {
      vi.unstubAllGlobals();
      localStorage.removeItem("mergeone.ui.language");
    }
  });
});
