import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import type { CoverageTargetFact } from "@/lib/estimates/source-coverage-contracts";
import { CoverageFact } from "./CoverageFacts";

afterEach(cleanup);

const line = { itemId: "i", title: "Essais", nature: "supply_only" as const, productId: null, parentId: null };

it.each([
  ["a priced line", 4, "ml", 0.5, "4 ml · 0,5 h"],
  ["a line of supply alone", 4, "ml", 0, "4 ml · 0 h"],
  ["a line set aside without a quantity", 0, "inclus", 0, "Inclus"],
  ["a line set aside with a quantity", 4, "hors lot", 0, "Hors lot · quantité 4"],
  ["an engine 1 mention with hours", 1, "compris", 2, "Inclus · quantité 1 · 2 h"],
  ["a line without a quantity or a unit", null, null, null, "Quantité non précisée Unité non précisée"],
])("writes the amount of %s", (_, quantity, unit, hours, expected) => {
  render(<CoverageFact fact={{ ...line, kind: "line", quantity, unit, hours } as CoverageTargetFact} />);
  expect(screen.getByText(expected)).toBeTruthy();
});

it("writes the status of the line of a component", () => {
  render(<CoverageFact fact={{ kind: "component", itemId: "i", applicationId: "a", snapshotId: "s", componentId: "C1", title: "Coquille",
    unit: "m", quantity: 4, componentType: "material", parent: { ...line, quantity: 4, unit: "hors lot", hours: 0 } } as CoverageTargetFact} />);
  expect(screen.getByText("Composant appliqué dans Essais · parent : Hors lot · quantité 4")).toBeTruthy();
});
