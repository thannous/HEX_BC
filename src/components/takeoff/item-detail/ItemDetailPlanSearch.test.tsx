import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// « Rechercher dans le plan » in the review of a plan: in a field test, « Trouver dans les
// pièces » opened a measure, and the workshop's search was nowhere on the poste's screen. Ways it fails, written before
// the code: no way to open it from the review (no window, Ctrl+F the browser's); a hit on another page of the plan
// brings nothing; the hit is not marked on the plan.

const { opened, pageTexts } = vi.hoisted(() => ({
  opened: [] as string[],
  /** The text layer of each page of the fictional plan, as readPlanTexts gives it (page shown, top-left origin). */
  pageTexts: new Map<number, Array<{ str: string; x: number; y: number }>>(),
}));
vi.mock("@/lib/takeoff/plan-pdf-client", () => ({
  openPlanPdf: async (url: string) => {
    opened.push(url);
    return { promise: Promise.resolve({ getPage: async (page: number) => ({ page, cleanup: () => undefined }) }), destroy: async () => undefined };
  },
  readPlanTexts: async ({ page }: { page: number }) => ({
    texts: (pageTexts.get(page) ?? []).map(({ str, x, y }) => ({ str, x, y, width: str.length * 5, height: 8, angle: 0 })),
    width: 1000, height: 500,
  }),
}));

import type { ItemDetailPageFrame, ItemDetailPlan } from "./ItemDetailPlanPane";
import { useItemDetailPlanSearch } from "./ItemDetailPlanSearch";

type FakePlan = { view: unknown; page: number; pageCount: number | null; onPage: ReturnType<typeof vi.fn>; bringOn: ReturnType<typeof vi.fn> };

let serial = 0;
function fakePlan(overrides: Partial<FakePlan> = {}): FakePlan {
  serial += 1;
  return {
    // A fresh copy per test: the index is kept per copy for the page's life.
    view: { plan: { name: "R+1 Z2 fictif.pdf" }, document: { kind: "attested", href: `/api/fictif/plan-${serial}.pdf` } },
    page: 1, pageCount: 2, onPage: vi.fn(), bringOn: vi.fn(), ...overrides,
  };
}

const frameOf = (page: number) => ({ page, size: { width: 1000, height: 500 }, scale: 2 }) as unknown as ItemDetailPageFrame;

function Review({ plan }: { plan: FakePlan }) {
  const [open, setOpen] = useState(false);
  const search = useItemDetailPlanSearch({ plan: plan as unknown as ItemDetailPlan, enabled: true, open, onOpen: () => setOpen(true) });
  return (
    <>
      {search.offered ? <button type="button" onClick={() => setOpen(true)}>Rechercher dans le plan</button> : null}
      {open ? <section aria-label="Panneau de recherche">{search.panel}</section> : null}
      <output aria-label="Résultats">{search.count ?? ""}</output>
      <section aria-label="Liste des postes"><button type="button">Poste EU Ø100</button></section>
      {/* The plan's frame, marked as ItemDetailPlanFrame marks it: its canvas takes no focus. */}
      <div data-testid="page" data-plan-search-scope="">{search.mark(frameOf(plan.page))}</div>
    </>
  );
}

/** Ctrl+F (or ⌘+F) pressed with the focus on `target`: the event, to tell whether the plan's search took it. */
function find(target: Element, keys: KeyboardEventInit = { ctrlKey: true }) {
  const event = new KeyboardEvent("keydown", { key: "f", bubbles: true, cancelable: true, ...keys });
  act(() => { target.dispatchEvent(event); });
  return event;
}

const settle = () => act(async () => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
});

afterEach(() => {
  opened.length = 0;
  pageTexts.clear();
});

