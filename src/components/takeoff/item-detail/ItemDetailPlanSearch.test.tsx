import { indexPlanSheet } from "@/lib/takeoff/plan-search";
import { readTradeScan } from "@/lib/takeoff/plan-trade-ocr";
import type { TradeTarget } from "./TradeLabelSearch";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// « Rechercher dans le plan » in the review of a plan: in a field test, « Trouver dans les
// pièces » opened a measure, and the workshop's search was nowhere on the poste's screen. Ways it fails, written before
// the code: no way to open it from the review (no window, Ctrl+F the browser's); a hit on another page of the plan
// brings nothing; the hit is not marked on the plan.

vi.mock("@/lib/takeoff/plan-trade-ocr", () => ({ readTradeScan: vi.fn() }));

const { opened, destroyed, pageTexts } = vi.hoisted(() => ({
  opened: [] as string[],
  destroyed: [] as string[],
  /** The text layer of each page of the fictional plan, as readPlanTexts gives it (page shown, top-left origin). */
  pageTexts: new Map<number, Array<{ str: string; x: number; y: number }>>(),
}));
vi.mock("@/lib/takeoff/plan-pdf-client", () => ({
  openPlanPdf: async (url: string) => {
    opened.push(url);
    return { promise: Promise.resolve({ getPage: async (page: number) => ({ page, cleanup: () => undefined }) }),
      destroy: async () => { destroyed.push(url); } };
  },
  readPlanTexts: async ({ page }: { page: number }) => ({
    texts: (pageTexts.get(page) ?? []).map(({ str, x, y }) => ({ str, x, y, width: str.length * 5, height: 8, angle: 0 })),
    width: 1000, height: 500,
  }),
}));

import type { ItemDetailPageFrame, ItemDetailPlan } from "./ItemDetailPlanPane";
import { itemDetailPlanText, useItemDetailPlanPageText, useItemDetailPlanSearch } from "./ItemDetailPlanSearch";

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

function Review({ plan, target }: { plan: FakePlan; target?: TradeTarget }) {
  const search = useItemDetailPlanSearch({ plan: plan as unknown as ItemDetailPlan, enabled: true, target });
  return (
    <>
      {search.field}
      <section aria-label="Liste des postes"><button type="button">Poste EU Ø100</button></section>
      {/* The plan's frame, marked as ItemDetailPlanFrame marks it: its canvas takes no focus. */}
      <div data-testid="page" data-plan-search-scope="">{search.mark(frameOf(plan.page))}</div>
    </>
  );
}

const FIELD = { name: "Rechercher dans le plan" } as const;
const CARD = { name: "Résultats de la recherche dans le plan" } as const;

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
  vi.mocked(readTradeScan).mockReset();
  opened.length = 0;
  destroyed.length = 0;
  pageTexts.clear();
});

