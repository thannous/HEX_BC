import { act, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { basinLine } from "@/lib/takeoff/item-detail.test-fixtures";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";

import { AtelierPostePanel, AtelierSheetTabs } from "./AtelierFrameParts";
import { useAtelierPanels } from "./atelier-layout";

// Fictional posts of a fictional affaire.
const measured = (extra: Partial<ItemTableResponseLine> = {}): ItemTableResponseLine => ({
  ...basinLine,
  label: "Lavabo PMR",
  sectionPath: ["Plomberie", "Appareils sanitaires"],
  decision: "pending",
  state: "measured",
  observed: { quantity: 12, unit: "u", partial: false },
  reference: null,
  expectedUnit: "u",
  coverage: { ...basinLine.coverage, expected: 1, answered: 1 },
  gap: null,
  ...extra,
});

function details() {
  return Object.fromEntries(screen.getAllByRole("term").map(term => [term.textContent, term.nextElementSibling?.textContent]));
}

describe("the post's panel of the workshop", () => {
  it("says the decision, the lot, the post and what the plan measures, without a DPGF to compare with", () => {
    render(<AtelierPostePanel line={measured()} listOrigin="template" wholeAffaire sheet="Plan RDC · p. 2" />);
    expect(screen.getByText("À décider")).toBeVisible();
    expect(screen.getByText("Plomberie › Appareils sanitaires")).toBeVisible();
    expect(screen.getByText("Lavabo PMR")).toBeVisible();
    expect(screen.getByText("12")).toBeVisible();
    expect(details()).toEqual({ "Mesuré sur plan": "12 u", Feuille: "Plan RDC · p. 2" });
  });

  it("sets the DPGF beside the measure, and their gap on the whole affaire, to check when the guard asks", () => {
    render(<AtelierPostePanel line={measured({ reference: { quantity: 10, dpgfReference: "3.1.2" },
      gap: { requiresReview: true } as ItemTableResponseLine["gap"] })} listOrigin="dpgf" wholeAffaire sheet={null} />);
    expect(details()).toEqual({ "Mesuré sur plan": "12 u", "Prévu à la DPGF": "10 u", Écart: "2 u de plus · +20 %" });
    expect(screen.getByText("2 u de plus · +20 %")).toHaveAttribute("data-tone", "warning");
  });

  it("says no gap for a post read on one plan, another perimeter than the DPGF's", () => {
    render(<AtelierPostePanel line={measured({ reference: { quantity: 10, dpgfReference: null } })} listOrigin="dpgf"
      wholeAffaire={false} sheet={null} />);
    expect(details()).toEqual({ "Mesuré sur plan": "12 u", "Prévu à la DPGF": "10 u" });
  });

  it("shows a dash for a post the plan has not measured", () => {
    render(<AtelierPostePanel line={measured({ observed: null, decision: "none" })} listOrigin={null} wholeAffaire sheet={null} />);
    expect(screen.getByText("Rien à décider")).toBeVisible();
    expect(details()).toEqual({ "Mesuré sur plan": "—" });
  });
});

describe("the post's sheets", () => {
  it("names each sheet by its plan and page, and opens another one as a post's row does", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<AtelierSheetTabs value="a:2" onSelect={onSelect} sheets={[
      { value: "a:2", plan: "Plan RDC", page: 2 }, { value: "a:7", plan: "Plan RDC", page: 7 },
    ]} />);
    const sheets = screen.getByRole("tablist", { name: "Feuilles du poste" });
    expect(within(sheets).getByRole("tab", { name: "Plan RDC · page 2" })).toHaveAttribute("aria-selected", "true");
    await user.click(within(sheets).getByRole("tab", { name: "Plan RDC · page 2" }));
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(within(sheets).getByRole("tab", { name: "Plan RDC · page 7" }));
    expect(onSelect).toHaveBeenCalledWith("a:7");
  });

  // ATELIER02: a stale bookmark names a page the answer does not designate; selecting a neighbour opened another sheet.
  it("selects no sheet, and opens none, for a sheet the address names that is none of the post's", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<AtelierSheetTabs value="a:1" onSelect={onSelect} sheets={[
      { value: "a:2", plan: "Plan RDC", page: 2 }, { value: "a:7", plan: "Plan RDC", page: 7 },
    ]} />);
    const sheets = screen.getByRole("tablist", { name: "Feuilles du poste" });
    for (const tab of within(sheets).getAllByRole("tab")) expect(tab).toHaveAttribute("aria-selected", "false");
    await act(async () => undefined);
    expect(onSelect).not.toHaveBeenCalled();
    await user.click(within(sheets).getByRole("tab", { name: "Plan RDC · page 2" }));
    expect(onSelect).toHaveBeenCalledWith("a:2");
  });
});

describe("the workshop's panels", () => {
  it("opens what the width allows until the member chooses, and forgets the choices on a new visit", () => {
    const { result, rerender } = renderHook(({ layout }) => useAtelierPanels(layout), {
      initialProps: { layout: "wide" as "wide" | "columns" | "overlay" },
    });
    expect(result.current.panels.open).toEqual({ posts: true, networks: true, settings: false, poste: true });
    rerender({ layout: "columns" });
    expect(result.current.panels.open).toEqual({ posts: true, networks: false, settings: false, poste: false });
    rerender({ layout: "overlay" });
    expect(Object.values(result.current.panels.open).some(Boolean)).toBe(false);

    act(() => result.current.panels.set("poste", true));
    expect(result.current.panels.open.poste).toBe(true);
    rerender({ layout: "wide" });
    act(() => result.current.panels.set("posts", false));
    expect(result.current.panels.open).toEqual({ posts: false, networks: true, settings: false, poste: true });

    act(() => result.current.reset());
    expect(result.current.panels.open).toEqual({ posts: true, networks: true, settings: false, poste: true });
  });
});
