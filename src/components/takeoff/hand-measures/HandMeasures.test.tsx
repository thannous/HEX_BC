import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The hand measures of a length poste on its plan: the tools, the layer, the stroke's controls and the panel over a
// tracés' reader double and a page frame whose printed strokes are a small synthetic set. Ways they could mislead,
// written with the screen:
// - a stroke lost by a stale page, a refusal or a network failure, or sent again under another intention key;
// - a value shown for the stroke in progress where the page has no usable scale, or no way to pose one;
// - a tap through to the marks swallowed while no hand tool is on; a key acting in a field;
// - « retenir » sending anything, or prefilled where the entry is not offered; an entry contradicting the tracés unsaid;
// - a member who may only read, or a poste sent to the estimate, offered a tool.

import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresPanel } from "@/components/takeoff/hand-measures/HandMeasuresPanel";
import { HandMeasuresScope, useHandMeasures, type HandMeasuresRetain, type HandMeasuresTarget } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import userEvent from "@testing-library/user-event";
import { Workspace, WorkspaceToolbar } from "@/components/workspace";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import { planTraceCommandSchema, type PlanTraceCommand, type PlanTraceEditResult, type PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { PlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import type { DrawnStrokes, DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { planTraceValue, sumPlanTraceValues, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

const PROJECT = "e0000000-0000-4000-8000-000000000001";
const ITEM = "d0000000-0000-4000-8000-000000000001";
const OTHER_ITEM = "d0000000-0000-4000-8000-000000000002";
const VIEWER = "c0000000-0000-4000-8000-000000000001";
const COLLEAGUE = "c0000000-0000-4000-8000-000000000002";
const PLAN = { logicalId: "a0000000-0000-4000-8000-000000000001", planFileId: "b0000000-0000-4000-8000-000000000001",
  generation: null, contentSha256: "c".repeat(64) };
const target = { itemId: ITEM, unit: "m", plan: PLAN };
// A fictional page of 1000 × 500 points drawn at scale 1: a point of the page is a pixel of the sheet.
const SIZE = { width: 1000, height: 500 };
const GEOMETRY = { viewBox: [0, 0, 1000, 500] as const, rotation: 0 as const, userUnit: 1 };
const verified: VectorPageRecord["scale"] = {
  status: "verified", reason: null, denominator: 50, cartouche: { denominator: 50, text: "Échelle 1/50", labelled: true },
  format: { cartouche: "A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null,
};
const at = (x: number, y: number) => ({ x: x / SIZE.width, y: y / SIZE.height });

type Trace = PlanTracesView["pages"][number]["traces"][number];
type Page = { page: number; revision: number; scale: VectorPageRecord["scale"] | null; hand: PlanTracesView["pages"][number]["handScale"];
  traces: Array<Omit<Trace, "value">> };

/** The reader double: pages of tracés, their values derived as the server derives them, and the commands received. */
function double(options: { pages?: Page[]; edit?: { allowed: boolean; reason: PlanTracesView["edit"]["reason"] }; sent?: string[] } = {}) {
  const state = {
    pages: options.pages ?? [] as Page[],
    edit: options.edit ?? { allowed: true, reason: null },
    sent: options.sent ?? [] as string[],
    commands: [] as PlanTraceCommand[],
    reads: 0,
    answer: null as null | ((command: PlanTraceCommand) => Promise<PlanTraceEditResult>),
    /** A read held until released: what the screen does before the page is read again. */
    holdRead: null as Promise<void> | null,
    /** The commands applied, by intention key: one sent again is replayed (the database's own rule). */
    applied: new Map<string, number>(),
  };
  const valued = (page: Page) => page.traces.map((trace): Trace => ({ ...trace, value: planTraceValue({ kind: "length", points: trace.points },
    { scale: page.scale, hand: page.hand, size: SIZE }) as PlanTraceValue }));
  const view = (): PlanTracesView => {
    const pages = state.pages.map((page) => ({ page: page.page, revision: page.revision, planFileId: PLAN.planFileId, planGeneration: null,
      geometry: { ...countPageGeometry(GEOMETRY), view_box: [0, 0, 1000, 500] as [number, number, number, number] }, size: SIZE,
      scale: page.scale, handScale: page.hand, traces: valued(page) }));
    const items = [...new Set(pages.flatMap((page) => page.traces.map((trace) => trace.itemId)))];
    return { planLogicalId: PLAN.logicalId, planContentSha256: PLAN.contentSha256, itemId: ITEM, pages,
      totals: items.map((itemId) => ({ itemId, length: sumPlanTraceValues(pages.flatMap((page) => page.traces)
        .filter((trace) => trace.itemId === itemId).map((trace) => trace.value)), surface: null })),
      sentItemIds: state.sent, edit: state.edit, viewerId: VIEWER, names: { [COLLEAGUE]: "Camille Martin" } };
  };
  /** The server's part: applies the gestures to the page. */
  const apply = async (command: PlanTraceCommand): Promise<PlanTraceEditResult> => {
    const known = state.applied.get(command.intent_key);
    if (known !== undefined) return { outcome: "replayed", revision: known };
    let page = state.pages.find((entry) => entry.page === command.page.page);
    if ((page?.revision ?? 0) !== command.seen_revision) return { outcome: "stale", revision: page?.revision ?? 0 };
    if (!page) {
      page = { page: command.page.page, revision: 0, scale: null, hand: null, traces: [] };
      state.pages.push(page);
    }
    for (const gesture of command.gestures) {
      if (gesture.type === "add") page.traces.push({ id: gesture.id, itemId: gesture.item_id, kind: "length", origin: gesture.origin,
        points: gesture.points, createdBy: VIEWER, createdAt: "2026-12-08T10:00:00Z" });
      if (gesture.type === "remove") page.traces = page.traces.filter((trace) => trace.id !== gesture.id);
      if (gesture.type === "set_scale") page.hand = { from: gesture.from, to: gesture.to, length: gesture.length, unit: gesture.unit,
        setBy: VIEWER, setAt: "2026-12-08T10:00:00Z" };
      if (gesture.type === "clear_scale") page.hand = null;
    }
    page.revision += 1;
    state.applied.set(command.intent_key, page.revision);
    return { outcome: "applied", revision: page.revision };
  };
  const client = {
    read: vi.fn(async () => {
      state.reads += 1;
      if (state.holdRead) await state.holdRead;
      return view();
    }),
    edit: vi.fn(async (command: PlanTraceCommand) => {
      state.commands.push(command);
      return state.answer ? state.answer(command) : apply(command);
    }),
  } as unknown as PlanTracesClient;
  return { state, client, apply };
}

// A printed run from (100, 100) to (400, 100) to (400, 300), drawn in two segments of one pen.
function strokes(): DrawnStrokes {
  return { pageSize: SIZE, count: 2, segments: new Float32Array([100, 100, 400, 100, 400, 100, 400, 300]),
    styleOf: new Uint32Array([0, 0]), subpathOf: new Uint32Array([0, 0]),
    styles: [{ color: "#000000", width: 0.5, dashed: false, layer: null }] };
}

function frame(values: Partial<ItemDetailPageFrame> = {}, reading: DrawnStrokesReading = { status: "read", strokes: strokes() }): ItemDetailPageFrame {
  return { page: 1, size: SIZE, geometry: GEOMETRY, scale: 1, offset: { x: 0, y: 0 }, frame: { width: 1000, height: 500 },
    centre: vi.fn(), painted: true, drawnStrokes: vi.fn(async () => reading), ...values };
}

type MountOptions = { frame?: ItemDetailPageFrame; retain?: HandMeasuresRetain | null; page?: number; showPage?: (page: number) => void;
  target?: HandMeasuresTarget; marks?: CountMarksContextValue; children?: ReactNode };

function tree(client: PlanTracesClient, options: MountOptions, pageFrame: ItemDetailPageFrame) {
  const content = (
    <div data-workspace="">
      <HandMeasuresScope projectId={PROJECT} target={options.target ?? target} page={options.page ?? 1} client={client}
        retain={options.retain ?? null} showPage={options.showPage ?? (() => undefined)}>
        <WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /></WorkspaceToolbar>
        <HandMeasuresStrokeCard />
        <HandMeasuresLayer frame={pageFrame} />
        <HandMeasuresPanel />
        {options.children}
      </HandMeasuresScope>
    </div>
  );
  return options.marks ? <CountMarksContext.Provider value={options.marks}>{content}</CountMarksContext.Provider> : content;
}

function mount(client: PlanTracesClient, options: MountOptions = {}) {
  const pageFrame = options.frame ?? frame();
  const result = render(tree(client, options, pageFrame));
  /** The same screen given another page (its own frame), another poste, or the marks in another mode. */
  const update = (next: MountOptions) => result.rerender(tree(client, { ...options, ...next }, next.frame ?? pageFrame));
  return { ...result, pageFrame, update };
}

/** A tap of the given pointer at a point of the page (the sheet is the page at scale 1). */
function tap(x: number, y: number, pointerType = "mouse", timeStamp?: number) {
  const surface = screen.getByTestId("mesures-main-surface");
  fireEvent.pointerDown(surface, { clientX: x, clientY: y, pointerType });
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, clientX: x, clientY: y });
  if (timeStamp !== undefined) Object.defineProperty(click, "timeStamp", { value: timeStamp });
  fireEvent(surface, click);
}

const page = (values: Partial<Page> = {}): Page => ({ page: 1, revision: 2, scale: verified, hand: null, traces: [], ...values });
const trace = (id: number, points: Array<{ x: number; y: number }>, values: Partial<Omit<Trace, "value">> = {}) => ({
  id: `f0000000-0000-4000-8000-${String(id).padStart(12, "0")}`, itemId: ITEM, kind: "length" as const, origin: "hand" as const,
  points, createdBy: VIEWER, createdAt: "2026-12-08T09:00:00Z", ...values });
// 200 points of paper at 1/50: 3,53 m.
const card = () => screen.getByTestId("mesures-main-trait");
/** « Mesures à la main » of the toolbar opens the panel, folded at first. */
async function openPanel() {
  const toolbar = await screen.findByRole("toolbar", { name: "Outils du plan" });
  const button = await within(toolbar).findByRole("button", { name: "Mesures à la main" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
}

beforeEach(() => {
  let n = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `e1000000-0000-4000-8000-${String(++n).padStart(12, "0")}` as `${string}-${string}-${string}-${string}-${string}`);
  // The surface is the sheet: 1000 × 500 pixels at the origin.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() => ({ left: 0, top: 0, width: 1000, height: 500,
    right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("tracing a length", () => {
  it("lays a vertex per tap, shows the stroke's value, and saves it at once when ended; the tool stays on", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    tap(100, 100);
    tap(300, 100, "pen");
    expect(card()).toHaveTextContent("2 points · 3,53 m");
    expect(screen.getAllByText("3,53 m").length).toBeGreaterThan(0);
    // A mouse over the plan: the stroke's next segment follows it, its value with it, and it is no vertex.
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 500, clientY: 100, pointerType: "mouse", buttons: 0 });
    await waitFor(() => expect(card()).toHaveTextContent("2 points · 7,06 m"));
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const [command] = state.commands;
    expect(command).toMatchObject({ command_version: 1, seen_revision: 2, page: { plan_logical_id: PLAN.logicalId, plan_file_id: PLAN.planFileId,
      plan_content_sha256: PLAN.contentSha256, page: 1 }, gestures: [{ type: "add", item_id: ITEM, kind: "length", origin: "hand",
      points: [at(100, 100), at(300, 100)] }] });
    // Read again: the tracé is listed with its value, and the next stroke may start.
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(state.reads).toBe(2);
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: /Mesures à la main/ })).toBeInTheDocument();
  });

  it("ends a stroke by a double tap, which lays no vertex of its own", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100, "touch", 1000);
    tap(300, 100, "touch", 2000);
    tap(302, 101, "touch", 2200);
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(100, 100), at(300, 100)] });
  });

  it("takes the last vertex back, cancels the stroke, then leaves the tool with Escape", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    tap(300, 300);
    fireEvent.click(within(card()).getByRole("button", { name: "Retirer le dernier point" }));
    expect(card()).toHaveTextContent("2 points");
    const surface = screen.getByTestId("mesures-main-surface");
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(surface, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("is drawn by the keyboard alone: L, the arrows, Space to lay, Enter to end", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    await screen.findByRole("button", { name: "Tracer une longueur" });
    fireEvent.keyDown(document.body, { key: "l" });
    const surface = screen.getByTestId("mesures-main-surface");
    expect(surface).toHaveFocus();
    expect(surface).toHaveAccessibleDescription(/Espace poser un point/);
    // The pointer starts at the middle of what the frame shows: (500, 250).
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(surface, { key: "ArrowRight" });
    fireEvent.keyDown(surface, { key: "ArrowDown" });
    fireEvent.keyDown(surface, { key: " " });
    fireEvent.keyDown(surface, { key: "Enter" });
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(500, 250), at(511, 251)] });
  });

  it("snaps a vertex onto the printed stroke within a few pixels, and not once snapping is off", async () => {
    const { state, client } = double({ pages: [page()] });
    const { pageFrame } = mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    await waitFor(() => expect(pageFrame.drawnStrokes).toHaveBeenCalledTimes(1));
    await openPanel();
    await waitFor(() => expect(card()).not.toHaveTextContent("Lecture des traits du plan"));
    tap(150, 104);
    tap(250, 120);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ points: [at(150, 100), at(250, 120)] });
    fireEvent.click(screen.getByRole("checkbox", { name: "Accrocher aux traits du plan" }));
    tap(150, 104);
    tap(250, 104);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ points: [at(150, 104), at(250, 104)] });
  });

  it("lets the pointer through to the counted marks while no hand tool is on", async () => {
    const { client } = double({ pages: [page()] });
    mount(client);
    await screen.findByRole("button", { name: "Tracer une longueur" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
    expect(screen.getByTestId("mesures-main-calque").className).toContain("pointer-events-none");
  });
});