describe("useItemDetailPlanSearch", () => {
  it("opens with Ctrl+F on the review of a plan, tells EU from EV, and brings the hit on the page shown into view, marked", async () => {
    pageTexts.set(1, [{ str: "EU - PVC Me DN 100", x: 100, y: 200 }, { str: "EV - PVC Me DN 125", x: 400, y: 300 }]);
    pageTexts.set(2, [{ str: "EU - PVC Me DN 125", x: 50, y: 60 }]);
    const plan = fakePlan();
    render(<Review plan={plan} />);
    expect(screen.queryByRole("searchbox", { name: "Texte à trouver" })).toBeNull();

    // A press on the plan, whose canvas takes no focus, then the keys.
    fireEvent.pointerDown(screen.getByTestId("page"));
    expect(find(document.body).defaultPrevented).toBe(true);
    await settle();
    const field = screen.getByRole("searchbox", { name: "Texte à trouver" });
    await waitFor(() => expect(field).toHaveFocus());
    // The copy the detail shows is read once, both pages.
    expect(opened).toEqual([(plan.view as { document: { href: string } }).document.href]);
    expect(screen.getByText("2 feuilles lues", { exact: false })).toBeInTheDocument();

    fireEvent.change(field, { target: { value: "EV - PVC Me DN 125" } });
    await settle();
    const page1 = screen.getByRole("region", { name: "R+1 Z2 fictif · page 1" });
    expect(within(page1).getByText("1 résultat")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "R+1 Z2 fictif · page 2" })).toBeNull();
    expect(screen.getByRole("status", { name: "Résultats" })).toHaveTextContent("1");

    fireEvent.click(within(page1).getByRole("button", { name: "EV - PVC Me DN 125" }));
    expect(plan.onPage).not.toHaveBeenCalled();
    expect(plan.bringOn).toHaveBeenCalledWith(1, expect.objectContaining({ x0: expect.closeTo(0.4, 2) }), { outline: true });
    const mark = screen.getByTestId("page").querySelector<HTMLElement>("[data-plan-search-hit]");
    expect(mark).not.toBeNull();
    // In the page's own frame: 0.4 of a page drawn 2000 px wide, less the mark's margin.
    expect(Number.parseFloat(mark!.style.left)).toBeCloseTo(796, 0);
  });

  it("turns to the page of a hit on another page before bringing it, and steps through every hit with Entrée", async () => {
    pageTexts.set(1, [{ str: "EV - PVC Me DN 125", x: 400, y: 300 }]);
    pageTexts.set(2, [{ str: "EU - PVC Me DN 125", x: 50, y: 60 }]);
    const plan = fakePlan();
    render(<Review plan={plan} />);
    fireEvent.click(screen.getByRole("button", { name: "Rechercher dans le plan" }));
    await settle();
    const field = screen.getByRole("searchbox", { name: "Texte à trouver" });
    await waitFor(() => expect(field).toHaveFocus());
    fireEvent.change(field, { target: { value: "DN 125" } });
    await settle();
    expect(screen.getByText("2 résultats sur 2 feuilles")).toBeInTheDocument();

    fireEvent.click(within(screen.getByRole("region", { name: "R+1 Z2 fictif · page 2" })).getByRole("button", { name: "EU - PVC Me DN 125" }));
    expect(plan.onPage).toHaveBeenCalledWith(2);
    expect(plan.bringOn).toHaveBeenLastCalledWith(2, expect.objectContaining({ x0: expect.closeTo(0.05, 2) }), { outline: true });
    // Not the page shown: nothing is marked on page 1.
    expect(screen.getByTestId("page").querySelector("[data-plan-search-hit]")).toBeNull();

    fireEvent.keyDown(field, { key: "Enter" });
    expect(plan.bringOn).toHaveBeenLastCalledWith(1, expect.objectContaining({ x0: expect.closeTo(0.4, 2) }), { outline: true });
    expect(screen.getByText("Résultat 1 / 2")).toBeInTheDocument();
  });

  it("is not offered while the detail shows no readable copy, and leaves Ctrl+F to the browser", async () => {
    render(<Review plan={fakePlan({ view: { plan: { name: "Plan" }, document: { kind: "unavailable" } } })} />);
    expect(screen.queryByRole("button", { name: "Rechercher dans le plan" })).toBeNull();
    fireEvent.pointerDown(screen.getByTestId("page"));
    expect(find(document.body, { metaKey: true }).defaultPrevented).toBe(false);
    await settle();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(opened).toEqual([]);
  });

  it("takes Ctrl+F / ⌘+F only in the plan or its panel: from the list of postes, the browser's search is not blocked", async () => {
    pageTexts.set(1, [{ str: "EU - PVC Me DN 100", x: 100, y: 200 }]);
    render(<Review plan={fakePlan()} />);
    const poste = screen.getByRole("button", { name: "Poste EU Ø100" });

    // The focus in the list of postes: the browser's search.
    poste.focus();
    expect(find(poste).defaultPrevented).toBe(false);
    expect(find(poste, { metaKey: true }).defaultPrevented).toBe(false);
    // Nothing focused, the last press in the list: still the browser's.
    poste.blur();
    fireEvent.pointerDown(poste);
    expect(find(document.body).defaultPrevented).toBe(false);
    await settle();
    expect(screen.queryByRole("searchbox")).toBeNull();

    // A press on the plan: the plan's search opens, its field focused.
    fireEvent.pointerDown(screen.getByTestId("page"));
    expect(find(document.body, { metaKey: true }).defaultPrevented).toBe(true);
    await settle();
    const field = screen.getByRole("searchbox", { name: "Texte à trouver" });
    await waitFor(() => expect(field).toHaveFocus());
    // In the panel's own field, the keys stay the plan's (they select the field again).
    expect(find(field).defaultPrevented).toBe(true);
    // Back in the list of postes, the browser's again.
    poste.focus();
    expect(find(poste).defaultPrevented).toBe(false);
  });
});
