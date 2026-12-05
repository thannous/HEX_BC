import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";

import { CellInput } from "@/components/ui/cell-input";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { RegisterCard, RegisterCardNote, RegisterTableScroll } from "@/components/ui/register-card";
import { RegisterPageHeader } from "@/components/ui/register-page-header";
import { StackedBarSwatch } from "@/components/ui/stacked-bar";
import { StickyActionBar } from "@/components/ui/sticky-action-bar";

// Fictional pages, families and figures.

describe("RegisterPageHeader", () => {
  it("gives the page one heading, named by its title alone, with its meta, tag and actions beside it", () => {
    render(
      <RegisterPageHeader
        meta="Administration · Métré"
        title="Gabarit de postes"
        tag={<span>Version 3 · publiée</span>}
        description="Les postes proposés aux affaires."
        actions={<button type="button">Actualiser</button>}
      />,
    );
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveAccessibleName("Gabarit de postes");
    expect(screen.getByText("Administration · Métré")).toBeVisible();
    expect(screen.getByText("Version 3 · publiée")).toBeVisible();
    expect(screen.getByRole("button", { name: "Actualiser" })).toBeVisible();
  });
});

describe("RegisterCard", () => {
  it("is a section named by its title, its fact and foot inside it", () => {
    render(
      <RegisterCard title="Réseaux" fact="8 postes" footer={<button type="button">Ajouter à Réseaux</button>}>
        <p>Contenu</p>
      </RegisterCard>,
    );
    const card = screen.getByRole("region", { name: "Réseaux" });
    expect(within(card).getByRole("heading", { level: 2, name: "Réseaux" })).toBeVisible();
    expect(within(card).getByText("8 postes")).toBeVisible();
    expect(within(card).getByRole("button", { name: "Ajouter à Réseaux" })).toBeVisible();
  });

  it("without a title, adds no heading nor name of its own and opens on its controls", () => {
    render(
      <section aria-label="Points à traiter">
        <RegisterCard flush actions={<><button type="button">Tous</button><button type="button">Filtres</button></>}>
          <p>Contenu</p>
        </RegisterCard>
      </section>,
    );
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getAllByRole("region")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Tous" })).toBeVisible();
    expect(screen.getByText("Contenu")).toBeVisible();
  });

  it("takes a lower heading level inside a page section", () => {
    render(<RegisterCard title="Robinetterie" headingLevel={3}>Contenu</RegisterCard>);
    expect(screen.getByRole("heading", { level: 3, name: "Robinetterie" })).toBeVisible();
  });
});

describe("RegisterTableScroll and RegisterCardNote", () => {
  it("lets a wide table scroll in a named region reachable by keyboard", () => {
    render(
      <RegisterTableScroll label="Postes de Réseaux">
        <table><tbody><tr><td>Tube</td></tr></tbody></table>
      </RegisterTableScroll>,
    );
    const region = screen.getByRole("region", { name: "Postes de Réseaux" });
    expect(region).toHaveAttribute("tabindex", "0");
    expect(within(region).getByRole("table")).toBeVisible();
  });

  it("says an empty block in one sentence", () => {
    render(<RegisterCardNote role="alert">Aucune erreur sur la période.</RegisterCardNote>);
    expect(screen.getByRole("alert")).toHaveTextContent(/^Aucune erreur sur la période\.$/);
  });
});

describe("StickyActionBar", () => {
  it("is a named region whose state is read out when it changes", () => {
    render(
      <StickyActionBar label="Publication du gabarit" status="Aucun brouillon enregistré.">
        <button type="button">Publier la version 2</button>
      </StickyActionBar>,
    );
    const bar = screen.getByRole("region", { name: "Publication du gabarit" });
    expect(within(bar).getByText("Aucun brouillon enregistré.")).toHaveAttribute("aria-live", "polite");
    expect(within(bar).getByRole("button", { name: "Publier la version 2" })).toBeVisible();
  });
});

describe("CellInput", () => {
  function Cell() {
    const [value, setValue] = useState("Tube cuivre Ø 22");
    return <CellInput aria-label="Désignation du poste cu-22" value={value} onChange={(event) => setValue(event.target.value)} />;
  }

  it("is named by its label, edits its value and keeps the whole value in its title", () => {
    render(<Cell />);
    const field = screen.getByRole("textbox", { name: "Désignation du poste cu-22" });
    expect(field).toHaveAttribute("title", "Tube cuivre Ø 22");
    fireEvent.change(field, { target: { value: "Tube cuivre Ø 28" } });
    expect(field).toHaveValue("Tube cuivre Ø 28");
    expect(field).toHaveAttribute("title", "Tube cuivre Ø 28");
  });

  it("holds its column to the whole value when fitted, with a copy assistive technologies do not read", () => {
    const { container } = render(<CellInput fit aria-label="Désignation du poste cu-22" value="Tube cuivre Ø 22" onChange={() => undefined} />);
    expect(screen.getByRole("textbox", { name: "Désignation du poste cu-22" })).toHaveValue("Tube cuivre Ø 22");
    const copy = container.querySelector('[data-slot="cell-input-fit-copy"]');
    expect(copy).toHaveAttribute("aria-hidden", "true");
    expect(copy).toHaveTextContent("Tube cuivre Ø 22");
    expect(screen.queryByText("Tube cuivre Ø 22")).toBe(copy);
  });

  it("has no title when empty", () => {
    render(<CellInput aria-label="Unité" value="" onChange={() => undefined} />);
    expect(screen.getByRole("textbox", { name: "Unité" })).not.toHaveAttribute("title");
  });
});

describe("KeyFigureGrid and KeyFigure tone", () => {
  it("shows each figure with its label, and marks the state a figure tells", () => {
    const { container } = render(
      <KeyFigureGrid>
        <KeyFigure size="atelier" label="Taux de succès" value="72 %" tone="warning" />
        <KeyFigure size="atelier" label="Total extractions" value="14" />
      </KeyFigureGrid>,
    );
    expect(screen.getByText("Taux de succès")).toBeVisible();
    expect(screen.getByText("72 %")).toBeVisible();
    const figures = container.querySelectorAll('[data-slot="key-figure"]');
    expect(figures[0]).toHaveAttribute("data-tone", "warning");
    expect(figures[1]).not.toHaveAttribute("data-tone");
  });
});

describe("StackedBarSwatch", () => {
  it("is hidden from assistive technologies: the legend's word names the part", () => {
    const { container } = render(<span><StackedBarSwatch tone="ink" />Input</span>);
    expect(container.querySelector('[data-segment="ink"]')).toHaveAttribute("aria-hidden", "true");
    expect(container).toHaveTextContent(/^Input$/);
  });
});
