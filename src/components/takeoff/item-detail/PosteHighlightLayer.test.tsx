import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// pdfjs is replaced by a one-page document; the count's scopes by what each case needs of them.
const { getDocument, tools } = vi.hoisted(() => ({
  getDocument: vi.fn(),
  tools: { marks: null as null | Record<string, unknown>, zones: null as null | object, search: null as null | { selecting: string | null },
    hand: null as null | { tool: string | null; laid: number; busy: boolean; setTool: (tool: null) => void } },
}));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock("@/components/takeoff/count-marks/CountMarksScope", () => ({ useCountMarks: () => tools.marks }));
vi.mock("@/components/takeoff/count-marks/countMarksContext", async (original) => ({
  ...(await original<typeof import("@/components/takeoff/count-marks/countMarksContext")>()), useCountMarks: () => tools.marks }));
vi.mock("@/components/takeoff/count-marks/CountZoneReviewScope", () => ({ useCountZoneReview: () => tools.zones }));
vi.mock("@/components/takeoff/count-marks/CountSymbolSearch", () => ({ useCountSymbolSearch: () => tools.search }));
vi.mock("@/components/takeoff/hand-measures/handMeasuresContext", () => ({ useHandMeasures: () => tools.hand }));
// How often a mark's box is computed: once per read of the page's marks, never per step of a pan.
const { boxes } = vi.hoisted(() => ({ boxes: { computed: 0 } }));
vi.mock("@/lib/takeoff/count-marks-view", async (original) => {
  const actual = await original<typeof import("@/lib/takeoff/count-marks-view")>();
  return { ...actual, countMarkBringBox: (...args: Parameters<typeof actual.countMarkBringBox>) => {
    boxes.computed += 1;
    return actual.countMarkBringBox(...args);
  } };
});

// The page's text layer, as the plan search's store gives it once asked (`wanted`): what each case puts on the page.
const { pageText } = vi.hoisted(() => ({
  pageText: { index: null as null | import("@/lib/takeoff/plan-search").PlanSearchSheetIndex, asked: [] as boolean[] },
}));
vi.mock("@/components/takeoff/item-detail/ItemDetailPlanSearch", () => ({
  useItemDetailPlanPageText: (_text: unknown, _page: number, wanted: boolean) => {
    pageText.asked.push(wanted);
    return wanted ? pageText.index : null;
  },
}));

import { IdenticalSymbolsLayer } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PosteHighlightLayer, PosteHighlightToggle, usePosteHighlightSelection, usePosteHighlightSummary } from "@/components/takeoff/item-detail/PosteHighlightLayer";
import { WorkspaceRail, WorkspaceRailGroup, WorkspaceToolbar } from "@/components/workspace";
import { indexPlanSheet } from "@/lib/takeoff/plan-search";
import type { PosteHighlightObservation } from "@/lib/takeoff/poste-highlight";

// « Surbrillance du poste » on the plan's real frame: what the estimator can do and see. Fictional identifiers and sheet.
const PROJECT = "11111111-1111-4111-8111-111111111111";
const JOB = "f0000000-0000-4000-8000-000000000001";
const FILE = "c0000000-0000-4000-8000-000000000001";
const ANSWER_A = "a0000000-0000-4000-8000-00000000000a";
const ANSWER_B = "a0000000-0000-4000-8000-00000000000b";
const A3 = { width: 1190.55, height: 841.89 };
const ready = { state: "ready", view: {
  plan: { key: FILE, name: "Plan fictif R+1", planFileId: FILE, generation: null, contentSha256: null, pageCount: 2, pagesRead: [1, 2] },
  reading: { jobId: JOB, status: "completed", finishedAt: null },
  document: { kind: "attested", href: `/api/takeoff/jobs/${JOB}/vector-plans/${FILE}` },
} } as unknown as ItemDetailPlanResolution;

type Mark = { id: string; x: number; y: number; method?: string };
const shownMark = ({ id, x, y, method }: Mark) => ({ markId: id, x, y, state: "proposed", origin: method ? "machine" : "manual",
  unsaved: false, mark: { markId: id, x, y, box: null, origin: method ? "machine" : "manual", proposals: method ? [{ method }] : [] } });
const facts = (page: number, proposed: number) =>
  ({ page, proposed, toAttribute: 0, retained: 0, removed: 0, pending: 0, changedRevision: 1, verifiedRevision: null });
