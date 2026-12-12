import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The plan's tools as the layers read them: idle unless a case arms one. pdfjs draws a one-page fictional sheet.
const { tools, getDocument } = vi.hoisted(() => ({ tools: { annotating: false, marks: null as null | { mode: { kind: string } } }, getDocument: vi.fn() }));
vi.mock("@/components/takeoff/plan-annotations/AnnotationScope", () => ({ useAnnotations: () => ({ active: tools.annotating }) }));
vi.mock("pdfjs-dist", () => ({ getDocument, GlobalWorkerOptions: {} }));
vi.mock("@/components/takeoff/count-marks/CountMarksScope", () => ({ useCountMarks: () => tools.marks }));
vi.mock("@/components/takeoff/count-marks/countMarksContext", async (original) => ({
  ...(await original<typeof import("@/components/takeoff/count-marks/countMarksContext")>()), useCountMarks: () => tools.marks }));
vi.mock("@/components/takeoff/count-marks/CountSymbolSearch", () => ({ useCountSymbolSearch: () => null }));
vi.mock("@/components/takeoff/hand-measures/handMeasuresContext", () => ({ useHandMeasures: () => null }));

import { IdenticalSymbolsLayer } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { AlreadyTakenLayer, AlreadyTakenToggle } from "@/components/takeoff/item-detail/AlreadyTakenLayer";
import { ItemDetailPlanFrame, useItemDetailPlan, type ItemDetailPageFrame, type ItemDetailPlanResolution } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { PLAN_LAYERS_STALE_MS, PlanLayersScope } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { WorkspaceToolbar } from "@/components/workspace";
import type { PlanLayerItemSummary, PlanLayersResponse } from "@/lib/takeoff/plan-layers/contracts";

// « Déjà pris » on a fictional sheet: what other postes took shows in grey and names its poste. Fictional identifiers.
const PROJECT = "11111111-1111-4111-8111-111111111111";
const PLAN = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const SHA = "a".repeat(64);
const SHOWN = "a0000000-0000-4000-8000-000000000001";
const LAVABO = "b0000000-0000-4000-8000-000000000002";
const RESEAU = "c0000000-0000-4000-8000-000000000003";
const RETIRE = "c0000000-0000-4000-8000-000000000004";
const OTHER_SHOWN = "c0000000-0000-4000-8000-000000000005";
const INCENDIE = "c0000000-0000-4000-8000-000000000006";
const REOUVERT = "c0000000-0000-4000-8000-000000000007";
const ANSWER = (n: number) => `d0000000-0000-4000-8000-00000000000${n}`;
const MARK = (n: number) => `e0000000-0000-4000-8000-00000000000${n}`;

const item = (itemId: string, label: string, part: Partial<PlanLayerItemSummary>): PlanLayerItemSummary => ({
  itemId, label, expectedUnit: "u", countMarks: 0, retainedCountMarks: 0, lengthTraceCount: 0, lengthM: null, surfaceTraceCount: 0,
  surfaceM2: null, listed: true, retainedCountMarksTotal: null, acceptedCountMarksTotal: null, lengthMTotal: null, surfaceM2Total: null,
  ...part,
});

