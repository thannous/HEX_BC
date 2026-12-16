import { act, cleanup, render, renderHook, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { basinLine } from "@/lib/takeoff/item-detail.test-fixtures";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";

import { AtelierCompactTrail, atelierPostPick, AtelierPostePanel, AtelierSheetTabs, AtelierTopStart, useAtelierSheetFocus } from "./AtelierFrameParts";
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
    cleanup();
    // N60: once the poste is decided, its gap is still said, no longer an alert.
    render(<AtelierPostePanel line={measured({ decision: "accepted", reference: { quantity: 10, dpgfReference: "3.1.2" },
      gap: { requiresReview: true } as ItemTableResponseLine["gap"] })} listOrigin="dpgf" wholeAffaire sheet={null} />);
    expect(screen.getByText("2 u de plus · +20 %")).not.toHaveAttribute("data-tone", "warning");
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

  it("distinguishes adjacent drawing revisions without losing the full accessible name", () => {
    const plan = "EXE-CVC-LOT17-DISTRIBUTION-SECONDAIRE-NIVEAU02-ZONE";
    const sheets = ["01-A", "02-B"].map(value => ({ value, plan: `${plan}-${value}.pdf`, page: 2 }));
    render(<AtelierSheetTabs value="01-A" onSelect={vi.fn()} sheets={sheets} />);
    for (const sheet of sheets) {
      const name = `${sheet.plan} · page 2`;
      const tab = screen.getByRole("tab", { name });
      expect(tab).toHaveAttribute("title", name);
      expect(tab).toHaveTextContent(`${sheet.value}.pdf`);
      expect(tab).toHaveTextContent("…");
    }
  });

  it("distinguishes drawings of the same page that differ only in the middle on touch screens", () => {
    const sheets = ["NORD", "SUD"].map(value => ({ value, plan: `EXE-CVC-${value}-CANALISATION-REV-A.pdf`, page: 2 }));
    render(<AtelierSheetTabs value="NORD" onSelect={vi.fn()} sheets={sheets} />);
    const tabs = sheets.map(({ plan }) => screen.getByRole("tab", { name: `${plan} · page 2` }));
    expect(tabs[0].textContent).not.toEqual(tabs[1].textContent);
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

// Sixth review of the frame: the sheet picked in « Liste des postes » was kept before the leave guard answered, so a refused leave
// left it armed; and a picked sheet that ends without the list (its plan unavailable) gave the keyboard to nobody.
describe("the keyboard as the workshop shows another sheet", () => {
  const first = { itemId: "poste-a", answerId: "lecture-a", page: 1 };
  const picked = { itemId: "poste-b", answerId: "lecture-b", page: 2 };
  function Workshop({ shown, leave, waiting = false, postsShown = true }: {
    shown: typeof first; leave: () => boolean; waiting?: boolean; postsShown?: boolean;
  }) {
    const heading = useRef<HTMLHeadingElement>(null);
    const focus = useAtelierSheetFocus(heading, { workshop: true, shown: atelierPostPick(shown), waiting, postsShown });
    return <>
      <h1 ref={heading} tabIndex={-1}>Atelier de métré</h1>
      <button type="button" onClick={() => focus.pick(picked, leave)}>Poste B</button>
    </>;
  }
  const heading = () => screen.getByRole("heading", { name: "Atelier de métré" });

  it("keeps nothing of a pick whose leave was refused: the sheet reached later another way focuses the heading", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Workshop shown={first} leave={() => false} />);
    expect(heading()).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Poste B" }));
    // The same sheet, opened from its tab once the work under way was settled.
    rerender(<Workshop shown={picked} leave={() => false} />);
    expect(heading()).toHaveFocus();
  });

  it("gives the keyboard to the heading when the sheet picked ends without the list, and only then", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Workshop shown={first} leave={() => true} />);
    await user.click(screen.getByRole("button", { name: "Poste B" }));
    // Its plan still loading: the list may come, nobody takes the keyboard yet.
    rerender(<Workshop shown={picked} leave={() => true} waiting postsShown={false} />);
    expect(heading()).not.toHaveFocus();
    // Its plan unavailable: no list will come.
    rerender(<Workshop shown={picked} leave={() => true} postsShown={false} />);
    expect(heading()).toHaveFocus();
  });
});

// The workshop's trail starts its top row, before the post's sheets: one row with them, no line of its own over the plan.
describe("the start of the workshop's top row", () => {
  it("holds the trail, then the sheets", () => {
    render(<AtelierTopStart
      trail={<AtelierCompactTrail><a href="#affaires">Affaires</a><span aria-hidden="true">/</span><span aria-current="page">Atelier de métré</span></AtelierCompactTrail>}
      sheets={<AtelierSheetTabs sheets={[{ value: "a:2", plan: "Plan fictif.pdf", page: 2 }]} value="a:2" onSelect={vi.fn()} />} />);
    const trail = screen.getByRole("navigation", { name: "Fil d’Ariane de l’Atelier" });
    const sheets = screen.getByRole("tablist", { name: "Feuilles du poste" });
    // One row: the trail and the sheets in the same container.
    expect(trail.parentElement).toContainElement(sheets);
    expect(trail.compareDocumentPosition(sheets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(trail).getByRole("link", { name: "Affaires" })).toHaveAttribute("href", "#affaires");
  });
});
