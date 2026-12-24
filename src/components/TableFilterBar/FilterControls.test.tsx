import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { FilterControls } from "./FilterControls";
import type { FilterConfig, FilterState } from "./types";

/**
 * Failure modes guarded here (« Filtres »):
 *  1. a filter folded in the button can no longer be found or applied;
 *  2. a filter narrows the table and nothing says so until the menu is opened;
 *  3. a choice already shown by a counter above the table is said twice.
 */

const choices = [{ value: "a", label: "Actifs" }, { value: "z", label: "Archivés" }];

function Harness({ shownElsewhere = false, initial = {} }: { shownElsewhere?: boolean; initial?: FilterState }) {
  const [state, setState] = useState<FilterState>(initial);
  const filters: FilterConfig[] = [
    { type: "multi-select", key: "family", label: "Famille", placeholder: "", options: [{ value: "t", label: "Tubes" }] },
    { type: "multi-select", key: "status", label: "Statut", placeholder: "", options: choices, secondary: true, shownElsewhere },
    { type: "select", key: "unit", label: "Unité", placeholder: "", options: [{ value: "ml", label: "ml" }], secondary: true },
  ];
  const set = (key: string, value: FilterState[string]) => setState((current) => ({ ...current, [key]: value }));
  return <FilterControls filters={filters} filterState={state} onChange={set} onClear={(filter) => set(filter.key, "")} />;
}

afterEach(cleanup);

describe("FilterControls", () => {
  it("folds the secondary filters, applies them, and shows the applied ones outside the menu (1, 2)", async () => {
    const user = userEvent.setup({ delay: null });
    render(<Harness />);
    expect(screen.getByRole("button", { name: "Filtrer par Famille" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Filtrer par Statut" })).not.toBeInTheDocument();

    const folded = screen.getByRole("button", { name: "Filtres" });
    await user.click(folded);
    await user.click(await screen.findByRole("menuitemcheckbox", { name: "Archivés" }));
    await user.click(screen.getByRole("menuitem", { name: "ml" }));
    await user.keyboard("{Escape}");

    expect(folded).toHaveTextContent("Filtres2");
    expect(folded).toHaveAccessibleDescription("Statut, Unité");
    expect(screen.getByRole("button", { name: "Filtrer par Statut" })).toHaveTextContent("Archivés");
    expect(screen.getByRole("button", { name: "Filtrer par Unité" })).toHaveTextContent("ml");
  });

  it("counts a choice a counter already shows, without a second control for it (2, 3)", () => {
    render(<Harness shownElsewhere initial={{ status: ["z"] }} />);
    expect(screen.getByRole("button", { name: "Filtres" })).toHaveTextContent("Filtres1");
    expect(screen.queryByRole("button", { name: "Filtrer par Statut" })).not.toBeInTheDocument();
  });
});