describe("useItemDetailPlanSearch", () => {
  // Written with the move of the search onto the plan (2026-12-10): its field stands over the plan, what it finds in a
  // card under it, which Échap or a press outside closes, the query and its mark kept.
  it("focuses its field over the plan with Ctrl+F, tells EU from EV, and brings the hit on the page shown into view, marked", async () => {
    pageTexts.set(1, [{ str: "EU - PVC Me DN 100", x: 100, y: 200 }, { str: "EV - PVC Me DN 125", x: 400, y: 300 }]);
    pageTexts.set(2, [{ str: "EU - PVC Me DN 125", x: 50, y: 60 }]);
    const plan = fakePlan();
    render(<Review plan={plan} />);
    const field = screen.getByRole("searchbox", FIELD);
    expect(field).toHaveAttribute("placeholder", "Rechercher dans le plan");
    // Nothing is read before the search is used.
    expect(screen.queryByRole("region", CARD)).toBeNull();
    expect(opened).toEqual([]);

    // A press on the plan, whose canvas takes no focus, then the keys.
    fireEvent.pointerDown(screen.getByTestId("page"));
    expect(find(document.body).defaultPrevented).toBe(true);
    await settle();
    expect(field).toHaveFocus();
    expect(screen.getByRole("region", CARD)).toBeVisible();
    // The copy the detail shows is read once, both pages.
    expect(opened).toEqual([(plan.view as { document: { href: string } }).document.href]);
    expect(screen.getByText("2 feuilles lues", { exact: false })).toBeInTheDocument();

    fireEvent.change(field, { target: { value: "EV - PVC Me DN 125" } });
    await settle();
    const page1 = screen.getByRole("region", { name: "R+1 Z2 fictif · page 1" });
    expect(within(page1).getByText("1 résultat")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "R+1 Z2 fictif · page 2" })).toBeNull();
    // The count stands in the field's own paper too.
    expect(field.parentElement).toHaveTextContent("1 résultat");

    fireEvent.click(within(page1).getByRole("button", { name: "EV - PVC Me DN 125" }));
    expect(plan.onPage).not.toHaveBeenCalled();
    expect(plan.bringOn).toHaveBeenCalledWith(1, expect.objectContaining({ x0: expect.closeTo(0.4, 2) }), { outline: true });
    const mark = () => screen.getByTestId("page").querySelector<HTMLElement>("[data-plan-search-hit]");
    expect(mark()).not.toBeNull();
    // In the page's own frame: 0.4 of a page drawn 2000 px wide, less the mark's margin.
    expect(Number.parseFloat(mark()!.style.left)).toBeCloseTo(796, 0);

    // Échap closes the card alone, back in the field; the query and the hit's mark stay.
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => { within(page1).getByRole("button", { name: "EV - PVC Me DN 125" }).dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    expect(screen.queryByRole("region", CARD)).toBeNull();
    expect(field).toHaveFocus();
    expect(field).toHaveValue("EV - PVC Me DN 125");
    expect(mark()).not.toBeNull();
    // Typed in again, it opens again; a press outside closes it.
    fireEvent.change(field, { target: { value: "EV - PVC Me DN 12" } });
    expect(screen.getByRole("region", CARD)).toBeVisible();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Poste EU Ø100" }));
    expect(screen.queryByRole("region", CARD)).toBeNull();
  });

  it("turns to the page of a hit on another page before bringing it, and steps through every hit with Entrée", async () => {
    pageTexts.set(1, [{ str: "EV - PVC Me DN 125", x: 400, y: 300 }]);
    pageTexts.set(2, [{ str: "EU - PVC Me DN 125", x: 50, y: 60 }]);
    const plan = fakePlan();
    render(<Review plan={plan} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await settle();
    expect(screen.getByRole("region", CARD)).toBeVisible();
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
    expect(screen.queryByRole("searchbox")).toBeNull();
    fireEvent.pointerDown(screen.getByTestId("page"));
    expect(find(document.body, { metaKey: true }).defaultPrevented).toBe(false);
    await settle();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(opened).toEqual([]);
  });

  it("takes Ctrl+F / ⌘+F only in the plan or its search: from the list of postes, the browser's search is not blocked", async () => {
    pageTexts.set(1, [{ str: "EU - PVC Me DN 100", x: 100, y: 200 }]);
    render(<Review plan={fakePlan()} />);
    const poste = screen.getByRole("button", { name: "Poste EU Ø100" });
    const field = screen.getByRole("searchbox", FIELD);

    // The focus in the list of postes: the browser's search.
    poste.focus();
    expect(find(poste).defaultPrevented).toBe(false);
    expect(find(poste, { metaKey: true }).defaultPrevented).toBe(false);
    // Nothing focused, the last press in the list: still the browser's.
    poste.blur();
    fireEvent.pointerDown(poste);
    expect(find(document.body).defaultPrevented).toBe(false);
    await settle();
    expect(field).not.toHaveFocus();

    // A press on the plan: the plan's search takes the keys, its field focused.
    fireEvent.pointerDown(screen.getByTestId("page"));
    expect(find(document.body, { metaKey: true }).defaultPrevented).toBe(true);
    await settle();
    expect(field).toHaveFocus();
    // In the search's own field, the keys stay the plan's (they select the field again).
    expect(find(field).defaultPrevented).toBe(true);
    // Back in the list of postes, the browser's again.
    poste.focus();
    expect(find(poste).defaultPrevented).toBe(false);
  });

  it("describes its field by its help, the card closed", () => {
    render(<Review plan={fakePlan()} />);
    expect(screen.queryByRole("region", CARD)).toBeNull();
    expect(screen.getByRole("searchbox", FIELD)).toHaveAccessibleDescription(
      "Ctrl+F ou ⌘+F. Majuscules, accents et espaces ignorés. Entrée : résultat suivant.");
  });
});