/** The marks' scope as the layer reads it: the answer's marks of the page, and its summary over every page. */
function scope(answerId: string, marks: Mark[], { page = 1, pages = [facts(page, marks.length)], status = "ready" } = {}) {
  const total = pages.reduce((sum, entry) => sum + entry.proposed, 0);
  return { status, answer: { answerId, jobId: JOB, scopePages: [1, 2] }, page, shown: marks.map(shownMark), mode: { kind: "idle" },
    canEdit: true, readAgain: vi.fn(),
    summary: { pages, proposed: total, toAttribute: 0, retained: 0, removed: 0, pending: 0, counted: true, unit: "U" } };
}
const ROOMS = [{ id: "m1", x: 0.2, y: 0.3, method: "tile_vision" }, { id: "m2", x: 0.4, y: 0.3, method: "tile_vision" },
  { id: "m3", x: 0.6, y: 0.5 }];

const onPage = vi.fn();
/** The plan's hook, as the screen holds it: what a test asks of it directly. */
const exposed: { plan: ReturnType<typeof useItemDetailPlan> | null } = { plan: null };
function Plan({ posteKey = "poste-a", answerId = ANSWER_A, locatable = false, page = 1, rail = false, mount = 0, findInRooms, observations }: {
  posteKey?: string; answerId?: string; locatable?: boolean; page?: number; rail?: boolean;
  /** Changed, the layer is mounted again, as the frame does while a page turned to is drawn. */
  mount?: number; findInRooms?: () => void; observations?: readonly PosteHighlightObservation[] }) {
  const plan = useItemDetailPlan({ resolution: ready, page, pagesOfInterest: [1, 2], emptyMessage: "Aucun plan.", onPage: () => undefined });
  const selection = usePosteHighlightSelection(posteKey);
  const summaries = usePosteHighlightSummary();
  useEffect(() => { exposed.plan = plan; });
  return (
    <div data-workspace="">
      <div ref={plan.attach.barSlot} data-testid="highlight-slot" />
      {rail ? <WorkspaceRail label="Outils du plan"><WorkspaceRailGroup label="Outils"><PosteHighlightToggle rail /></WorkspaceRailGroup></WorkspaceRail>
        : <WorkspaceToolbar label="Outils du plan"><PosteHighlightToggle /></WorkspaceToolbar>}
      <ItemDetailPlanFrame plan={plan} layer={(frame) => <>
        <PosteHighlightLayer key={mount} frame={frame} selection={selection} summaries={summaries} posteKey={posteKey} answerId={answerId} counted={9} symbolsEngaged={plan.symbolTool.engaged}
          movedAt={plan.movedAt} aimAt={null} onPage={onPage} locate={{ projectId: PROJECT, locatable }} findInRooms={findInRooms}
          observations={observations} planText={{ key: `attested:${FILE}`, href: `/fictif/${FILE}.pdf`, pageCount: 2 }} />
        <IdenticalSymbolsLayer frame={frame} projectId={PROJECT} />
      </>} />
    </div>
  );
}

async function settle() {
  for (let index = 0; index < 6; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
}
const bar = () => screen.queryByRole("group", { name: "Surbrillance du poste" });
const said = () => screen.getByTestId("surbrillance-poste-annonce");
const rings = () => {
  const drawing = screen.queryByTestId("surbrillance-poste");
  return drawing ? within(drawing as unknown as HTMLElement).queryAllByTestId("surbrillance-poste-element") : [];
};
const sheet = (page = 1) => screen.getByRole("img", { name: `Plan fictif R+1, page ${page}` }).parentElement!.style.transform;
const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
const toggle = () => screen.getByRole("button", { name: /Surbrillance du poste/ });

beforeEach(() => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
  getDocument.mockImplementation(() => ({
    promise: Promise.resolve({ numPages: 2, getPage: () => Promise.resolve({
      getViewport: ({ scale }: { scale: number }) => ({ width: A3.width * scale, height: A3.height * scale }),
      render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
    }) }),
    destroy: () => Promise.resolve(),
  }));
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  tools.marks = scope(ANSWER_A, ROOMS);
  tools.search = { selecting: null };
  tools.hand = null;
  tools.zones = null;
  onPage.mockReset();
  pageText.index = null;
  pageText.asked = [];
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  getDocument.mockReset();
  window.localStorage.clear();
});