describe("the scale of the page", () => {
  it("shows « Sans échelle » and lets the member pose one on a printed dimension", async () => {
    const { state, client } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    await openPanel();
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent(
      "Sans échelle : Ce plan n’a pas d’échelle lue : posez l’échelle à la main sur une cote connue.");
    expect(screen.getAllByText("Sans échelle").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.change(screen.getByLabelText("Longueur réelle de la cote"), { target: { value: "3,53" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "set_scale", from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" }]);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : échelle posée à la main · 1/50");
    expect(screen.getByRole("button", { name: "Reposer" })).toBeInTheDocument();
    expect(screen.getByText("3,53 m", { selector: "td" })).toBeInTheDocument();
    // The chip names the scale as a scale, not as the way the tracé was laid.
    expect(within(screen.getByTestId("mesures-main-calque")).getByText("3,53 m").parentElement).toHaveTextContent("3,53 m · échelle posée");
  });

  it("asks before removing the hand scale, saying what it does to the values", async () => {
    const hand = { from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" as const, setBy: VIEWER, setAt: "2026-12-08T09:00:00Z" };
    const { state, client } = double({ pages: [page({ scale: null, hand, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retirer" }));
    const dialog = await screen.findByRole("dialog", { name: "Retirer l’échelle posée à la main" });
    expect(dialog).toHaveTextContent("Les valeurs de cette page qui reposent sur elle passent « Sans échelle », et une saisie retenue d’après elles ne correspondra plus aux tracés.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Annuler" }));
    expect(state.commands).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Retirer" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer l’échelle" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "clear_scale" }]);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Sans échelle");
  });

    it("says a typed dimension's refusal before anything is sent", async () => {
    const { state, client } = double({ pages: [page({ scale: null })] });
    mount(client);
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Poser l’échelle" }));
    tap(100, 400);
    tap(300, 400);
    fireEvent.change(screen.getByLabelText("Longueur réelle de la cote"), { target: { value: "90000" } });
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    expect(await screen.findByText("L’échelle obtenue n’est pas plausible : vérifiez la longueur saisie et son unité.")).toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("offers no hand scale where the page's own is usable, and says a page without tracés gives its own with the first", async () => {
    const usable = double({ pages: [page()] });
    const { unmount } = mount(usable.client);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent("Échelle : page vérifiée · 1/50");
    expect(screen.queryByRole("button", { name: "Poser l’échelle" })).not.toBeInTheDocument();
    unmount();
    mount(double().client);
    expect(await screen.findByTestId("mesures-main-echelle")).toHaveTextContent(
      "L’échelle de cette page se lit avec son premier tracé : tracez, ou posez l’échelle sur une cote connue.");
  });
});

describe("following a printed line", () => {
  it("takes the run under a tap and saves it at once, with an « Annuler » that removes it", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour prendre son parcours."));
    tap(250, 110, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ type: "add", origin: "drawing",
      points: [at(100, 100), at(400, 100), at(400, 300)] });
    // 500 points of paper at 1/50.
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Parcours ajouté · 8,82 m");
    fireEvent.click(within(screen.getByTestId("mesures-main-avis")).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toEqual([{ type: "remove", id: state.commands[0].gestures[0]!.type === "add"
      ? (state.commands[0].gestures[0] as { id: string }).id : "" }]);
  });

  it("refuses the same run taken again for this poste, shows its tracé and leaves the total as it was", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 110, "touch", 1000);
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Parcours ajouté · 8,82 m"));
    // Taken again from its other end, by another tap far from the first.
    tap(400, 280, "touch", 5000);
    await waitFor(() => expect(screen.getByTestId("mesures-main-avis")).toHaveTextContent("Ce parcours est déjà mesuré pour ce poste."));
    expect(state.commands).toHaveLength(1);
    await openPanel();
    expect(screen.getByTestId("mesures-main-trace")).toHaveAttribute("aria-current", "true");
    // The total is the one run's.
    expect(screen.getByRole("region", { name: "Total du poste sur ce plan" })).toHaveTextContent("8,82m1 tracé compté");
    // Over it, a mouse previews nothing: one chip, the tracé's own.
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 250, clientY: 102, pointerType: "mouse", buttons: 0 });
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(within(screen.getByTestId("mesures-main-calque")).getAllByText("8,82 m")).toHaveLength(1);
  });

  it("takes for this poste a run another poste already has", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(9, [at(100, 100), at(400, 100), at(400, 300)],
      { itemId: OTHER_ITEM, origin: "drawing" })] })] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 110, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures[0]).toMatchObject({ type: "add", item_id: ITEM, origin: "drawing" });
  });

  it("previews the run under a mouse before the click", async () => {
    const { client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    fireEvent.pointerMove(screen.getByTestId("mesures-main-surface"), { clientX: 250, clientY: 102, pointerType: "mouse", buttons: 0 });
    expect(await screen.findByText("8,82 m")).toBeInTheDocument();
  });

  it("says when a tap meets no stroke, a fine pointer needing to be close", async () => {
    const { state, client } = double({ pages: [page()] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(250, 115, "mouse");
    expect(await screen.findByTestId("mesures-main-avis")).toHaveTextContent("Aucun trait sous ce point.");
    expect(state.commands).toEqual([]);
  });

  it("says a page too dense or without strokes, and sends to tracing", async () => {
    const { client } = double({ pages: [page()] });
    mount(client, { frame: frame({}, { status: "too_dense", refusal: "Ce plan est trop chargé pour suivre ses traits d’un clic : tracez par-dessus.", limit: 10 }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    expect(await within(card()).findByText("Ce plan est trop chargé pour suivre ses traits d’un clic : tracez par-dessus.")).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    cleanup();
    mount(double({ pages: [page()] }).client, { frame: frame({}, { status: "read", strokes: { ...strokes(), count: 0,
      segments: new Float32Array(), styleOf: new Uint32Array(), subpathOf: new Uint32Array() } }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    expect(await within(card()).findByText("Cette page n’a aucun trait dessiné à suivre : tracez par-dessus.")).toBeInTheDocument();
  });
});

describe("the panel", () => {
  it("lists the poste's tracés of the page, centres one chosen, and asks before removing it", async () => {
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)]),
      trace(2, [at(100, 300), at(400, 300)], { origin: "drawing", createdBy: COLLEAGUE }),
      trace(3, [at(100, 400), at(200, 400)], { itemId: OTHER_ITEM })] }), page({ page: 4, traces: [trace(4, [at(1, 1), at(50, 1)])] })] });
    const showPage = vi.fn();
    const { pageFrame } = mount(client, { showPage });
    await openPanel();
    const rows = await screen.findAllByTestId("mesures-main-trace");
    expect(rows.map((row) => row.textContent)).toEqual(["13,53 mà la mainRetirer", "25,29 maccroché au trait · Camille MartinRetirer"]);
    fireEvent.click(within(rows[1]).getByRole("button", { name: /^Tracé 2 : 5,29 m/ }));
    const [centred] = vi.mocked(pageFrame.centre).mock.calls.at(-1)!;
    expect(centred.x).toBeCloseTo(0.25, 9);
    expect(centred.y).toBeCloseTo(0.6, 9);
    expect(rows[1]).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: "Page 4 · 1 tracé" }));
    expect(showPage).toHaveBeenCalledWith(4);
    fireEvent.click(within(rows[0]).getByRole("button", { name: "Retirer le tracé 1" }));
    const dialog = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
    expect(state.commands).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "remove", id: trace(1, []).id }]);
  });

  it("is read only for a member who may not draw, with the reason", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })],
      edit: { allowed: false, reason: "forbidden" } });
    mount(client);
    expect(await screen.findByTestId("mesures-main-lecture-seule")).toHaveTextContent(
      "Lecture seule : un opérateur du métré de l’affaire peut tracer sur ce plan.");
    expect(screen.queryByRole("button", { name: "Tracer une longueur" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retirer le tracé 1" })).not.toBeInTheDocument();
    expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1);
    fireEvent.keyDown(document.body, { key: "l" });
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
  });

  it("freezes a poste sent to the estimate", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })], sent: [ITEM],
      edit: { allowed: false, reason: "sent" } });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByTestId("mesures-main-lecture-seule")).toHaveTextContent("Plan envoyé au devis : ces tracés ne changent plus.");
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Suivre un trait du plan" })).not.toBeInTheDocument();
  });

  it("opens the entry prefilled with the total, the poste's unit and the tool's note, and sends nothing", async () => {
    const onRetain = vi.fn();
    const { state, client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)]), trace(2, [at(100, 300), at(500, 300)])] })] });
    mount(client, { retain: { refusal: null, entry: null, affaireEntry: false, onRetain } });
    await openPanel();
    fireEvent.click(await screen.findByRole("button", { name: "Retenir 10,58 m pour ce poste" }));
    expect(onRetain).toHaveBeenCalledWith({ quantity: "10,58", unit: "m",
      note: "Mesuré à la main sur le plan : 2 tracés, page 1, page vérifiée (1/50)." });
    expect(state.commands).toEqual([]);
  });

  it("says why the tracés cannot be retained, with no button", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client, { retain: { refusal: "Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s’y ajoutent pas.",
      entry: null, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByText("Ce poste a déjà une mesure sur ce plan : les tracés la localisent, ils ne s’y ajoutent pas.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
  });

  it("compares the plan's entry with the tracés' total", async () => {
    const traces = [trace(1, [at(100, 200), at(300, 200)])];
    const equal = double({ pages: [page({ traces })] });
    const { unmount } = mount(equal.client, { retain: { refusal: null, entry: { quantity: 3.53, unit: "ml" }, affaireEntry: false, onRetain: vi.fn() } });
    expect(await screen.findByText("La saisie correspond aux tracés.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retenir|Remplacer/ })).not.toBeInTheDocument();
    unmount();
    const onRetain = vi.fn();
    mount(double({ pages: [page({ traces })] }).client, { retain: { refusal: null, entry: { quantity: 18, unit: "m" }, affaireEntry: false, onRetain } });
    await openPanel();
    expect(await screen.findByText("La saisie (18,00 m) ne correspond plus aux tracés (3,53 m).")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Remplacer la saisie par 3,53 m" }));
    expect(onRetain).toHaveBeenCalledWith(expect.objectContaining({ quantity: "3,53", unit: "m" }));
  });
});

describe("concurrency and failures", () => {
  it("keeps the stroke on a stale page, reads the page again and says so", async () => {
    const { state, client } = double({ pages: [page()] });
    state.answer = async () => ({ outcome: "stale", revision: 5 });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Les tracés de cette page ont changé : relisez-les avant de continuer.")).toBeInTheDocument();
    expect(state.reads).toBe(2);
    expect(card()).toHaveTextContent("2 points");
  });

  it("shows a refusal's sentence and keeps the stroke", async () => {
    const { state, client } = double({ pages: [page()] });
    state.answer = async () => {
      throw new TakeoffApiError("Ce tracé n’existe pas sur cette page.", 404, null, "TAKEOFF_TRACES_TRACE_NOT_FOUND");
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Ce tracé n’existe pas sur cette page.")).toBeInTheDocument();
    expect(card()).toHaveTextContent("2 points");
    expect(within(card()).queryByRole("button", { name: "Réessayer" })).not.toBeInTheDocument();
  });

  it("keeps the stroke after a network failure and retries with the same intention key", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async () => {
      throw new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    expect(card()).toHaveTextContent("2 points");
    state.answer = apply;
    await act(async () => fireEvent.click(within(card()).getByRole("button", { name: "Réessayer" })));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
  });
});

// Review round 2: what a page turned, a poste changed, a lost answer or a sent poste must not let slip.

const OTHER_TARGET = { itemId: OTHER_ITEM, unit: "m", plan: PLAN };
const lost = () => new TakeoffApiError("Impossible d’enregistrer les tracés du plan.", 0, null, null);
const announced = () => screen.getByTestId("mesures-main-annonce");

describe("a poste or a page changed while something is under way", () => {
  it("frees the tools of the next poste when a command of the previous one is still under way, which writes nothing there", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    let release: () => void = () => undefined;
    state.answer = (command) => new Promise((resolve) => { release = () => resolve(apply(command)); });
    const { update } = mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    update({ target: OTHER_TARGET });
    state.answer = null;
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 200);
    tap(300, 200);
    // The previous poste's answer arrives: it touches nothing of this one.
    await act(async () => release());
    expect(card()).toHaveTextContent("2 points");
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures[0]).toMatchObject({ item_id: OTHER_ITEM, points: [at(100, 200), at(300, 200)] });
  });

  it("drops a dimension pointed on another page: the scale is never written for the page shown with another page's points", async () => {
    const { state, client } = double({ pages: [page({ scale: null }), page({ page: 3, scale: null })] });
    const { update } = mount(client);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    tap(100, 400);
    tap(300, 400);
    expect(screen.getByText("Cote pointée sur la page 1 : saisissez sa longueur réelle.")).toBeInTheDocument();
    update({ page: 3, frame: frame({ page: 3 }) });
    expect(await screen.findByRole("heading", { name: "Échelle de la page 3" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Longueur réelle de la cote")).not.toBeInTheDocument();
    expect(state.commands).toEqual([]);
  });

  it("clears a notice and its « Annuler » when the page turns, and draws a run just added on its own page only", async () => {
    const { state, client } = double({ pages: [page(), page({ page: 3 })] });
    const { update } = mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    // The page is not read again yet: the run is drawn from what was sent.
    let release: () => void = () => undefined;
    state.holdRead = new Promise((resolve) => { release = resolve; });
    tap(250, 110, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() => expect(within(screen.getByTestId("mesures-main-calque")).getAllByText(/8,82 m/).length).toBeGreaterThan(0));
    update({ page: 3, frame: frame({ page: 3 }) });
    expect(within(screen.getByTestId("mesures-main-calque")).queryByText(/8,82 m/)).not.toBeInTheDocument();
    await act(async () => release());
    expect(screen.queryByTestId("mesures-main-avis")).not.toBeInTheDocument();
    expect(state.commands).toHaveLength(1);
  });
});

describe("an answer lost", () => {
  it("sends the very same command when the member ends the stroke again, which the server replays", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    // Applied by the server, its answer lost on the way back.
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    state.answer = null;
    // « Terminer » again, not « Réessayer »: the same tracé, the same intention key, replayed.
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1]).toEqual(state.commands[0]);
    expect(await client.edit(state.commands[0])).toMatchObject({ outcome: "replayed" });
    await waitFor(() => expect(screen.getAllByTestId("mesures-main-trace")).toHaveLength(1));
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
  });

  it("keeps the stroke's lost command through another command's answer", async () => {
    const { state, client, apply } = double({ pages: [page({ traces: [trace(1, [at(100, 300), at(300, 300)])] })] });
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    state.answer = null;
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    await waitFor(() => expect(within(card()).getByRole("button", { name: "Terminer" })).toBeEnabled());
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(3));
    expect(state.commands[2]).toEqual(state.commands[0]);
    // The stroke is on the page once, under the id its first command gave it.
    const laid = (state.commands[0].gestures[0] as { id: string }).id;
    expect(state.pages[0].traces.filter((entry) => entry.id === laid)).toHaveLength(1);
    expect(state.pages[0].traces.filter((entry) => entry.origin === "hand" && entry.points[0]!.y === at(100, 100).y)).toHaveLength(1);
  });

    it("drops a stroke laid again after a lost answer once the page read again shows it saved", async () => {
    const { state, client, apply } = double({ pages: [page()] });
    state.answer = async (command) => {
      await apply(command);
      throw lost();
    };
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    expect(await screen.findByText("Le tracé n’a pas pu être enregistré : vérifiez la connexion, puis réessayez.")).toBeInTheDocument();
    state.answer = null;
    // The member takes the last point back and lays it again: a new command, on the revision seen before.
    fireEvent.click(within(card()).getByRole("button", { name: "Retirer le dernier point" }));
    tap(300, 100, "mouse", 100_000);
    fireEvent.click(within(card()).getByRole("button", { name: "Terminer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].intent_key).not.toBe(state.commands[0].intent_key);
    expect(await screen.findByText("Ce tracé était déjà enregistré : il n’est pas posé une seconde fois.", { selector: "span" })).toBeInTheDocument();
    expect(card()).toHaveTextContent("Touchez le plan pour poser chaque point");
    expect(state.pages[0].traces).toHaveLength(1);
  });
});

describe("what the commands carry and what the screen says", () => {
  it("rounds a coordinate clipped at the page edge before it is sent", async () => {
    const clipped: DrawnStrokes = { ...strokes(), count: 1, segments: new Float32Array([1e-15, 100, 400, 100]),
      styleOf: new Uint32Array([0]), subpathOf: new Uint32Array([0]) };
    const { state, client } = double({ pages: [page()] });
    mount(client, { frame: frame({}, { status: "read", strokes: clipped }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan"));
    tap(200, 101, "touch");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const added = state.commands[0].gestures[0] as { points: Array<{ x: number; y: number }> };
    expect(added.points[0]).toEqual({ x: 0, y: 0.2 });
    expect(planTraceCommandSchema.safeParse(state.commands[0]).success).toBe(true);
  });

  it("offers no hand scale change on a page where a sent poste has a tracé, and says why", async () => {
    const hand = { from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" as const, setBy: VIEWER, setAt: "2026-12-08T09:00:00Z" };
    const { client } = double({ pages: [page({ scale: null, hand, traces: [trace(1, [at(100, 200), at(300, 200)], { itemId: OTHER_ITEM })] })],
      sent: [OTHER_ITEM] });
    mount(client);
    await openPanel();
    expect(await screen.findByText("Un poste mesuré sur cette page est parti au devis : son échelle ne change plus.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reposer" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retirer" })).not.toBeInTheDocument();
    // The poste shown, itself not sent, still draws.
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toBeInTheDocument();
  });

  it("keeps the dimension's form and says why when the scale cannot be sent now", async () => {
    const { state, client, apply } = double({ pages: [page({ scale: null, traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    let said: string | null = null;
    const Pose = () => {
      const hand = useHandMeasures();
      return <button type="button" onClick={() => void hand?.setScale(3.53, "m").then((sentence) => { said = sentence; })}>Poser par la sonde</button>;
    };
    mount(client, { children: <Pose /> });
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Poser l’échelle" }));
    tap(100, 400);
    tap(300, 400);
    // A removal under way holds the commands.
    let release: () => void = () => undefined;
    state.answer = (command) => new Promise((resolve) => { release = () => resolve(apply(command)); });
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Poser par la sonde" }));
    await waitFor(() => expect(said).toBe("Une modification est en cours d’enregistrement : réessayez dans un instant."));
    expect(state.commands).toHaveLength(1);
    expect(screen.getByLabelText("Longueur réelle de la cote")).toBeInTheDocument();
    await act(async () => release());
  });

  it("announces what a gesture did with no tool on", async () => {
    const { client } = double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] })] });
    mount(client);
    await openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Retirer le tracé 1" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Retirer le tracé" }));
    await waitFor(() => expect(announced()).toHaveTextContent("Tracé retiré."));
    expect(screen.queryByTestId("mesures-main-trait")).not.toBeInTheDocument();
  });

  it("reads the strokes of a page again after a failed reading", async () => {
    const { client } = double({ pages: [page()] });
    const reader = vi.fn<() => Promise<DrawnStrokesReading>>().mockRejectedValueOnce(new Error("lecture"))
      .mockResolvedValue({ status: "read", strokes: strokes() });
    mount(client, { frame: frame({ drawnStrokes: reader }) });
    fireEvent.click(await screen.findByRole("button", { name: "Suivre un trait du plan" }));
    expect(await within(card()).findByText("Les traits de cette page n’ont pas pu être lus : tracez par-dessus.")).toBeInTheDocument();
    fireEvent.click(within(card()).getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(card()).toHaveTextContent("Touchez un trait du plan pour prendre son parcours."));
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("drops a hover that arrives once the tool is off", async () => {
    const { client } = double({ pages: [page()] });
    let hover: ((point: { x: number; y: number }) => void) | undefined;
    let draft = -1;
    const Probe = () => {
      const hand = useHandMeasures();
      hover = hand?.hover;
      draft = hand?.draft.length ?? -1;
      return null;
    };
    mount(client, { children: <Probe /> });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100, "mouse", 1_000);
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    act(() => hover?.(at(300, 100)));
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100, "mouse", 100_000);
    // One vertex, no stale tip from the hover that came while the tool was off.
    expect(draft).toBe(1);
  });
});

describe("retaining the total", () => {
  it("is not offered while a tracé of the poste has no scale, said in the singular and in the plural", async () => {
    const onRetain = vi.fn();
    const retain = { refusal: null, entry: null, affaireEntry: false, onRetain };
    const { unmount } = mount(double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] }),
      page({ page: 4, scale: null, traces: [trace(2, [at(100, 200), at(300, 200)])] })] }).client, { retain });
    await openPanel();
    expect(await screen.findByText("1 tracé sans échelle : posez l’échelle de sa page avant de retenir.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Retenir/ })).not.toBeInTheDocument();
    unmount();
    mount(double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] }),
      page({ page: 4, scale: null, traces: [trace(2, [at(100, 200), at(300, 200)]), trace(3, [at(100, 300), at(300, 300)])] })] }).client, { retain });
    await openPanel();
    expect(await screen.findByText("2 tracés sans échelle : posez l’échelle de leur page avant de retenir.")).toBeInTheDocument();
  });

  it("says when the total adds scales of different provenance, and that a whole-affaire entry keeps its priority", async () => {
    const hand = { from: at(100, 400), to: at(300, 400), length: 3.53, unit: "m" as const, setBy: VIEWER, setAt: "2026-12-08T09:00:00Z" };
    mount(double({ pages: [page({ traces: [trace(1, [at(100, 200), at(300, 200)])] }),
      page({ page: 4, scale: null, hand, traces: [trace(2, [at(100, 200), at(300, 200)])] })] }).client,
    { retain: { refusal: null, entry: null, affaireEntry: true, onRetain: vi.fn() } });
    await openPanel();
    expect(await screen.findByText(/^Somme de mesures à des échelles différentes : page vérifiée · 1\/50 ; échelle posée à la main · 1\/50/))
      .toBeInTheDocument();
    expect(screen.getByText("Ce poste a une saisie pour toute l’affaire : elle garde la priorité sur une saisie de ce plan tant qu’elle n’est pas rattachée à un plan ou retirée."))
      .toBeInTheDocument();
  });
});