/** The text of the page shown, read as « Surbrillance du poste » reads it, page after page. */
function PageText({ plan, page }: { plan: FakePlan; page: number }) {
  const index = useItemDetailPlanPageText(itemDetailPlanText(plan as unknown as ItemDetailPlan), page, true);
  return <p>{index ? `Page ${page} lue` : "…"}</p>;
}

describe("useItemDetailPlanPageText", () => {
  it("opens the plan's PDF once for the pages turned, and lets it go when the plan is no longer shown", async () => {
    pageTexts.set(1, [{ str: "EU", x: 10, y: 10 }]);
    pageTexts.set(2, [{ str: "EV", x: 10, y: 10 }]);
    const plan = fakePlan();
    const shown = render(<PageText plan={plan} page={1} />);
    await settle();
    expect(screen.getByText("Page 1 lue")).toBeInTheDocument();
    shown.rerender(<PageText plan={plan} page={2} />);
    await settle();
    expect(screen.getByText("Page 2 lue")).toBeInTheDocument();
    expect(opened).toHaveLength(1);
    expect(destroyed).toEqual([]);
    shown.unmount();
    await settle();
    expect(destroyed).toEqual(opened);
  });
});

const targetFor = (page: number, designation = "Vanne EF DN 20"): TradeTarget => ({
  itemId: designation, designation, pdfPage: { pageNumber: page, page } as unknown as TradeTarget["pdfPage"],
});
const locate = async () => fireEvent.click(await screen.findByRole("button", { name: "Repérer ce poste" }));
const sampleScan = (id: string) => ({ ...indexPlanSheet(id, [
  { str: "VANNE EF DN20", x: 25, y: 70, width: 76, height: 9, angle: 0 },
  { str: "VANNE ECS DN20", x: 25, y: 90, width: 76, height: 9, angle: 0 },
], { width: 1000, height: 500 }), uncertain: new Set<number>() });