const LAYERS: PlanLayersResponse = {
  planLogicalId: PLAN, planContentSha256: SHA, page: 1,
  items: [
    item(SHOWN, "Poste fictif affiché", { countMarks: 3, retainedCountMarks: 2 }),
    item(LAVABO, "Lavabo fictif", { countMarks: 4, retainedCountMarks: 3, retainedCountMarksTotal: 7 }),
    item(RESEAU, "Réseau fictif EU", { expectedUnit: "ml", lengthTraceCount: 1, lengthM: 5, lengthMTotal: 12.5 }),
    // Removed from the current list since it retained its mark.
    item(RETIRE, "Ancien poste fictif", { countMarks: 1, retainedCountMarks: 1, listed: false }),
    // Validated (« Valider 4 u »): its marks stay proposed. Another one reopened: its proposals are nobody's.
    item(INCENDIE, "Prise incendie fictive", { countMarks: 2, acceptedCountMarksTotal: 4 }),
    item(REOUVERT, "Poste rouvert fictif", { countMarks: 1 }),
  ],
  traces: [
    { id: "f0000000-0000-4000-8000-000000000001", itemId: RESEAU, kind: "length", origin: "hand",
      points: [{ x: 0.1, y: 0.8 }, { x: 0.6, y: 0.8 }], value: { value: 5, unit: "m" } },
    { id: "f0000000-0000-4000-8000-000000000002", itemId: SHOWN, kind: "surface", origin: "hand",
      points: [{ x: 0.8, y: 0.1 }, { x: 0.9, y: 0.1 }, { x: 0.9, y: 0.2 }], value: { value: 2, unit: "m2" } },
  ],
  countMarks: [
    // Lavabo's: retained ones, a proposal (nobody's yet), one the poste shown retained too, one the poste shown only proposes.
    { id: MARK(1), itemId: LAVABO, answerId: ANSWER(2), state: "retained", origin: "manual", x: 0.2, y: 0.3 },
    { id: MARK(2), itemId: LAVABO, answerId: ANSWER(2), state: "proposed", origin: "machine", x: 0.5, y: 0.5 },
    { id: MARK(4), itemId: LAVABO, answerId: ANSWER(2), state: "retained", origin: "manual", x: 0.4, y: 0.4 },
    { id: MARK(5), itemId: LAVABO, answerId: ANSWER(2), state: "retained", origin: "manual", x: 0.3, y: 0.6 },
    // The poste shown's own.
    { id: MARK(3), itemId: SHOWN, answerId: ANSWER(1), state: "retained", origin: "manual", x: 0.7, y: 0.7 },
    { id: MARK(4), itemId: SHOWN, answerId: ANSWER(1), state: "retained", origin: "manual", x: 0.4, y: 0.4 },
    { id: MARK(5), itemId: SHOWN, answerId: ANSWER(1), state: "proposed", origin: "machine", x: 0.3, y: 0.6 },
    // The removed poste's.
    { id: MARK(6), itemId: RETIRE, answerId: ANSWER(3), state: "retained", origin: "manual", x: 0.85, y: 0.6 },
    // The validated poste's proposals; one the poste shown proposes too.
    { id: MARK(7), itemId: INCENDIE, answerId: ANSWER(4), state: "proposed", origin: "machine", x: 0.15, y: 0.15 },
    { id: MARK(8), itemId: INCENDIE, answerId: ANSWER(4), state: "to_attribute", origin: "machine", x: 0.6, y: 0.3 },
    { id: MARK(8), itemId: SHOWN, answerId: ANSWER(1), state: "proposed", origin: "machine", x: 0.6, y: 0.3 },
    { id: MARK(9), itemId: REOUVERT, answerId: ANSWER(5), state: "proposed", origin: "machine", x: 0.95, y: 0.95 },
  ],
  acceptedAnswerIds: [ANSWER(4)],
  rooms: [],
  truncated: { countMarks: false, retainedCountMarks: false, rooms: false },
};

const FRAME = {
  page: 1, size: { width: 1000, height: 800 }, geometry: null, scale: 1, offset: { x: 0, y: 0 }, frame: { width: 1000, height: 800 },
  centre: () => undefined, painted: true, bring: () => undefined, free: { x: 0, y: 0, width: 1000, height: 800 }, overlay: null,
  listenTaps: () => () => undefined, bringOn: () => undefined, symbols: { toggles: 0, report: () => undefined, barSlot: null },
} as unknown as ItemDetailPageFrame;

const fetchMock = vi.fn();
const onOpenItem = vi.fn();
const answer = (data: PlanLayersResponse) => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) });

function Screen({ itemId = SHOWN }: { itemId?: string }) {
  return (
    <PlanLayersScope projectId={PROJECT} sheet={{ planLogicalId: PLAN, planContentSha256: SHA, planFileId: FILE, page: 1 }}
      activeItemId={itemId} panelOpen={false} alsoWanted>
      <WorkspaceToolbar label="Outils du plan"><AlreadyTakenToggle /></WorkspaceToolbar>
      <AlreadyTakenLayer frame={FRAME} itemId={itemId} onOpenItem={onOpenItem} />
    </PlanLayersScope>
  );
}

