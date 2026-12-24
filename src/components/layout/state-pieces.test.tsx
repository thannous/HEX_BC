import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ColumnHeaderHelp } from "@/components/estimates/components/ColumnHeaderHelp";
import { JourneyHelp } from "@/components/journey/JourneyPage";
import { EmptyState } from "@/components/layout/empty-state";
import { ErrorState } from "@/components/layout/error-state";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { DefinitionList } from "@/components/ui/definition-list";
import { NotFilled } from "@/components/ui/not-filled";

afterEach(cleanup);

describe("states of a screen", () => {
  it("gives an empty list its title and its way out", () => {
    render(<EmptyState title="Aucun prix" action={<Button>Ajouter un prix</Button>} />);
    expect(screen.getByRole("heading", { name: "Aucun prix" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Ajouter un prix" })).toBeVisible();
  });

  it("announces a failure and tries again", async () => {
    const onRetry = vi.fn();
    render(<ErrorState title="Les prix n’ont pas été lus" onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Les prix n’ont pas été lus");
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("holds the way out of an alert in the alert", async () => {
    const onRetry = vi.fn();
    render(<Alert variant="danger" action={<Button size="sm" variant="outline" onClick={onRetry}>Réessayer</Button>}>Connexion interrompue.</Alert>);
    expect(screen.getByRole("alert")).toHaveTextContent("Connexion interrompue.");
    await userEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("reads a missing value in words", () => {
    render(<table><tbody><tr><td><NotFilled /></td><td><NotFilled label="Validité non définie" /></td></tr></tbody></table>);
    expect(screen.getByRole("cell", { name: "Non renseigné" })).toHaveTextContent("—");
    expect(screen.getByRole("cell", { name: "Validité non définie" })).toBeVisible();
  });
});

describe("what a screen folds away", () => {
  it("leaves out the counts at zero, not a measured zero", () => {
    const { container, rerender } = render(<DefinitionList hideZeros items={[
      { term: "Sans preuve", value: 0 }, { term: "Écartés", value: "0" }, { term: "Anomalies", value: 3 }, { term: "Écart", value: "0 ml" },
    ]} />);
    expect(screen.getAllByRole("term").map((term) => term.textContent)).toEqual(["Anomalies", "Écart"]);
    rerender(<DefinitionList hideZeros items={[{ term: "Écartés", value: 0 }]} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("opens a column's help from its header", async () => {
    render(<ColumnHeaderHelp label="K FO" tooltip="Coefficient de vente de la fourniture." />);
    await userEvent.click(screen.getByRole("button", { name: "Aide : K FO" }));
    expect(await screen.findByText("Coefficient de vente de la fourniture.")).toBeVisible();
  });

  it("opens the journey's help", async () => {
    render(<JourneyHelp summary="Comment s’organise un métré ?"><p>Préparer, puis vérifier.</p></JourneyHelp>);
    expect(screen.getByText("Préparer, puis vérifier.")).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Comment s’organise un métré ?" }));
    expect(screen.getByText("Préparer, puis vérifier.")).toBeVisible();
  });
});
