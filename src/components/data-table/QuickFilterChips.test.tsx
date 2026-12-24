import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { QuickFilterChips } from "@/components/data-table/QuickFilterChips";

it("applies or clears the filter of a counter, the table's controls outside the group", async () => {
  const user = userEvent.setup();
  const toggle = vi.fn();
  render(<QuickFilterChips onToggle={toggle} trailing={<button type="button">Colonnes</button>} chips={[
    { id: "draft", label: "Brouillons", count: 12, active: true },
    { id: "archived", label: "Archivés", count: undefined, active: false },
  ]} />);
  const filters = within(screen.getByRole("group", { name: "Filtres rapides" }));
  expect(filters.getByRole("button", { name: "Brouillons 12" })).toHaveAttribute("aria-pressed", "true");
  await user.click(filters.getByRole("button", { name: "Brouillons 12" }));
  expect(toggle).toHaveBeenLastCalledWith("draft", true);
  await user.click(filters.getByRole("button", { name: "Archivés …" }));
  expect(toggle).toHaveBeenLastCalledWith("archived", false);
  expect(filters.queryByRole("button", { name: "Colonnes" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Colonnes" })).toBeEnabled();
});