describe("beside the counted marks", () => {
  const marksIn = (kind: "idle" | "add", cancelMode = vi.fn()) => ({ mode: kind === "idle" ? { kind } : { kind, point: { x: 0.5, y: 0.5 } },
    cancelMode }) as unknown as CountMarksContextValue;

  it("turns the marks' pointing off when a hand tool turns on, and the hand tool off when the marks start pointing", async () => {
    const cancelMode = vi.fn();
    const { update } = mount(double({ pages: [page()] }).client, { marks: marksIn("add", cancelMode) });
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    expect(cancelMode).toHaveBeenCalled();
    update({ marks: marksIn("idle") });
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    fireEvent.click(screen.getByRole("button", { name: "Tracer une longueur" }));
    expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "true");
    update({ marks: marksIn("add") });
    await waitFor(() => expect(screen.getByRole("button", { name: "Tracer une longueur" })).toHaveAttribute("aria-pressed", "false"));
    expect(screen.queryByTestId("mesures-main-surface")).not.toBeInTheDocument();
  });
});

describe("in « Plan seul »", () => {
  it("keeps the stroke's controls with the toolbar while the panels step aside", async () => {
    const user = userEvent.setup();
    const { client } = double({ pages: [page()] });
    const pageFrame = frame();
    render(
      <HandMeasuresScope projectId={PROJECT} target={target} page={1} client={client} showPage={() => undefined}>
        <Workspace canvasLabel="Plan" canvas={<HandMeasuresLayer frame={pageFrame} />} start={<HandMeasuresPanel />}
          bottom={<div><HandMeasuresStrokeCard /><WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /></WorkspaceToolbar></div>} />
      </HandMeasuresScope>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    await user.click(screen.getByRole("button", { name: "Plan seul" }));
    expect(screen.getByRole("button", { name: "Afficher l’interface" })).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "Retirer le dernier point" })).toBeVisible();
    expect(screen.getByRole("region", { name: "Mesures à la main", hidden: true })).not.toBeVisible();
  });
});
