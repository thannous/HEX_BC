import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { JourneyPageHeader, JourneySectionHeader } from "./JourneyPage";

afterEach(cleanup);

describe("JourneyPageHeader", () => {
  it("says what the page belongs to in a meta line before the title, the heading keeping its exact name", () => {
    render(<JourneyPageHeader meta="Affaire fictive · AF-001" title="Métrés" stage="Étude" context="Une phrase de contexte." />);
    const meta = screen.getByText("Affaire fictive · AF-001");
    const heading = screen.getByRole("heading", { level: 1, name: "Métrés" });
    // Read before the title: it precedes the heading in the document's order.
    expect(meta.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(meta).not.toContainElement(heading);
    expect(screen.getByText("Étude")).toBeInTheDocument();
  });

  it("renders no meta line when the page gives none", () => {
    const { container } = render(<JourneyPageHeader title="Affaires" />);
    expect(screen.getByRole("heading", { level: 1, name: "Affaires" })).toBeInTheDocument();
    expect(container.querySelector("header")?.querySelectorAll("p")).toHaveLength(0);
  });
});

describe("JourneySectionHeader", () => {
  it("names a section of the page under its title, with its tag, its facts and its actions", () => {
    render(
      <JourneySectionHeader title="Points à traiter" headingId="points" tag={<span>Consultation uniquement</span>}
        context={<p>3 points ouverts</p>} actions={<button type="button">Actions du registre</button>} />,
    );
    const heading = screen.getByRole("heading", { level: 2, name: "Points à traiter" });
    expect(heading).toHaveAttribute("id", "points");
    expect(screen.getByText("Consultation uniquement")).toBeVisible();
    expect(screen.getByText("3 points ouverts")).toBeVisible();
    expect(screen.getByRole("button", { name: "Actions du registre" })).toBeVisible();
  });

  it("is never the page's title", () => {
    render(<JourneySectionHeader title="Métrés" />);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "Métrés" })).toBeInTheDocument();
  });
});
