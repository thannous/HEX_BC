import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { FilterPill, FilterRow, SortControl } from "@/components/TableFilterBar";

const noop = () => undefined;
const material = { type: "multi-select" as const, key: "material", label: "Matière", placeholder: "Matière",
  options: [{ value: "cu", label: "Cuivre" }, { value: "ac", label: "Acier" }] };

describe("FilterRow", () => {
  it("holds filters and one count without a search field", () => {
    render(<FilterRow count="3 sur 12 devis"><label><input type="checkbox" /> Mes devis</label></FilterRow>);
    expect(screen.getByRole("group", { name: "Filtres" })).toContainElement(screen.getByRole("checkbox", { name: "Mes devis" }));
    expect(screen.getByRole("status")).toHaveTextContent("3 sur 12 devis");
    expect(screen.queryByRole("search")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers the way back to the whole list while a filter is applied", async () => {
    const user = userEvent.setup();
    const clear = vi.fn();
    render(<FilterRow count="3 sur 12 devis" onClear={clear}><span>Statut</span></FilterRow>);
    await user.click(screen.getByRole("button", { name: "Effacer tous les filtres" }));
    expect(clear).toHaveBeenCalledOnce();
  });
});

describe("FilterPill", () => {
  it("names what it filters, and says the number of choices once", () => {
    const { rerender } = render(<FilterPill config={material} value={[]} onChange={noop} onClear={noop} />);
    const filter = screen.getByRole("button", { name: "Filtrer par Matière" });
    expect(filter).toHaveTextContent("Matière");
    rerender(<FilterPill config={material} value={["cu", "ac"]} onChange={noop} onClear={noop} />);
    expect(filter.textContent).toBe("Matière2");
    expect(filter).toHaveAccessibleName("Filtrer par Matière");
    expect(filter).toHaveAccessibleDescription("Cuivre, Acier");
    rerender(<FilterPill config={material} value={["ac"]} onChange={noop} onClear={noop} />);
    expect(filter).toHaveTextContent("Acier");
  });
});

describe("SortControl", () => {
  it("says no order until one is chosen", () => {
    render(<SortControl options={[{ key: "date", label: "Date" }]} value={null} onSortChange={noop} onDirectionToggle={noop} />);
    expect(screen.getByRole("button", { name: "Trier par" })).toBeVisible();
  });
});