describe("« Surbrillance du poste »", () => {
  it("highlights the poste's elements of the page, counts them and brings the plan to them once they are read", async () => {
    tools.marks = { ...scope(ANSWER_A, []), status: "loading" };
    // A poste of its own: the plan is brought once per poste chosen and page.
    const { rerender } = render(<Plan posteKey="poste-amene" />);
    await settle();
    expect(bar()).toBeNull();
    const fitted = sheet();
    tools.marks = scope(ANSWER_A, ROOMS);
    rerender(<Plan posteKey="poste-amene" />);
    await settle();
    expect(rings()).toHaveLength(3);
    expect(within(bar()!).getByText("3 éléments situés dans les pièces sur 9 comptés")).toBeInTheDocument();
    expect(said()).toHaveTextContent("3 éléments situés dans les pièces sur 9 comptés");
    expect(sheet()).not.toBe(fitted);
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
  });

  it("visits the elements one by one from the bar", async () => {
    render(<Plan />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Élément suivant" }));
    expect(within(bar()!).getByText("1 / 3")).toBeInTheDocument();
    expect(said()).toHaveTextContent("Élément 1 sur 3");
    fireEvent.click(screen.getByRole("button", { name: "Élément précédent" }));
    expect(within(bar()!).getByText("3 / 3")).toBeInTheDocument();
  });

  it("follows the poste chosen: another poste shows and announces its own elements", async () => {
    const { rerender } = render(<Plan />);
    await settle();
    tools.marks = scope(ANSWER_B, [{ id: "b1", x: 0.5, y: 0.5, method: "tile_vision" }]);
    rerender(<Plan posteKey="poste-b" answerId={ANSWER_B} />);
    await settle();
    expect(rings()).toHaveLength(1);
    expect(said()).toHaveTextContent("1 élément situé dans les pièces sur 9 comptés");
  });

  it("is turned off and on by its toggle, kept on this device, and closed from its bar", async () => {
    const { unmount } = render(<Plan />);
    await settle();
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(rings()).toHaveLength(0);
    expect(bar()).toBeNull();
    unmount();
    render(<Plan />);
    await settle();
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(bar()).toBeNull();
    fireEvent.click(toggle());
    expect(rings()).toHaveLength(3);
    fireEvent.click(within(bar()!).getByRole("button", { name: "Fermer la surbrillance" }));
    expect(bar()).toBeNull();
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(toggle()).toHaveFocus();
  });

  it("gives way to « Symboles identiques » and to a drawing tool, and comes back after", async () => {
    const { rerender } = render(<Plan />);
    await settle();
    fireEvent.keyDown(document.body, { key: "s" });
    await settle();
    expect(screen.getByRole("group", { name: "Symboles identiques" })).toBeInTheDocument();
    expect(bar()).toBeNull();
    expect(rings()).toHaveLength(0);
    fireEvent.keyDown(document.body, { key: "Escape" });
    await settle();
    expect(rings()).toHaveLength(3);

    tools.hand = { tool: "length", laid: 0, busy: false, setTool: () => undefined };
    rerender(<Plan />);
    expect(rings()).toHaveLength(0);
    expect(bar()).toBeNull();
  });

  it.each(["add", "move", "review by zones"])("keeps the bar's space without its controls during %s", async (kind) => {
    const { rerender } = render(<Plan />);
    await settle();
    const slot = screen.getByTestId("highlight-slot");
    const visible = bar()!;
    expect(slot).toContainElement(visible);
    if (kind === "review by zones") tools.zones = {};
    else tools.marks = { ...tools.marks, mode: { kind } };
    rerender(<Plan />);
    expect(bar()).toBeNull();
    expect(rings()).toHaveLength(0);
    expect(slot).toContainElement(visible);
    expect(visible.closest("[inert]")).toHaveStyle({ visibility: "hidden" });

    tools.marks = { ...tools.marks, mode: { kind: "idle" } };
    tools.zones = null;
    rerender(<Plan />);
    expect(bar()).toBe(visible);
    expect(visible.closest("[inert]")).toBeNull();
    expect(rings()).toHaveLength(3);
  });

  it("turns to the page that holds the poste's elements when the page shown has none", async () => {
    tools.marks = scope(ANSWER_A, [], { pages: [facts(1, 0), facts(2, 4)] });
    render(<Plan />);
    await settle();
    expect(within(bar()!).getByText("4 éléments situés en page 2")).toBeInTheDocument();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Aller à la page 2" }));
    expect(onPage).toHaveBeenCalledWith(2);
  });

  it("says when nothing is located, with « Situer sur le plan » where the proof offers it", async () => {
    tools.marks = scope(ANSWER_A, [], { pages: [] });
    const { rerender } = render(<Plan />);
    await settle();
    expect(within(bar()!).getByText("Aucun élément situé pour ce poste")).toBeInTheDocument();
    expect(within(bar()!).queryByRole("button", { name: "Situer sur le plan" })).toBeNull();
    rerender(<Plan locatable />);
    expect(within(bar()!).getByRole("button", { name: "Situer sur le plan" })).toBeInTheDocument();
  });

  it("tells the schematic's labels from the rooms' fixtures, and shows the group chosen, kept on this device", async () => {
    tools.marks = scope(ANSWER_A, [{ id: "l1", x: 0.1, y: 0.1, method: "label_text" }, { id: "l2", x: 0.15, y: 0.1, method: "label_ocr" },
      ...ROOMS]);
    const { unmount } = render(<Plan />);
    await settle();
    expect(within(bar()!).getByText("2 dans le schéma · 3 dans les pièces · 9 comptés")).toBeInTheDocument();
    expect(rings()).toHaveLength(5);
    const choice = within(bar()!).getByRole("radiogroup", { name: "Éléments montrés" });
    expect(within(choice).getByRole("radio", { name: "Tout" })).toBeChecked();
    fireEvent.click(within(choice).getByRole("radio", { name: "Schéma" }));
    expect(rings()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Élément suivant" }));
    fireEvent.click(screen.getByRole("button", { name: "Élément suivant" }));
    expect(within(bar()!).getByText("2 / 2"));
    unmount();
    render(<Plan />);
    await settle();
    expect(within(bar()!).getByRole("radio", { name: "Schéma" })).toBeChecked();
    fireEvent.click(within(bar()!).getByRole("radio", { name: "Pièces" }));
    expect(rings()).toHaveLength(3);
  });
  it("offers « Trouver dans les pièces » only when the page has the schematic's labels and no fixture in the rooms", async () => {
    const find = vi.fn();
    const labels = [{ id: "l1", x: 0.1, y: 0.1, method: "label_ocr" }, { id: "l2", x: 0.15, y: 0.1, method: "label_ocr" }];
    tools.marks = scope(ANSWER_A, labels);
    const { rerender } = render(<Plan findInRooms={find} />);
    await settle();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Trouver dans les pièces" }));
    expect(find).toHaveBeenCalledTimes(1);
    // Without the right to measure, no offer; with fixtures in the rooms already, none either.
    rerender(<Plan />);
    expect(within(bar()!).queryByRole("button", { name: "Trouver dans les pièces" })).toBeNull();
    tools.marks = scope(ANSWER_A, [...labels, ...ROOMS]);
    rerender(<Plan findInRooms={find} />);
    await settle();
    expect(within(bar()!).queryByRole("button", { name: "Trouver dans les pièces" })).toBeNull();
    tools.marks = scope(ANSWER_A, ROOMS);
    rerender(<Plan findInRooms={find} key="rooms" />);
    await settle();
    expect(within(bar()!).queryByRole("button", { name: "Trouver dans les pièces" })).toBeNull();
  });

  it("turns again to the page of the elements, and brings the plan there each time it is asked, the keyboard kept", async () => {
    tools.marks = scope(ANSWER_A, [], { pages: [facts(1, 0), facts(2, 2)] });
    const { rerender } = render(<Plan />);
    await settle();
    const goTo = within(bar()!).getByRole("button", { name: "Aller à la page 2" });
    goTo.focus();
    fireEvent.click(goTo);
    expect(onPage).toHaveBeenCalledWith(2);
    expect(toggle()).toHaveFocus();
    tools.marks = scope(ANSWER_A, ROOMS.slice(0, 2), { page: 2, pages: [facts(1, 0), facts(2, 2)] });
    rerender(<Plan page={2} />);
    await settle();
    expect(rings()).toHaveLength(2);
    const brought = sheet(2);
    // The member moves away, comes back to page 1, and asks for page 2 again: the plan is brought there again.
    const img = screen.getByRole("img", { name: "Plan fictif R+1, page 2" });
    fireEvent.pointerDown(img, { ...mouse, clientX: 500, clientY: 300 });
    fireEvent.pointerMove(img, { ...mouse, clientX: 700, clientY: 500 });
    fireEvent.pointerUp(img, { ...mouse, clientX: 700, clientY: 500 });
    await settle();
    expect(sheet(2)).not.toBe(brought);
    tools.marks = scope(ANSWER_A, [], { pages: [facts(1, 0), facts(2, 2)] });
    rerender(<Plan />);
    await settle();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Aller à la page 2" }));
    tools.marks = scope(ANSWER_A, ROOMS.slice(0, 2), { page: 2, pages: [facts(1, 0), facts(2, 2)] });
    rerender(<Plan page={2} />);
    await settle();
    expect(sheet(2)).toBe(brought);
  });

  it("says nothing of a page outside the reading while the answer's summary is not known", async () => {
    tools.marks = { ...scope(ANSWER_A, []), status: "outside", summary: null };
    render(<Plan />);
    await settle();
    expect(bar()).toBeNull();
    expect(said()).toHaveTextContent("");
  });

  it("keeps what it said while it gives way, and says it again only when what it shows changes", async () => {
    const { rerender } = render(<Plan />);
    await settle();
    const region = said();
    const changes: string[] = [];
    new MutationObserver(() => changes.push(region.textContent ?? "")).observe(region, { childList: true, characterData: true, subtree: true });
    tools.hand = { tool: "length", laid: 0, busy: false, setTool: () => undefined };
    rerender(<Plan />);
    tools.hand = null;
    rerender(<Plan />);
    // The same marks read again: nothing new to say.
    tools.marks = scope(ANSWER_A, ROOMS);
    rerender(<Plan />);
    await settle();
    expect(changes).toEqual([]);
    expect(region).toHaveTextContent("3 éléments situés dans les pièces sur 9 comptés");
  });

  it("draws a page of 2,000 elements as rings alone, computing their boxes once, not at each step of a pan", async () => {
    const many = Array.from({ length: 2_000 }, (_, index) => ({ id: `n${index}`, x: 0.05 + (index % 50) * 0.018, y: 0.05 + Math.floor(index / 50) * 0.022,
      method: "tile_vision" }));
    tools.marks = scope(ANSWER_A, many);
    render(<Plan posteKey="poste-nombreux" />);
    await settle();
    const drawing = screen.getByTestId("surbrillance-poste");
    expect(drawing).toHaveAttribute("data-crowded");
    expect(drawing.querySelector("mask")).toBeNull();
    expect(screen.queryByTestId("surbrillance-poste-couleur")).toBeNull();
    const computed = boxes.computed;
    const img = screen.getByRole("img", { name: "Plan fictif R+1, page 1" });
    for (let step = 1; step <= 5; step += 1) {
      await act(async () => { fireEvent.pointerDown(img, { ...mouse, clientX: 500, clientY: 300 }); });
      await act(async () => { fireEvent.pointerMove(img, { ...mouse, clientX: 500 + step * 10, clientY: 300 }); });
      await act(async () => { fireEvent.pointerUp(img, { ...mouse, clientX: 500 + step * 10, clientY: 300 }); });
    }
    expect(boxes.computed).toBe(computed);
    expect(within(bar()!).getByText("2000 éléments situés dans les pièces sur 9 comptés")).toBeInTheDocument();
  });
  it("drops a bring asked for a page still drawing once the member moved the plan meanwhile", async () => {
    tools.marks = { ...scope(ANSWER_A, []), status: "loading" };
    let drawn: () => void = () => undefined;
    getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 2, getPage: () => Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({ width: A3.width * scale, height: A3.height * scale }),
        render: () => ({ promise: new Promise<void>((resolve) => { drawn = resolve; }), cancel: () => undefined }),
      }) }),
      destroy: () => Promise.resolve(),
    }));
    render(<Plan posteKey="poste-attente" />);
    await settle();
    act(() => exposed.plan!.bringOn(1, { x0: 0.1, y0: 0.1, x1: 0.12, y1: 0.12 }));
    const img = screen.getByRole("img", { name: "Plan fictif R+1, page 1" });
    fireEvent.pointerDown(img, { ...mouse, clientX: 500, clientY: 300 });
    fireEvent.pointerMove(img, { ...mouse, clientX: 560, clientY: 340 });
    fireEvent.pointerUp(img, { ...mouse, clientX: 560, clientY: 340 });
    await settle();
    const moved = sheet();
    await act(async () => { drawn(); });
    await settle();
    expect(sheet()).toBe(moved);
  });
  it("gives the keyboard back to the rail's toggle, named by its tooltip, when the bar closes it", async () => {
    render(<Plan rail />);
    await settle();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Fermer la surbrillance" }));
    const railToggle = screen.getByRole("button", { name: "Surbrillance du poste" });
    expect(railToggle).toHaveAttribute("aria-pressed", "false");
    expect(railToggle).toHaveFocus();
  });
  it("leads back from a page outside the reading, the layer mounted again while that page was drawn", async () => {
    const pages = [facts(1, 3)];
    tools.marks = scope(ANSWER_A, ROOMS, { pages });
    const { rerender } = render(<Plan posteKey="poste-hors-lecture" />);
    await settle();
    expect(rings()).toHaveLength(3);
    // Page 2 lies outside the answer's reading: the marks' scope reads no summary there.
    tools.marks = { ...scope(ANSWER_A, [], { page: 2, pages }), status: "outside", summary: null };
    rerender(<Plan posteKey="poste-hors-lecture" page={2} mount={1} />);
    await settle();
    expect(within(bar()!).getByText("3 éléments situés en page 1")).toBeInTheDocument();
    fireEvent.click(within(bar()!).getByRole("button", { name: "Aller à la page 1" }));
    expect(onPage).toHaveBeenCalledWith(1);
  });
  describe("an answer with no element located: the text its reading cites", () => {
    // The page's text, in its points (an A3 sheet): the equipment's label, stacked on two lines, near the top left.
    const label = (str: string, x: number, y: number) => ({ str, x, y, width: str.length * 4.8, height: 8, angle: 0 });
    const withLabel = () => indexPlanSheet(`attested:${FILE}#1`, [label("SEPARATEUR EU", 120, 110), label("GRAISSE", 120, 120),
      label("REGARD", 600, 400)], A3);
    const cites = [{ page: 1, role: "contribution", evidence: "En haut à gauche, « SEPARATEUR EU GRAISSE » relié au réseau EU" }];

    it("sets the cited text apart as the elements would be, brings the plan to it and says so, « Situer sur le plan » kept", async () => {
      tools.marks = scope(ANSWER_A, [], { pages: [] });
      // The page's text is still being read: the bar says nothing is located, the plan stays fitted.
      const { rerender } = render(<Plan posteKey="poste-separateur" observations={cites} locatable />);
      await settle();
      expect(pageText.asked).toContain(true);
      expect(within(bar()!).getByText("Aucun élément situé pour ce poste")).toBeInTheDocument();
      const fitted = sheet();
      pageText.index = withLabel();
      rerender(<Plan posteKey="poste-separateur" observations={cites} locatable />);
      await settle();
      expect(rings()).toHaveLength(1);
      const status = "Aucun élément situé · texte cité par la lecture : « SEPARATEUR EU GRAISSE »";
      expect(within(bar()!).getByText(status)).toBeInTheDocument();
      expect(said()).toHaveTextContent(status);
      expect(within(bar()!).getByRole("button", { name: "Situer sur le plan" })).toBeInTheDocument();
      expect(within(bar()!).getByTestId("symboles-identiques-affichage")).toBeInTheDocument();
      expect(sheet()).not.toBe(fitted);
    });

    it("leaves an answer with located elements as it is: its marks, never the text", async () => {
      tools.marks = scope(ANSWER_A, ROOMS);
      pageText.index = withLabel();
      render(<Plan observations={cites} />);
      await settle();
      expect(pageText.asked.every((wanted) => !wanted)).toBe(true);
      expect(rings()).toHaveLength(3);
      expect(within(bar()!).getByText("3 éléments situés dans les pièces sur 9 comptés")).toBeInTheDocument();
    });

    it("says nothing is located, as before, when the page does not hold what is cited", async () => {
      tools.marks = scope(ANSWER_A, [], { pages: [] });
      pageText.index = indexPlanSheet(`attested:${FILE}#1`, [label("REGARD", 600, 400)], A3);
      render(<Plan posteKey="poste-sans-texte" observations={cites} />);
      await settle();
      expect(rings()).toHaveLength(0);
      expect(within(bar()!).getByText("Aucun élément situé pour ce poste")).toBeInTheDocument();
    });
  });
});