const toggle = () => screen.getByRole("button", { name: /Déjà pris/ });
const layer = () => screen.queryByTestId("deja-pris");
const card = () => screen.queryByRole("group", { name: "Élément déjà pris" });
/** A tap of the pen at a point of the page (normalised): what lies there, under the layer's drawing, receives it. */
function tapAt(x: number, y: number, pointerType = "pen") {
  const at = { clientX: x * 1000, clientY: y * 800 };
  fireEvent.pointerDown(layer()!, { ...at, pointerType });
  fireEvent.click(layer()!, at);
}
async function shownLayer() {
  render(<Screen />);
  await waitFor(() => expect(layer()).not.toBeNull());
}

beforeEach(() => {
  tools.annotating = false;
  tools.marks = { mode: { kind: "idle" } };
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(answer(LAYERS));
  vi.stubGlobal("fetch", fetchMock);
  onOpenItem.mockReset();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("« Déjà pris »", () => {
  it("offers its toggle, on by default, and keeps the member's choice on this device", async () => {
    const { unmount } = render(<Screen />);
    expect(toggle()).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(layer()).not.toBeNull());
    fireEvent.click(toggle());
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(layer()).toBeNull();
    unmount();

    render(<Screen />);
    expect(toggle()).toHaveAttribute("aria-pressed", "false");
    expect(layer()).toBeNull();
  });

  it("reads the page once and says which other postes took something there", async () => {
    await shownLayer();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("img", { name: "Déjà pris sur cette page par 4 autres postes" })).toBeInTheDocument();
  });

  it("names the poste that retained a mark, here and in all, and opens it from the keyboard", async () => {
    await shownLayer();
    tapAt(0.2, 0.3);
    const shown = card()!;
    expect(shown).toHaveTextContent("Déjà pris par « Lavabo fictif » · 3 repères ici · 7 au total");
    const open = within(shown).getByRole("button", { name: "Ouvrir le poste « Lavabo fictif »" });
    // The card takes the keyboard: « Ouvrir le poste » first.
    await waitFor(() => expect(open).toHaveFocus());
    fireEvent.click(open);
    expect(onOpenItem).toHaveBeenCalledWith(LAVABO);
    expect(card()).toBeNull();
  });

  it("closes with Escape", async () => {
    await shownLayer();
    tapAt(0.2, 0.3);
    fireEvent.keyDown(within(card()!).getByRole("button", { name: /Ouvrir le poste/ }), { key: "Escape" });
    expect(card()).toBeNull();
  });

  it("names the poste of a tracé laid by hand, with its total on the plan", async () => {
    await shownLayer();
    tapAt(0.3, 0.8, "touch");
    expect(card()).toHaveTextContent(/Déjà pris par « Réseau fictif EU » · 5\sml ici · 12,5\sml au total/);
    fireEvent.click(within(card()!).getByRole("button", { name: "Fermer" }));
    expect(card()).toBeNull();
  });

  it("leaves out proposals and what the poste shown retained itself, even a mark another poste retained too", async () => {
    await shownLayer();
    tapAt(0.5, 0.5); // Lavabo's proposal
    expect(card()).toBeNull();
    tapAt(0.7, 0.7); // the poste shown's mark
    expect(card()).toBeNull();
    tapAt(0.4, 0.4); // retained by both: the poste shown's own
    expect(card()).toBeNull();
    // The poste shown's surface takes no press here either.
    expect(screen.getAllByTestId("deja-pris-trace")).toHaveLength(1);
    tapAt(0.85, 0.1);
    expect(card()).toBeNull();
  });

  it("warns on the poste shown's own proposal that another poste already retained", async () => {
    await shownLayer();
    expect(screen.getByTestId("deja-pris-conteste")).toBeInTheDocument();
    tapAt(0.3, 0.6);
    expect(card()).toHaveTextContent("Déjà pris par « Lavabo fictif »");
    expect(card()).toHaveTextContent("Proposé aussi pour ce poste : le retenir le compterait deux fois.");
  });

  it("says a removed poste took a mark, without offering to open it", async () => {
    await shownLayer();
    tapAt(0.85, 0.6);
    expect(card()).toHaveTextContent("Déjà pris par un poste retiré de la liste · 1 repère ici");
    expect(within(card()!).queryByRole("button", { name: /Ouvrir le poste/ })).toBeNull();
    await waitFor(() => expect(within(card()!).getByRole("button", { name: "Fermer" })).toHaveFocus());
  });

  it("greys the marks of a validated poste, even proposed, and names it « Validé pour »", async () => {
    await shownLayer();
    tapAt(0.15, 0.15);
    expect(card()).toHaveTextContent("Validé pour « Prise incendie fictive » · 2 repères ici · 4 au total");
    expect(within(card()!).getByRole("button", { name: "Ouvrir le poste « Prise incendie fictive »" })).toBeInTheDocument();
  });

  it("warns on the poste shown's own proposal that another poste validated", async () => {
    await shownLayer();
    tapAt(0.6, 0.3);
    expect(card()).toHaveTextContent("Validé pour « Prise incendie fictive »");
    expect(card()).toHaveTextContent("Proposé aussi pour ce poste : le retenir le compterait deux fois.");
  });

  it("leaves out the proposals of a poste whose decision was reopened", async () => {
    await shownLayer();
    tapAt(0.95, 0.95);
    expect(card()).toBeNull();
  });

  it("says when the page holds more retained marks than were read", async () => {
    fetchMock.mockResolvedValue(answer({ ...LAYERS, truncated: { countMarks: true, retainedCountMarks: true, rooms: false } }));
    await shownLayer();
    expect(screen.getByText(/lecture incomplète : la page porte trop de repères retenus/)).toBeVisible();
    expect(screen.getByRole("img", { name: /lecture incomplète/ })).toBeInTheDocument();
  });

  it.each(["mark", "annotation"])("stays drawn but takes no press with the %s tool", async (tool) => {
    const { rerender } = render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    tapAt(0.2, 0.3);
    expect(card()).not.toBeNull();
    if (tool === "annotation") tools.annotating = true;
    else tools.marks = { mode: { kind: "place" } };
    await act(async () => { rerender(<Screen />); });
    expect(card()).toBeNull();
    expect(screen.getByRole("img", { name: /Déjà pris sur cette page/ })).toBeInTheDocument();
    tapAt(0.2, 0.3);
    expect(card()).toBeNull();
  });

  it("reads the page again on another poste or the window's return only when its read is old", async () => {
    const start = Date.now();
    let now = start;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const { rerender } = render(<Screen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Another poste at once: the recent read serves it.
    await act(async () => { rerender(<Screen itemId={OTHER_SHOWN} />); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Later: read again.
    now = start + PLAN_LAYERS_STALE_MS + 1_000;
    await act(async () => { rerender(<Screen itemId={SHOWN} />); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // The window comes back long after: read again.
    now += PLAN_LAYERS_STALE_MS + 1_000;
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });
});

// On the plan's real frame, under « Symboles identiques »: a tap on a taken mark is the layer's, a drag still pans.
const JOB = "f0000000-0000-4000-8000-0000000000aa";
const A3 = { width: 1190.55, height: 841.89 };
const READY = { state: "ready", view: {
  plan: { key: FILE, name: "Plan fictif R+1", planFileId: FILE, generation: null, contentSha256: SHA, pageCount: 1, pagesRead: [1] },
  reading: { jobId: JOB, status: "completed", finishedAt: null },
  document: { kind: "attested", href: `/api/takeoff/jobs/${JOB}/vector-plans/${FILE}` },
} } as unknown as ItemDetailPlanResolution;

function PlanScreen() {
  const plan = useItemDetailPlan({ resolution: READY, page: 1, pagesOfInterest: [1], emptyMessage: "Aucun plan.", onPage: () => undefined });
  return (
    <PlanLayersScope projectId={PROJECT} sheet={{ planLogicalId: PLAN, planContentSha256: SHA, planFileId: FILE, page: 1 }}
      activeItemId={SHOWN} panelOpen={false} alsoWanted>
      <div data-workspace="">
        <ItemDetailPlanFrame plan={plan} layer={(frame) => <>
          <AlreadyTakenLayer frame={frame} itemId={SHOWN} onOpenItem={onOpenItem} />
          <IdenticalSymbolsLayer frame={frame} projectId={PROJECT} />
        </>} />
      </div>
    </PlanLayersScope>
  );
}

describe("« Déjà pris » on the plan's frame", () => {
  const mouse = { pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0 };
  const img = () => screen.getByRole("img", { name: "Plan fictif R+1, page 1" });
  const sheet = () => img().parentElement!.style.transform;
  const symbolsAsked = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("identical-symbols")).length;
  /** Where a point of the page is on screen (the frame's boxes are at the origin here). */
  const onScreen = (x: number, y: number) => ({ clientX: x * parseFloat(layer()!.style.width), clientY: y * parseFloat(layer()!.style.height) });

  beforeEach(() => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1000);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(700);
    getDocument.mockImplementation(() => ({
      promise: Promise.resolve({ numPages: 1, getPage: () => Promise.resolve({
        getViewport: ({ scale }: { scale: number }) => ({ width: A3.width * scale, height: A3.height * scale }),
        render: () => ({ promise: Promise.resolve(), cancel: () => undefined }),
      }) }),
      destroy: () => Promise.resolve(),
    }));
    fetchMock.mockImplementation(async (url: string) => (String(url).includes("plan-layers") ? answer(LAYERS)
      : { ok: false, status: 500, json: async () => ({ ok: false, error: { message: "Indisponible" } }) }));
  });

  async function drawn() {
    render(<PlanScreen />);
    await waitFor(() => expect(layer()).not.toBeNull());
    for (let index = 0; index < 4; index += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  it("opens the card of a taken mark on a tap, and « Symboles identiques » does not search there", async () => {
    await drawn();
    // Elsewhere on the plan, a tap is « Symboles identiques »' quiet search: the channel is live.
    fireEvent.pointerDown(img(), { ...mouse, ...onScreen(0.5, 0.9) });
    await act(async () => { fireEvent.click(img(), onScreen(0.5, 0.9)); });
    const before = symbolsAsked();
    expect(before).toBeGreaterThan(0);

    fireEvent.pointerDown(img(), { ...mouse, ...onScreen(0.15, 0.15) });
    await act(async () => { fireEvent.click(img(), onScreen(0.15, 0.15)); });
    expect(card()).toHaveTextContent("Validé pour « Prise incendie fictive »");
    expect(symbolsAsked()).toBe(before);
  });

  it("leaves a press on a shape's outline to the shape, even over a taken mark", async () => {
    await drawn();
    const outline = document.createElement("div");
    outline.dataset.shape = "forme-fictive";
    layer()!.append(outline);
    fireEvent.pointerDown(outline, { ...mouse, ...onScreen(0.15, 0.15) });
    await act(async () => { fireEvent.click(outline, onScreen(0.15, 0.15)); });
    expect(card()).toBeNull();
    outline.remove();
  });

  it("shows the card's words while a mouse hovers a taken mark", async () => {
    await drawn();
    fireEvent.pointerMove(img(), { ...mouse, buttons: 0, ...onScreen(0.2, 0.3) });
    expect(card()).toHaveTextContent("Déjà pris par « Lavabo fictif »");
    expect(within(card()!).queryByRole("button")).toBeNull();
  });

  it("lets a drag that starts on a taken mark pan the plan", async () => {
    await drawn();
    const before = sheet();
    const start = onScreen(0.15, 0.15);
    fireEvent.pointerDown(img(), { ...mouse, ...start });
    fireEvent.pointerMove(img(), { ...mouse, buttons: 1, clientX: start.clientX + 80, clientY: start.clientY + 40 });
    fireEvent.pointerUp(img(), { ...mouse, clientX: start.clientX + 80, clientY: start.clientY + 40 });
    await act(async () => { fireEvent.click(img(), { clientX: start.clientX + 80, clientY: start.clientY + 40 }); });
    expect(sheet()).not.toBe(before);
    expect(card()).toBeNull();
  });
});
