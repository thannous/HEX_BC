import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { JourneyPageHeader } from "./JourneyPage";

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