describe("repérage du poste", () => {
  it("uses the current drawing only, marks a compatible label, then restores literal search when typing", async () => {
    const plan = fakePlan();
    pageTexts.set(1, [{ str: "ROBINET D'ARRET EF DN20", x: 50, y: 60 }, { str: "VANNE EF DN200", x: 50, y: 245 }]);
    pageTexts.set(2, [{ str: "VANNE EF DN200", x: 80, y: 180 }]);
    render(<Review plan={plan} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    const verb = await screen.findByRole("button", { name: "ROBINET D'ARRET EF DN20" });
    expect(screen.getByRole("status")).toHaveTextContent("1 mention à vérifier · Texte PDF");
    expect(readTradeScan).not.toHaveBeenCalled();
    expect(opened).toEqual([]);
    expect(plan.bringOn).not.toHaveBeenCalled();
    fireEvent.click(verb);
    expect(plan.bringOn).toHaveBeenCalledWith(1, expect.anything(), { outline: true });
    fireEvent.change(field, { target: { value: "DN200" } });
    expect(await screen.findByText("2 résultats sur 2 feuilles")).toBeVisible();
    expect(screen.queryByRole("list", { name: "Mentions du poste" })).toBeNull();
    expect(document.querySelector("[data-plan-search-hit]")).toBeNull();
  });

  it("reads a scan on demand, reuses it for this sheet only and never shares the reading across copies", async () => {
    const plan = fakePlan();
    vi.mocked(readTradeScan).mockImplementation(async (_, id) => sampleScan(id));
    const { rerender } = render(<Review plan={plan} target={targetFor(1)} />);
    fireEvent.pointerDown(screen.getByRole("searchbox", FIELD));
    await screen.findByRole("button", { name: "Repérer ce poste" });
    expect(readTradeScan).not.toHaveBeenCalled();
    await locate();
    const found = () => screen.findByRole("button", { name: "VANNE EF DN20" });
    fireEvent.click(await found());
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(document.querySelector("[data-plan-search-hit]")).toBeNull();
    await locate();
    await found();
    expect(readTradeScan).toHaveBeenCalledTimes(1);
    rerender(<Review plan={{ ...plan, page: 2 }} target={targetFor(2)} />);
    await locate();
    await found();
    rerender(<Review plan={fakePlan()} target={targetFor(1)} />);
    await locate();
    await found();
    expect(readTradeScan).toHaveBeenCalledTimes(3);
  });

  it("switches between text and image on mixed sheets without adding their results together", async () => {
    pageTexts.set(1, [{ str: "ROBINET D'ARRET EF DN20", x: 50, y: 60 }]);
    vi.mocked(readTradeScan).mockImplementation(async (_, id) => sampleScan(id));
    render(<Review plan={fakePlan()} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    const text = "ROBINET D'ARRET EF DN20";
    fireEvent.click(await screen.findByRole("button", { name: text }));
    expect(readTradeScan).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Lire l’image de la page" }));
    expect(await screen.findByText(/1 mention à vérifier · Lecture du scan/)).toBeVisible();
    expect(field).toHaveFocus();
    expect(document.querySelector("[data-plan-search-hit]")).toBeNull();
    expect(screen.queryByRole("button", { name: text })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Revenir au texte PDF" }));
    expect(await screen.findByRole("button", { name: text })).toBeVisible();
    expect(readTradeScan).toHaveBeenCalledTimes(1);
  });

  it("offers image reading for a mixed sheet after a miss and lets a failed reading be retried", async () => {
    const plan = fakePlan();
    pageTexts.set(1, [{ str: "Titre", x: 50, y: 40 }]);
    vi.mocked(readTradeScan).mockRejectedValueOnce(Error("worker")).mockImplementation(async (_, id) => sampleScan(id));
    render(<Review plan={plan} target={targetFor(1)} />);
    fireEvent.pointerDown(screen.getByRole("searchbox", FIELD));
    await locate();
    const image = await screen.findByRole("button", { name: "Lire l’image de la page" });
    expect(readTradeScan).not.toHaveBeenCalled();
    fireEvent.click(image);
    fireEvent.click(await screen.findByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText(/1 mention à vérifier · Lecture du scan/)).toBeVisible();
    expect(readTradeScan).toHaveBeenCalledTimes(2);
  });

  it("goes on reading the scan when another poste is opened, without showing it the results of the first", async () => {
    const plan = fakePlan();
    const pending = Promise.withResolvers<ReturnType<typeof sampleScan>>();
    vi.mocked(readTradeScan).mockReturnValueOnce(pending.promise);
    const { rerender } = render(<Review plan={plan} target={targetFor(1)} />);
    fireEvent.pointerDown(screen.getByRole("searchbox", FIELD));
    await locate();
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledOnce());
    // The detail looks the plan of the next poste up again: none is shown meanwhile.
    rerender(<Review plan={{ ...plan, view: null }} target={targetFor(1, "Bloc-porte")} />);
    rerender(<Review plan={plan} target={targetFor(1, "Bloc-porte")} />);
    const [, id, signal, , watch] = vi.mocked(readTradeScan).mock.calls[0];
    expect(signal.aborted).toBe(false);
    act(() => watch!.onRead!(sampleScan(id), 0.35));
    expect(screen.getByRole("status")).toHaveTextContent("Lecture du scan · 35 %. Quelques minutes, vous pouvez continuer à travailler.");
    expect(screen.getByRole("button", { name: "Arrêter" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Repérer ce poste" })).toBeVisible();
    await act(async () => pending.resolve(sampleScan(vi.mocked(readTradeScan).mock.calls[0][1])));
    expect(screen.queryByText("VANNE EF DN20")).toBeNull();
    expect(screen.getByText(/Bloc-porte/)).toBeVisible();
    rerender(<Review plan={plan} target={targetFor(1)} />);
    await locate();
    expect(await screen.findByRole("button", { name: "VANNE EF DN20" })).toBeVisible();
    expect(readTradeScan).toHaveBeenCalledOnce();
  });

  it("gives the mentions of a large scan as they are read, from where the member looks, and keeps them when stopped", async () => {
    const plan = fakePlan();
    const near = vi.fn(() => ({ x: 1, y: 2 }));
    vi.mocked(readTradeScan).mockImplementation(() => new Promise(() => undefined));
    render(<Review plan={plan} target={{ ...targetFor(1), near }} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledOnce());
    expect(screen.getByRole("status")).toHaveTextContent("Lecture de la page en cours…");
    const [, id, signal, , watch] = vi.mocked(readTradeScan).mock.calls[0];
    expect(watch?.near).toBe(near);
    act(() => watch!.onRead!({ ...sampleScan(id), pieces: [] }, 0.05));
    expect(screen.getByRole("status")).toHaveTextContent("Lecture du scan · 5 %.");
    act(() => watch!.onRead!(sampleScan(id), 0.35));
    expect(screen.getByRole("status")).toHaveTextContent("1 mention à vérifier · lecture 35 %");
    fireEvent.click(screen.getByRole("button", { name: "VANNE EF DN20" }));
    expect(plan.bringOn).toHaveBeenCalledWith(1, expect.anything(), { outline: true });
    // Stopped, the mentions found stay, and the reading can go on from there.
    fireEvent.click(screen.getByRole("button", { name: "Arrêter" }));
    expect(signal.aborted).toBe(true);
    expect(screen.getByRole("status")).toHaveTextContent("1 / 1 mention à vérifier · scan lu à 35 %");
    fireEvent.click(screen.getByRole("button", { name: "Reprendre" }));
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("button", { name: "VANNE EF DN20" })).toHaveAttribute("aria-current", "true");
    const [, , resumed, , again] = vi.mocked(readTradeScan).mock.calls[1];
    // Closed, the card leaves the reading going and the field says how far it is.
    fireEvent.keyDown(field, { key: "Escape" });
    expect(resumed.aborted).toBe(false);
    act(() => again!.onRead!(sampleScan(id), 0.4));
    expect(screen.getByRole("status")).toHaveTextContent("Lecture 40 %");
    fireEvent.change(field, { target: { value: "ECS" } });
    expect(await screen.findByText("Lecture du scan 40 % · p. 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "VANNE ECS DN20" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Arrêter" }));
    expect(resumed.aborted).toBe(true);
    expect(screen.getByText("Scan lu à 40 % · p. 1")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Reprendre" }));
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledTimes(3));
  });

  it("tells the end of a reading in the closed field, until the card is opened", async () => {
    const pending = Promise.withResolvers<ReturnType<typeof sampleScan>>();
    vi.mocked(readTradeScan).mockReturnValueOnce(pending.promise);
    render(<Review plan={fakePlan()} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledOnce());
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.getByRole("status")).toHaveTextContent("Lecture…");
    await act(async () => pending.resolve(sampleScan(vi.mocked(readTradeScan).mock.calls[0][1])));
    expect(screen.getByRole("status")).toHaveTextContent("Scan lu");
    fireEvent.pointerDown(field);
    expect(screen.getByRole("status")).toHaveTextContent("1 mention à vérifier · Lecture du scan");
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByText("Scan lu")).toBeNull();
  });

  it("keeps the mentions found when the reading fails on the way, and says the page is not read whole from another page", async () => {
    const plan = fakePlan();
    pageTexts.set(2, [{ str: "COUPE AA", x: 90, y: 120 }]);
    vi.mocked(readTradeScan).mockImplementation(async (_, id, __, ___, watch) => {
      watch!.onRead!(sampleScan(id), 0.35);
      throw Error("mémoire");
    });
    const { rerender } = render(<Review plan={plan} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    expect(await screen.findByText("1 mention à vérifier · lecture interrompue à 35 %")).toBeVisible();
    expect(screen.getByRole("button", { name: "VANNE EF DN20" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Reprendre" })).toBeVisible();
    rerender(<Review plan={{ ...plan, page: 2 }} target={targetFor(2)} />);
    fireEvent.change(field, { target: { value: "ROBINET" } });
    expect(await screen.findByText("Aucun résultat pour l’instant")).toBeVisible();
    expect(screen.getByText("R+1 Z2 fictif · page 1 : scan lu à 35 %")).toBeVisible();
    fireEvent.change(field, { target: { value: "VANNE" } });
    expect(await screen.findByText("Scan lu à 35 %")).toBeVisible();
  });
});

describe("recherche libre sur une image", () => {
  it("uses the last scan for a different query, preserving page order and the destination", async () => {
    const plan = fakePlan();
    pageTexts.set(2, [{ str: "VANNE ECS DN20", x: 90, y: 120 }]);
    const contentHash = vi.fn();
    vi.mocked(readTradeScan).mockImplementation(async (_, id) => sampleScan(id));
    render(<Review plan={plan} target={{ ...targetFor(1), contentHash }} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    await screen.findByText(/1 mention à vérifier · Lecture du scan/);
    expect(vi.mocked(readTradeScan).mock.calls[0][3]).toBe(contentHash);
    fireEvent.change(field, { target: { value: "ECS DN20" } });
    expect(await screen.findByText("2 résultats sur 2 feuilles")).toBeVisible();
    expect(screen.getByText("Scan à vérifier")).toBeVisible();
    expect(screen.queryByText(/1 scan à vérifier/)).toBeNull();
    expect(screen.queryByText(/sans texte lisible.*page 1/i)).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    expect(plan.bringOn).toHaveBeenLastCalledWith(1, expect.objectContaining({ x0: 0.025 }), { outline: true });
    fireEvent.keyDown(field, { key: "Enter" });
    expect(plan.onPage).toHaveBeenCalledWith(2);
    expect(readTradeScan).toHaveBeenCalledOnce();
  });

  it("offers one voluntary read without a recognized trade and skips uncertain fragments", async () => {
    const plan = fakePlan({ pageCount: 1 });
    vi.mocked(readTradeScan).mockImplementation(async (_, id) => ({ ...sampleScan(id), uncertain: new Set([0]) }));
    render(<Review plan={plan} target={targetFor(1, "Poste personnalisé")} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.change(field, { target: { value: "DN 20" } });
    const read = await screen.findByRole("button", { name: "Lire le scan" });
    expect(readTradeScan).not.toHaveBeenCalled();
    expect(screen.queryByText(/feuille lue en/)).toBeNull();
    fireEvent.click(read);
    expect(await screen.findByText("1 résultat sur 1 feuille")).toBeVisible();
    expect(screen.getByRole("button", { name: "VANNE ECS DN20" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "VANNE EF DN20" })).toBeNull();
    expect(field).toHaveFocus();
    fireEvent.change(field, { target: { value: "DN200" } });
    expect(await screen.findByText("Aucun résultat")).toBeVisible();
    expect(screen.getByText(/1 scan à vérifier/)).toBeVisible();
    expect(readTradeScan).toHaveBeenCalledOnce();
  });

  it("can retry, cancel and abandon a late reading on a change of copy", async () => {
    const plan = fakePlan();
    const pending = Promise.withResolvers<ReturnType<typeof sampleScan>>();
    vi.mocked(readTradeScan).mockRejectedValueOnce(Error("offline")).mockReturnValue(pending.promise);
    const { rerender } = render(<Review plan={plan} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.change(field, { target: { value: "ECS" } });
    fireEvent.click(await screen.findByRole("button", { name: "Lire le scan" }));
    fireEvent.click(await screen.findByRole("button", { name: "Réessayer" }));
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Arrêter" }));
    expect(vi.mocked(readTradeScan).mock.calls[1][2].aborted).toBe(true);
    fireEvent.click(await screen.findByRole("button", { name: "Lire le scan" }));
    await vi.waitFor(() => expect(readTradeScan).toHaveBeenCalledTimes(3));
    rerender(<Review plan={fakePlan()} target={targetFor(1)} />);
    expect(vi.mocked(readTradeScan).mock.calls[2][2].aborted).toBe(true);
    await act(async () => pending.resolve(sampleScan("obsolete#1")));
    expect(await screen.findByRole("button", { name: "Lire le scan" })).toBeVisible();
    expect(screen.queryByText("Scan à vérifier")).toBeNull();
  });

  it("preserves native text on a mixed sheet without counting its image twice", async () => {
    pageTexts.set(1, [{ str: "VANNE EF DN20", x: 90, y: 120 }]);
    const plan = fakePlan({ pageCount: 1 });
    vi.mocked(readTradeScan).mockImplementation(async (_, id) => sampleScan(id));
    render(<Review plan={plan} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.pointerDown(field);
    await locate();
    fireEvent.click(await screen.findByRole("button", { name: "Lire l’image de la page" }));
    await screen.findByText(/1 mention à vérifier · Lecture du scan/);
    fireEvent.change(field, { target: { value: "EF DN20" } });
    await screen.findByText("1 feuille lue · 1 scan à vérifier");
    expect(screen.getByText("1 résultat sur 1 feuille")).toBeVisible();
    expect(screen.queryByText("Scan à vérifier")).toBeNull();
    fireEvent.change(field, { target: { value: "ECS DN20" } });
    expect(await screen.findByText("Scan à vérifier")).toBeVisible();
    expect(readTradeScan).toHaveBeenCalledOnce();
  });
});

describe("définitions des repères du plan", () => {
  it("only offers conflicting sources for the selected key, returns to it and drops the shortcut on a new query", async () => {
    const plan = fakePlan({ pageCount: 2 });
    pageTexts.set(1, [{ str: "BS-1", x: 25, y: 30 }, { str: "Légende", x: 500, y: 70 },
      { str: "BS-1", x: 500, y: 87 }, { str: "Bouche soufflage", x: 528, y: 87 }]);
    pageTexts.set(2, [{ str: "Nomenclature", x: 300, y: 20 }, { str: "BS-1 : Bloc porte", x: 300, y: 36 },
      { str: "BS-10 : Cloison BA13", x: 300, y: 50 }]);
    render(<Review plan={plan} target={targetFor(1)} />);
    const field = screen.getByRole("searchbox", FIELD);
    fireEvent.change(field, { target: { value: "bs-1" } });
    await screen.findByText("3 résultats sur 2 feuilles");
    const command = { name: "Voir les définitions" };
    expect(screen.queryByRole("button", command)).toBeNull();
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.click(await screen.findByRole("button", command));
    expect(screen.getByText("Définitions différentes pour BS-1")).toBeVisible();
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: /Bouche soufflage/ })).toBeVisible();
    expect(screen.queryByText(/Cloison BA13/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Bloc porte/ }));
    expect(plan.bringOn).toHaveBeenLastCalledWith(2, expect.objectContaining({ x0: 0.3 }), { outline: true });
    fireEvent.click(screen.getByRole("button", { name: "Revenir à mon repère" }));
    expect(plan.bringOn).toHaveBeenLastCalledWith(1, expect.objectContaining({ x0: 0.025 }), { outline: true });
    expect(field).toHaveFocus();
    fireEvent.click(screen.getByRole("button", command));
    fireEvent.change(field, { target: { value: "BS-10" } });
    await screen.findByText("1 résultat sur 1 feuille");
    expect(screen.queryByText(/Définitions différentes/)).toBeNull();
    expect(screen.queryByRole("button", command)).toBeNull();
  });
});
