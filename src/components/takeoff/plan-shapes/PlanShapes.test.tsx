import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CountMarksContext, type CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import {
  at, double as traceDouble, frame, GEOMETRY, ITEM, OTHER_ITEM, page, PLAN, pointerEvent, PROJECT, setUpHandMeasuresTests, tap, trace, VIEWER,
} from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { HandMeasuresLayer } from "@/components/takeoff/hand-measures/HandMeasuresLayer";
import { HandMeasuresScope } from "@/components/takeoff/hand-measures/HandMeasuresScope";
import { HandMeasuresStrokeCard, HandMeasuresToolbarTools } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { WorkspaceToolbar } from "@/components/workspace";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import {
  PLAN_SHAPE_EDIT_REFUSALS, type PlanShapeCommand, type PlanShapeEditResult, type PlanShapesView, type PlanShapeView,
} from "@/lib/takeoff/plan-shapes/contracts";
import type { PlanShapesClient } from "@/lib/takeoff/plan-shapes/client";
import { HAND_STROKE_COLOR_TOKENS } from "@/lib/takeoff/plan-traces/hand-stroke-style";

import { PlanShapeLinkWindow } from "./PlanShapeLinkWindow";
import { PlanShapesLayer } from "./PlanShapesLayer";
import { PlanShapesScope } from "./PlanShapesScope";
import { PlanShapesCard, PlanShapesToolButton } from "./PlanShapesTools";

// The shape tool on the plan (the owner's request, 2026-12-10: « faire des cercles ou des losanges pour mieux repérer ce
// qu'ils souhaitent créer comme poste »): a circle, a diamond or a rectangle posed « à rattacher » by a drag, a tap or the
// keyboard, seen from every poste of the plan until it is linked; a label; the member's own colour and weight.

setUpHandMeasuresTests();
afterEach(() => {
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const POSTE_LABEL = "Regards EU fictifs";
const OTHER_LABEL = "Autre poste fictif";
const target = { itemId: ITEM, unit: "u", plan: PLAN };
const shapeId = (n: number) => `f1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const shape = (n: number, values: Partial<PlanShapeView> = {}): PlanShapeView => ({
  id: shapeId(n), kind: "circle", box: [0.1, 0.1, 0.2, 0.3], label: null, itemId: null, createdBy: VIEWER, createdAt: "2026-12-10T09:00:00Z",
  changedBy: null, changedAt: null, ...values });

/** The reader double: one page of shapes, the commands received, applied as the server applies them. */
function double(options: { shapes?: PlanShapeView[]; edit?: PlanShapesView["edit"]; sent?: string[] } = {}) {
  const state = {
    shapes: options.shapes ?? [],
    revision: options.shapes?.length ? 1 : 0,
    edit: options.edit ?? { allowed: true, reason: null },
    sent: options.sent ?? [],
    commands: [] as PlanShapeCommand[],
  };
  const view = (): PlanShapesView => ({
    planLogicalId: PLAN.logicalId, planContentSha256: PLAN.contentSha256, itemId: ITEM,
    pages: state.revision ? [{ page: 1, revision: state.revision, planFileId: PLAN.planFileId, planGeneration: null,
      geometry: { ...countPageGeometry(GEOMETRY), view_box: [0, 0, 1000, 500] }, shapes: state.shapes }] : [],
    sentItemIds: state.sent, removedItemIds: [], edit: state.edit, viewerId: VIEWER, names: {},
    postes: { [ITEM]: POSTE_LABEL, [OTHER_ITEM]: OTHER_LABEL },
  });
  const apply = (command: PlanShapeCommand): PlanShapeEditResult => {
    if (command.seen_revision !== state.revision) return { outcome: "stale", revision: state.revision };
    for (const gesture of command.gestures) {
      if (gesture.type === "add") state.shapes.push(shape(0, { id: gesture.id, kind: gesture.kind, box: gesture.box, label: gesture.label,
        itemId: gesture.item_id }));
      if (gesture.type === "remove") state.shapes = state.shapes.filter((entry) => entry.id !== gesture.id);
      if (gesture.type === "label") state.shapes = state.shapes.map((entry) => (entry.id === gesture.id ? { ...entry, label: gesture.label } : entry));
      if (gesture.type === "link") state.shapes = state.shapes.map((entry) => (entry.id === gesture.id ? { ...entry, itemId: gesture.item_id } : entry));
    }
    state.revision += 1;
    return { outcome: "applied", revision: state.revision };
  };
  const client = {
    read: vi.fn(async () => view()),
    edit: vi.fn(async (command: PlanShapeCommand) => {
      state.commands.push(command);
      return apply(command);
    }),
  } as unknown as PlanShapesClient;
  return { state, client };
}

/** The poste's marks as the shapes see them: open on page 1, the marks shown, « Ajouter un repère » at a point. */
function marksOf(shown: Array<{ x: number; y: number; state: string }> = [], options: { nextAfter?: string } = {}) {
  const addAt = vi.fn((): "added" | "asked" | null => "added");
  const value = { status: "ready", answer: { answerId: "a1000000-0000-4000-8000-000000000001", jobId: "b1000000-0000-4000-8000-000000000001",
    scopePages: [1] }, page: 1, mode: { kind: "idle" }, cancelMode: vi.fn(), addAt,
    loaded: options.nextAfter ? { nextAfter: options.nextAfter } : null,
    shown: shown.map((mark, index) => ({ markId: `m${index}`, origin: "manual", mark: null, unsaved: false, ...mark })) };
  return { addAt, value: value as unknown as CountMarksContextValue };
}

function mount(client: PlanShapesClient, options: { unit?: string; marks?: CountMarksContextValue; rail?: boolean } = {}) {
  const content = (
    <div data-workspace="">
      <PlanShapesScope projectId={PROJECT} target={{ ...target, unit: options.unit ?? target.unit }} page={1} client={client}>
        <WorkspaceToolbar label="Outils du plan"><PlanShapesToolButton rail={options.rail} /></WorkspaceToolbar>
        <PlanShapesCard />
        <PlanShapesLayer frame={frame()} />
        <PlanShapeLinkWindow projectId={PROJECT} canReview createJob={null} />
      </PlanShapesScope>
    </div>
  );
  return render(options.marks ? <CountMarksContext.Provider value={options.marks}>{content}</CountMarksContext.Provider> : content);
}

/** The affaire's list as « Rattacher la forme » reads it: the poste shown and another one. */
function serveList() {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/takeoff/item-list")
    ? Response.json({ ok: true, data: { canWrite: true, current: { revision: 3, items: [
      { id: OTHER_ITEM, label: OTHER_LABEL, sections: [{ id: "s1", title: "Réseaux" }], expectedUnit: "ml" },
      { id: ITEM, label: POSTE_LABEL, sections: [], expectedUnit: "u" },
    ] } } })
    : Response.json({ ok: false, error: { code: "NOT_FOUND", message: "x" } }, { status: 404 }))));
}

const toolbar = () => within(screen.getByRole("toolbar", { name: "Outils du plan" }));
const tool = () => toolbar().findByRole("button", { name: "Forme" });
const surface = () => screen.getByTestId("formes-surface");
const card = () => within(screen.getByTestId("formes-carte"));

/** A drag of the mouse on the surface, in pixels of the sheet (the page at scale 1). */
function drag(from: { x: number; y: number }, to: { x: number; y: number }) {
  pointerEvent(surface(), "pointerdown", { pointerId: 1, pointerType: "mouse", clientX: from.x, clientY: from.y });
  pointerEvent(surface(), "pointermove", { pointerId: 1, pointerType: "mouse", clientX: to.x, clientY: to.y });
  pointerEvent(surface(), "pointerup", { pointerId: 1, pointerType: "mouse", clientX: to.x, clientY: to.y });
}

describe("the shapes of the plan", () => {
  it("draws what the poste sees: the shapes « à rattacher » dashed, its own in the member's pattern, never another poste's", async () => {
    mount(double({ shapes: [shape(1), shape(2, { kind: "rectangle", itemId: ITEM }), shape(3, { kind: "diamond", itemId: OTHER_ITEM })] }).client);
    await waitFor(() => expect(screen.getAllByTestId("formes-forme")).toHaveLength(2));
    const [unlinked, own] = screen.getAllByTestId("formes-forme");
    expect(unlinked).toHaveAttribute("data-shape", shapeId(1));
    expect(unlinked).toHaveAttribute("data-dashed", "true");
    expect(own).toHaveAttribute("data-shape", shapeId(2));
    expect(own).not.toHaveAttribute("data-dashed");
    // Round caps, as the tracés have them: the zero-length dashes of « Pointillés » are drawn as dots.
    expect(own.querySelector('[stroke-linecap="round"]')).not.toBeNull();
    expect(document.querySelector(`[data-testid="formes-forme"][data-shape="${shapeId(3)}"]`)).toBeNull();
  });

  it("poses a rectangle by a drag, « à rattacher », then takes it back on « Annuler »", async () => {
    const { client, state } = double();
    mount(client);
    fireEvent.click(await tool());
    expect(await tool()).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(card().getByRole("button", { name: "Rectangle" }));
    drag({ x: 100, y: 100 }, { x: 300, y: 200 });

    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0]).toMatchObject({ seen_revision: 0, page: { page: 1, plan_logical_id: PLAN.logicalId },
      gestures: [{ type: "add", kind: "rectangle", box: [0.1, 0.2, 0.3, 0.4], label: null, item_id: null }] });
    const notice = await screen.findByTestId("formes-avis");
    expect(notice).toHaveTextContent("Forme posée, à rattacher.");
    // The tool stays on for the next shape.
    expect(await tool()).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(within(notice).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toEqual([{ type: "remove", id: (state.commands[0].gestures[0] as { id: string }).id }]);
    await waitFor(() => expect(screen.queryAllByTestId("formes-forme")).toHaveLength(0));
  });

  it("poses a circle of about two centimetres where a tap lands, the tool turned on by F", async () => {
    const { client, state } = double();
    mount(client);
    await tool();
    await waitFor(() => expect(screen.getByTestId("formes-calque")).toBeInTheDocument());
    fireEvent.keyDown(document.body, { key: "f" });
    expect(await tool()).toHaveAttribute("aria-pressed", "true");
    drag({ x: 500, y: 250 }, { x: 501, y: 251 });

    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toMatchObject([{ type: "add", kind: "circle", box: [0.472, 0.444, 0.528, 0.556] }]);
    fireEvent.keyDown(document.body, { key: "f" });
    expect(await tool()).toHaveAttribute("aria-pressed", "false");
  });

  it("from the keyboard: the arrows move a pointer, Enter poses a shape there, Escape leaves the tool", async () => {
    const { client, state } = double();
    mount(client);
    fireEvent.click(await tool());
    await waitFor(() => expect(surface()).toHaveFocus());
    fireEvent.keyDown(surface(), { key: "ArrowRight", shiftKey: true });
    expect(screen.getByTestId("formes-reticule")).toHaveStyle({ left: "51%", top: "50%" });
    fireEvent.keyDown(surface(), { key: "Enter" });

    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toMatchObject([{ type: "add", kind: "circle", box: [0.482, 0.444, 0.538, 0.556] }]);
    fireEvent.keyDown(surface(), { key: "Escape" });
    expect(await tool()).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("formes-surface")).toBeNull();
  });

  it("does not reopen a shape when its label is saved after the selection has moved on", async () => {
    const { client } = double({ shapes: [shape(1, { label: "Regard" })] });
    const pause = Promise.withResolvers<void>();
    const edit = client.edit;
    mount({ ...client, edit: async (command) => { await pause.promise; return edit(command); } });
    fireEvent.click(await screen.findByRole("button", { name: "Cercle « Regard », à rattacher" }));
    const chosen = within(screen.getByTestId("formes-forme-choisie"));
    fireEvent.change(chosen.getByRole("textbox", { name: "Libellé de la forme" }), { target: { value: "Regard EU" } });
    fireEvent.click(chosen.getByRole("button", { name: "Enregistrer" }));
    fireEvent.click(chosen.getByRole("button", { name: "Fermer" }));
    expect(screen.queryByTestId("formes-forme-choisie")).toBeNull();
    await act(async () => { pause.resolve(); });
    await screen.findByRole("button", { name: "Cercle « Regard EU », à rattacher" });
    expect(screen.queryByTestId("formes-forme-choisie")).toBeNull();
  });

  it("selects a shape by its label, renames it, removes it and puts it back on « Rétablir »", async () => {
    const { client, state } = double({ shapes: [shape(1, { label: "Regard à créer" })] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Cercle « Regard à créer », à rattacher" }));
    const chosen = within(screen.getByTestId("formes-forme-choisie"));
    expect(chosen.getByTestId("formes-a-rattacher")).toHaveTextContent("À rattacher");

    const field = chosen.getByRole("textbox", { name: "Libellé de la forme" });
    expect(field).toHaveValue("Regard à créer");
    fireEvent.change(field, { target: { value: "Regard EU" } });
    fireEvent.click(chosen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "label", id: shapeId(1), label: "Regard EU" }]);

    fireEvent.click(await within(screen.getByTestId("formes-forme-choisie")).findByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toEqual([{ type: "remove", id: shapeId(1) }]);
    const notice = await screen.findByTestId("formes-avis");
    expect(notice).toHaveTextContent("Forme retirée.");
    expect(screen.queryByTestId("formes-forme-choisie")).toBeNull();

    fireEvent.click(within(notice).getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(state.commands).toHaveLength(3));
    expect(state.commands[2].gestures).toMatchObject([{ type: "add", kind: "circle", box: [0.1, 0.1, 0.2, 0.3], label: "Regard EU", item_id: null }]);
    expect((state.commands[2].gestures[0] as { id: string }).id).not.toBe(shapeId(1));
  });

  it("offers « Nommer » after a shape is posed: its card opens with the focus on its label", async () => {
    const { client } = double();
    mount(client);
    fireEvent.click(await tool());
    drag({ x: 100, y: 100 }, { x: 300, y: 300 });
    fireEvent.click(within(await screen.findByTestId("formes-avis")).getByRole("button", { name: "Nommer" }));
    const field = await within(screen.getByTestId("formes-forme-choisie")).findByRole("textbox", { name: "Libellé de la forme" });
    await waitFor(() => expect(field).toHaveFocus());
    // Typing F in the field types it: the tool's key is not taken there.
    fireEvent.keyDown(field, { key: "f" });
    expect(await tool()).toHaveAttribute("aria-pressed", "true");
  });

  it("keeps a shape whose poste's plan was sent to the estimate as it is: no label to change, no « Retirer »", async () => {
    mount(double({ shapes: [shape(1, { kind: "rectangle", itemId: ITEM })], sent: [ITEM] }).client);
    fireEvent.click(await screen.findByRole("button", { name: `Rectangle, rattaché au poste ${POSTE_LABEL}` }));
    const chosen = within(screen.getByTestId("formes-forme-choisie"));
    expect(chosen.getByText(/ne change plus/)).toBeInTheDocument();
    expect(chosen.queryByRole("textbox")).toBeNull();
    expect(chosen.queryByRole("button", { name: "Retirer" })).toBeNull();
  });

  it("reads and poses no shape on a framed plan whose PDF is not checked against its perimeter", async () => {
    const { client } = double({ shapes: [shape(1)] });
    render(
      <div data-workspace="">
        <PlanShapesScope projectId={PROJECT} target={target} unverified page={1} client={client}>
          <WorkspaceToolbar label="Outils du plan"><PlanShapesToolButton /></WorkspaceToolbar>
          <PlanShapesLayer frame={frame()} />
        </PlanShapesScope>
      </div>,
    );
    const dimmed = await toolbar().findByRole("button", { name: /^Forme · Le PDF affiché n’est pas vérifié/ });
    expect(dimmed).toHaveAttribute("aria-disabled", "true");
    expect(client.read).not.toHaveBeenCalled();
    expect(screen.queryAllByTestId("formes-forme")).toHaveLength(0);
  });

  it("dims the tool with its reason where the member may not pose a shape", async () => {
    mount(double({ edit: { allowed: false, reason: "forbidden" } }).client);
    const dimmed = await toolbar().findByRole("button", { name: /^Forme · Lecture seule/ });
    expect(dimmed).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(document.body, { key: "f" });
    expect(screen.queryByTestId("formes-surface")).toBeNull();
  });

  it("stands in the rail right after its mark, dimmed or not: the tool's card finds it there to stand beside it", async () => {
    const mark = () => document.querySelector("[data-plan-shapes-tool]")?.nextElementSibling;
    const shown = mount(double().client, { rail: true });
    expect(mark()).toBe(await tool());
    shown.unmount();
    mount(double({ edit: { allowed: false, reason: "forbidden" } }).client, { rail: true });
    expect(mark()).toBe(await toolbar().findByRole("button", { name: /^Forme · Lecture seule/ }));
  });

  it("chooses the kind of shape and the look of its line in the tool's menu, without turning it on", async () => {
    mount(double({ shapes: [shape(1)] }).client);
    await waitFor(() => expect(screen.getAllByTestId("formes-forme")).toHaveLength(1));
    fireEvent.contextMenu(await tool(), { button: 2 });
    const menu = screen.getByRole("menu", { name: "Trait de « Forme »" });
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Losange" }));
    expect(within(menu).getByRole("menuitemradio", { name: "Losange" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "Rouge" }));
    expect(await tool()).toHaveAttribute("aria-pressed", "false");
    // The shapes are drawn in the colour chosen; the line of the measures keeps its own.
    expect(screen.getByTestId("formes-forme").querySelector(`[stroke="${HAND_STROKE_COLOR_TOKENS.red}"]`)).not.toBeNull();
  });

  it("reads the page again when someone wrote on it meanwhile, and replays the gesture once on what it holds", async () => {
    const { client, state } = double({ shapes: [shape(1)] });
    mount(client);
    await waitFor(() => expect(screen.getAllByTestId("formes-forme")).toHaveLength(1));
    // A colleague's shape lands on the page after it was read.
    state.shapes.push(shape(2, { box: [0.6, 0.6, 0.7, 0.8] }));
    state.revision += 1;
    fireEvent.click(await tool());
    drag({ x: 100, y: 300 }, { x: 300, y: 450 });

    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[0].seen_revision).toBe(1);
    expect(state.commands[1].seen_revision).toBe(2);
    expect(state.commands[1].intent_key).not.toBe(state.commands[0].intent_key);
    await waitFor(() => expect(screen.getAllByTestId("formes-forme")).toHaveLength(3));
  });

  it("sends quick gestures one after the other, each under the revision the one before it left", async () => {
    const { client } = double();
    const edit = client.edit as ReturnType<typeof vi.fn>;
    const applied = edit.getMockImplementation() as (command: PlanShapeCommand) => Promise<PlanShapeEditResult>;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      await held;
      return applied(command);
    });
    mount(client);
    fireEvent.click(await tool());
    drag({ x: 100, y: 100 }, { x: 300, y: 200 });
    drag({ x: 400, y: 100 }, { x: 600, y: 200 });
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));
    release();

    await waitFor(() => expect(screen.getAllByTestId("formes-forme")).toHaveLength(2));
    // The second shape waited for the first one's answer: sent once, under the revision the first left, never stale.
    expect(edit.mock.calls.map(([command]) => (command as PlanShapeCommand).seen_revision)).toEqual([0, 1]);
  });

  it("does not replay a removal on a shape someone else changed meanwhile: it says the page changed", async () => {
    const { client, state } = double({ shapes: [shape(1)] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    // A colleague links the shape to another poste after it was read.
    state.shapes = state.shapes.map((entry) => ({ ...entry, itemId: OTHER_ITEM }));
    state.revision += 1;
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Retirer" }));

    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Les formes de cette page ont changé entre-temps");
    expect(state.commands).toHaveLength(1);
    expect(state.shapes).toHaveLength(1);
  });

  it("does not replay a removal on a shape a colleague changed and changed back: its last change tells", async () => {
    const { client, state } = double({ shapes: [shape(1)] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    // A colleague links the shape to another poste, then unlinks it: the same content, another last change.
    state.shapes = state.shapes.map((entry) => ({ ...entry, changedBy: "c1000000-0000-4000-8000-000000000009",
      changedAt: "2026-12-10T10:00:00Z" }));
    state.revision += 2;
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Retirer" }));

    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Les formes de cette page ont changé entre-temps");
    expect(state.commands).toHaveLength(1);
    expect(state.shapes).toHaveLength(1);
  });

  it("sends a command again, as it was, when its answer was lost: written once, never a second shape", async () => {
    const { client, state } = double();
    const edit = client.edit as ReturnType<typeof vi.fn>;
    const applied = edit.getMockImplementation() as (command: PlanShapeCommand) => Promise<PlanShapeEditResult>;
    // The command is written, then its answer is lost on the way back.
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      await applied(command);
      throw new TakeoffApiError("Impossible d’enregistrer les formes du plan.", 0, null, null);
    });
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      state.commands.push(command);
      return { outcome: "replayed", revision: state.revision };
    });
    mount(client);
    fireEvent.click(await tool());
    drag({ x: 100, y: 100 }, { x: 300, y: 200 });

    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Forme posée, à rattacher.");
    expect(state.commands).toHaveLength(2);
    expect(state.commands[1]).toEqual(state.commands[0]);
    expect(state.shapes).toHaveLength(1);
  });

  it("forgets what the card offered to undo once another page is shown: « Rétablir » never lands on that page", async () => {
    const { client, state } = double({ shapes: [shape(1)] });
    const view = (page: number) => (
      <div data-workspace="">
        <PlanShapesScope projectId={PROJECT} target={target} page={page} client={client}>
          <WorkspaceToolbar label="Outils du plan"><PlanShapesToolButton /></WorkspaceToolbar>
          <PlanShapesCard />
          <PlanShapesLayer frame={frame()} />
        </PlanShapesScope>
      </div>
    );
    const { rerender } = render(view(1));
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Retirer" }));
    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Forme retirée.");

    rerender(view(2));
    await waitFor(() => expect(screen.queryByTestId("formes-avis")).toBeNull());
    expect(state.commands).toHaveLength(1);
  });

  it("says nothing on another page of a removal answered after the member left: « Rétablir » never reaches it", async () => {
    const { client, state } = double({ shapes: [shape(1)] });
    const edit = client.edit as ReturnType<typeof vi.fn>;
    const applied = edit.getMockImplementation() as (command: PlanShapeCommand) => Promise<PlanShapeEditResult>;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      await held;
      return applied(command);
    });
    const view = (page: number) => (
      <div data-workspace="">
        <PlanShapesScope projectId={PROJECT} target={target} page={page} client={client}>
          <PlanShapesCard />
          <PlanShapesLayer frame={frame()} />
        </PlanShapesScope>
      </div>
    );
    const { rerender } = render(view(1));
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Retirer" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));

    rerender(view(2));
    release();
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
    // The answer's last steps settle (the write, its queue, the gesture's own continuation).
    await act(async () => { for (let step = 0; step < 10; step += 1) await Promise.resolve(); });
    expect(state.shapes).toHaveLength(0);
    expect(screen.queryByTestId("formes-avis")).toBeNull();
    // Nor is it said once the member is back on the page it was made on.
    rerender(view(1));
    expect(screen.queryByTestId("formes-avis")).toBeNull();
    expect(state.commands).toHaveLength(1);
  });
});

describe("a shape linked to a poste", () => {
  it("links a shape « à rattacher » to another poste from its card: it leaves this poste's plan, « Annuler » brings it back", async () => {
    serveList();
    const { client, state } = double({ shapes: [shape(1, { label: "Regard à créer" })] });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Cercle « Regard à créer », à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));

    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    // The poste shown first, said so; the other one after it.
    const choices = await window.findAllByRole("radio");
    expect(choices.map((choice) => choice.closest("label")!.textContent)).toEqual([`${POSTE_LABEL} (u)Poste affiché`, `${OTHER_LABEL} (ml)`]);
    fireEvent.change(window.getByRole("searchbox", { name: "Rechercher un poste" }), { target: { value: "reseaux" } });
    expect(window.getAllByRole("radio")).toHaveLength(1);
    fireEvent.click(window.getByRole("button", { name: "Rattacher" }));

    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "link", id: shapeId(1), item_id: OTHER_ITEM }]);
    expect(await screen.findByTestId("formes-avis")).toHaveTextContent(`Forme rattachée à « ${OTHER_LABEL} »`);
    await waitFor(() => expect(screen.queryAllByTestId("formes-forme")).toHaveLength(0));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(within(screen.getByTestId("formes-avis")).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toEqual([{ type: "link", id: shapeId(1), item_id: null }]);
    await waitFor(() => expect(screen.getAllByTestId("formes-forme")).toHaveLength(1));
  });

  it("leaves out of the window a poste whose quantity on this plan was sent, though it carries no shape", async () => {
    serveList();
    mount(double({ shapes: [shape(1, { label: "Regard à créer" })], sent: [OTHER_ITEM] }).client);
    fireEvent.click(await screen.findByRole("button", { name: "Cercle « Regard à créer », à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));
    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    const choices = await window.findAllByRole("radio");
    expect(choices.map((choice) => choice.closest("label")!.textContent)).toEqual([`${POSTE_LABEL} (u)Poste affiché`]);
  });

  it("says a link refused in the window, with the command's own sentence, and keeps the window open", async () => {
    serveList();
    const { client, state } = double({ shapes: [shape(1, { label: "Regard à créer" })] });
    (client.edit as ReturnType<typeof vi.fn>).mockImplementationOnce(async (command: PlanShapeCommand) => {
      state.commands.push(command);
      throw new TakeoffApiError("x", 409, null, "TAKEOFF_SHAPES_PLAN_SENT");
    });
    mount(client);
    fireEvent.click(await screen.findByRole("button", { name: "Cercle « Regard à créer », à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));
    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    await window.findAllByRole("radio");
    fireEvent.click(window.getByRole("button", { name: "Rattacher" }));
    expect(await window.findByTestId("formes-rattacher-erreur")).toHaveTextContent(PLAN_SHAPE_EDIT_REFUSALS.TAKEOFF_SHAPES_PLAN_SENT);
    expect(screen.queryByTestId("formes-avis")).toBeNull();
  });

  it("counts a shape linked to the poste shown, counted in pieces: one mark of the poste at its centre, not saved", async () => {
    serveList();
    const marks = marksOf();
    const { client, state } = double({ shapes: [shape(1, { box: [0.2, 0.2, 0.4, 0.6] })] });
    mount(client, { marks: marks.value });
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));
    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    fireEvent.click((await window.findAllByRole("radio"))[0]);
    fireEvent.click(window.getByRole("button", { name: "Rattacher" }));

    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "link", id: shapeId(1), item_id: ITEM }]);
    await waitFor(() => expect(marks.addAt).toHaveBeenCalledTimes(1));
    const [centre] = marks.addAt.mock.calls[0] as unknown as [{ x: number; y: number }];
    expect(centre.x).toBeCloseTo(0.3, 9);
    expect(centre.y).toBeCloseTo(0.4, 9);
    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Forme rattachée à ce poste. Repère ajouté au centre de la forme, non enregistré");
  });

  it("says a shape counted already, and counts none on a poste measured in metres", async () => {
    const counted = marksOf([{ x: 0.3, y: 0.4, state: "retained" }]);
    const first = mount(double({ shapes: [shape(1, { box: [0.2, 0.2, 0.4, 0.6], itemId: ITEM })] }).client, { marks: counted.value });
    fireEvent.click(await screen.findByRole("button", { name: `Cercle, rattaché au poste ${POSTE_LABEL}` }));
    expect(within(screen.getByTestId("formes-forme-choisie")).getByTestId("formes-comptee")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Compter cette forme" })).toBeNull();
    first.unmount();

    const none = marksOf();
    mount(double({ shapes: [shape(1, { itemId: ITEM })] }).client, { marks: none.value, unit: "ml" });
    fireEvent.click(await screen.findByRole("button", { name: `Cercle, rattaché au poste ${POSTE_LABEL}` }));
    expect(screen.queryByRole("button", { name: "Compter cette forme" })).toBeNull();
    expect(screen.queryByTestId("formes-comptee")).toBeNull();
  });

  it("counts no shape over a proposed mark, nor on a page whose marks are not all read: it says why", async () => {
    const proposed = marksOf([{ x: 0.3, y: 0.4, state: "proposed" }]);
    const first = mount(double({ shapes: [shape(1, { box: [0.2, 0.2, 0.4, 0.6], itemId: ITEM })] }).client, { marks: proposed.value });
    fireEvent.click(await screen.findByRole("button", { name: `Cercle, rattaché au poste ${POSTE_LABEL}` }));
    expect(screen.getByTestId("formes-comptage")).toHaveTextContent("Un repère proposé est déjà dans la forme");
    expect(screen.queryByTestId("formes-comptee")).toBeNull();
    expect(screen.queryByRole("button", { name: "Compter cette forme" })).toBeNull();
    first.unmount();

    const partial = marksOf([], { nextAfter: "m-500" });
    mount(double({ shapes: [shape(1, { itemId: ITEM })] }).client, { marks: partial.value });
    fireEvent.click(await screen.findByRole("button", { name: `Cercle, rattaché au poste ${POSTE_LABEL}` }));
    expect(screen.getByTestId("formes-comptage")).toHaveTextContent("Les repères de cette page ne sont pas tous lus");
    expect(screen.queryByRole("button", { name: "Compter cette forme" })).toBeNull();
    expect(partial.addAt).not.toHaveBeenCalled();
  });

  it("counts nothing when the member moved to another poste before the link was written", async () => {
    serveList();
    const marks = marksOf();
    const { client } = double({ shapes: [shape(1)] });
    const edit = client.edit as ReturnType<typeof vi.fn>;
    const applied = edit.getMockImplementation() as (command: PlanShapeCommand) => Promise<PlanShapeEditResult>;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      await held;
      return applied(command);
    });
    const view = (itemId: string) => (
      <CountMarksContext.Provider value={marks.value}>
        <div data-workspace="">
          <PlanShapesScope projectId={PROJECT} target={{ ...target, itemId }} page={1} client={client}>
            <PlanShapesCard />
            <PlanShapesLayer frame={frame()} />
            <PlanShapeLinkWindow projectId={PROJECT} canReview createJob={null} />
          </PlanShapesScope>
        </div>
      </CountMarksContext.Provider>
    );
    const { rerender } = render(view(ITEM));
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));
    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    fireEvent.click((await window.findAllByRole("radio"))[0]);
    fireEvent.click(window.getByRole("button", { name: "Rattacher" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));

    rerender(view(OTHER_ITEM));
    release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(marks.addAt).not.toHaveBeenCalled();
  });

  it("counts nothing when the member left the poste and came back before the link was written", async () => {
    serveList();
    const marks = marksOf();
    const { client } = double({ shapes: [shape(1)] });
    const edit = client.edit as ReturnType<typeof vi.fn>;
    const applied = edit.getMockImplementation() as (command: PlanShapeCommand) => Promise<PlanShapeEditResult>;
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      await held;
      return applied(command);
    });
    const view = (itemId: string) => (
      <CountMarksContext.Provider value={marks.value}>
        <div data-workspace="">
          <PlanShapesScope projectId={PROJECT} target={{ ...target, itemId }} page={1} client={client}>
            <PlanShapesCard />
            <PlanShapesLayer frame={frame()} />
            <PlanShapeLinkWindow projectId={PROJECT} canReview createJob={null} />
          </PlanShapesScope>
        </div>
      </CountMarksContext.Provider>
    );
    const { rerender } = render(view(ITEM));
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));
    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    fireEvent.click((await window.findAllByRole("radio"))[0]);
    fireEvent.click(window.getByRole("button", { name: "Rattacher" }));
    await waitFor(() => expect(edit).toHaveBeenCalledTimes(1));

    rerender(view(OTHER_ITEM));
    rerender(view(ITEM));
    release();
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
    expect(marks.addAt).not.toHaveBeenCalled();
  });

  it("counts nothing when a colleague linked the shape elsewhere before it was read again", async () => {
    serveList();
    const marks = marksOf();
    const { client, state } = double({ shapes: [shape(1)] });
    const edit = client.edit as ReturnType<typeof vi.fn>;
    const applied = edit.getMockImplementation() as (command: PlanShapeCommand) => Promise<PlanShapeEditResult>;
    edit.mockImplementationOnce(async (command: PlanShapeCommand) => {
      const result = await applied(command);
      // Right after the link, before the shapes are read again, a colleague links it to another poste.
      state.shapes = state.shapes.map((entry) => ({ ...entry, itemId: OTHER_ITEM }));
      state.revision += 1;
      return result;
    });
    mount(client, { marks: marks.value });
    fireEvent.click(await screen.findByRole("button", { name: "Cercle, à rattacher" }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Rattacher…" }));
    const window = within(await screen.findByRole("dialog", { name: "Rattacher la forme" }));
    fireEvent.click((await window.findAllByRole("radio"))[0]);
    fireEvent.click(window.getByRole("button", { name: "Rattacher" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(marks.addAt).not.toHaveBeenCalled();
  });

  it("counts a linked shape on « Compter cette forme », and detaches it on « Détacher »", async () => {
    const marks = marksOf();
    const { client, state } = double({ shapes: [shape(1, { itemId: ITEM })] });
    mount(client, { marks: marks.value });
    fireEvent.click(await screen.findByRole("button", { name: `Cercle, rattaché au poste ${POSTE_LABEL}` }));
    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Compter cette forme" }));
    expect(marks.addAt).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Repère ajouté au centre de la forme");

    fireEvent.click(within(screen.getByTestId("formes-forme-choisie")).getByRole("button", { name: "Détacher" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "link", id: shapeId(1), item_id: null }]);
    expect(await screen.findByTestId("formes-avis")).toHaveTextContent("Forme détachée : elle est de nouveau à rattacher.");
  });
});

describe("Gomme du métré", () => {
  const eraser = () => toolbar().findByRole("button", { name: "Gomme du métré" });
  const point = { pointerId: 1, pointerType: "mouse", clientX: 100, clientY: 100 };

  it("shelves the last placement while erasing and brings its undo back on Escape", async () => {
    const { state, client } = double();
    mount(client, { rail: true });
    fireEvent.click(await tool());
    drag({ x: 100, y: 100 }, { x: 300, y: 200 });
    await screen.findByTestId("formes-avis");
    fireEvent.click(await eraser());
    expect(screen.getByTestId("gomme-consigne")).toBeVisible();
    expect(screen.queryByTestId("formes-avis")).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(card().getByRole("button", { name: "Annuler" })).toBeVisible();
    expect(state.commands).toHaveLength(1);
  });

  it("previews the hovered outline, removes only that shape on a click and restores it without touching its counted mark", async () => {
    const { state, client } = double({ shapes: [shape(1, { itemId: ITEM, label: "Regard" }), shape(2)] });
    const marks = marksOf([{ x: 0.15, y: 0.2, state: "retained" }]);
    mount(client, { rail: true, marks: marks.value });
    const button = await eraser();
    expect(document.querySelector("[data-plan-eraser-tool]")?.nextElementSibling).toBe(button);
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-pressed", "true");
    const [first, second] = screen.getAllByTestId("formes-cible");
    fireEvent.pointerOver(first);
    expect(first).toHaveAttribute("stroke", "var(--color-danger)");
    expect(second).toHaveAttribute("stroke", "transparent");
    expect(state.commands).toHaveLength(0);
    fireEvent.pointerOut(first);
    expect(first).toHaveAttribute("stroke", "transparent");
    pointerEvent(first, "pointerdown", point);
    pointerEvent(first, "pointerup", point);
    fireEvent.click(first, { ...point, detail: 1 });
    const notice = await screen.findByTestId("formes-avis");
    expect(state.commands).toHaveLength(1);
    expect(state.commands[0].gestures).toEqual([{ type: "remove", id: shapeId(1) }]);
    pointerEvent(second, "pointerdown", point);
    fireEvent.click(second, { ...point, detail: 2 });
    fireEvent.click(within(notice).getByRole("button", { name: "Rétablir" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    expect(state.commands[1].gestures).toMatchObject([{ type: "add", label: "Regard", item_id: ITEM }]);
    expect(marks.addAt).not.toHaveBeenCalled();
    expect(marks.value.shown).toHaveLength(1);
  });

  it("never removes on a pan, a cancelled touch, a click without a press or an unrelated key", async () => {
    const { state, client } = double({ shapes: [shape(1)] });
    mount(client);
    await eraser();
    fireEvent.keyDown(document.body, { key: "g", ctrlKey: true });
    expect(screen.queryByTestId("gomme-consigne")).toBeNull();
    fireEvent.keyDown(document.body, { key: "g" });
    expect(screen.getByTestId("gomme-consigne")).toHaveTextContent("Échap");
    const edge = screen.getByTestId("formes-cible");
    pointerEvent(edge, "pointerdown", point);
    pointerEvent(edge, "pointermove", { ...point, clientX: 150 });
    fireEvent.click(edge, { ...point, detail: 1 });
    pointerEvent(edge, "pointerdown", { ...point, pointerType: "touch" });
    pointerEvent(edge, "pointercancel", { ...point, pointerType: "touch" });
    fireEvent.click(edge, { ...point, detail: 1 });
    fireEvent.click(edge, { ...point, detail: 1 });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(await eraser()).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(edge);
    expect(screen.getByTestId("formes-forme-choisie")).toBeInTheDocument();
    expect(state.commands).toHaveLength(0);
  });

  it("keeps the unsaved label when the eraser is requested and allows erasing again after saving", async () => {
    const { state, client } = double({ shapes: [shape(1, { label: "Regard" })] });
    mount(client);
    const button = await eraser();
    fireEvent.click(screen.getByTestId("formes-etiquette"));
    const field = screen.getByRole("textbox", { name: "Libellé de la forme" });
    fireEvent.change(field, { target: { value: "Regard EU" } });
    fireEvent.click(button);
    fireEvent.keyDown(document.body, { key: "g" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("textbox", { name: "Libellé de la forme" })).toHaveValue("Regard EU");
    expect(state.commands).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    fireEvent.click(await eraser());
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(state.commands).toHaveLength(1);
    expect(state.commands[0].gestures).toEqual([{ type: "label", id: shapeId(1), label: "Regard EU" }]);
  });

  it("accepts the first Enter on a label after an interrupted pointer gesture without a click", async () => {
    const keyboard = userEvent.setup();
    const { state, client } = double({ shapes: [shape(1, { label: "Regard" })] });
    mount(client);
    fireEvent.click(await eraser());
    const label = screen.getByTestId("formes-etiquette");
    pointerEvent(label, "pointerdown", point);
    pointerEvent(label, "pointercancel", point);
    expect(state.commands).toHaveLength(0);
    act(() => label.focus());
    await keyboard.keyboard("{Enter}");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(state.commands[0].gestures).toEqual([{ type: "remove", id: shapeId(1) }]);
  });

  it("leaves ChatGPT pointing active on both G and a toolbar click, including a change since the last render", async () => {
    const { state, client } = double({ shapes: [shape(1)] });
    mount(client);
    const button = await eraser();
    const isActive = vi.fn(() => true);
    const toggle = vi.fn();
    Object.defineProperty(document, "oai", { configurable: true, value: { annotation: { isActive, toggle } } });
    try {
      expect(fireEvent.keyDown(document.body, { key: "g" })).toBe(true);
      expect(button).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "false");
      expect(toggle).not.toHaveBeenCalled();
      expect(state.commands).toHaveLength(0);
      isActive.mockReturnValue(false);
      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-pressed", "true");
    } finally { Reflect.deleteProperty(document, "oai"); }
  });

  it("keeps frozen shapes locked next to an editable one and yields to another tool", async () => {
    const { state, client } = double({ shapes: [shape(1, { itemId: ITEM }), shape(2)], sent: [ITEM] });
    mount(client);
    fireEvent.click(await tool());
    fireEvent.click(await eraser());
    expect(screen.queryByTestId("formes-surface")).toBeNull();
    const [locked] = screen.getAllByTestId("formes-cible");
    fireEvent.pointerOver(locked);
    expect(locked).toHaveAttribute("stroke", "transparent");
    fireEvent.click(locked);
    const label = screen.getByRole("button", { name: /Retirer la forme.*rattaché au poste/ });
    expect(label).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(label);
    fireEvent.click(await tool());
    expect(await eraser()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("formes-surface")).toBeInTheDocument();
    expect(state.commands).toHaveLength(0);
  });

  it("cannot be armed in read-only mode", async () => {
    const { state, client } = double({ shapes: [shape(1)], edit: { allowed: false, reason: "forbidden" } });
    mount(client);
    const button = await toolbar().findByRole("button", { name: /^Gomme du métré · Lecture seule/ });
    fireEvent.click(button);
    fireEvent.keyDown(document.body, { key: "g" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(state.commands).toHaveLength(0);
  });

  function mountMeasures(options: { sent?: string[]; pinched?: boolean; shapes?: PlanShapeView[] } = {}) {
    const line = trace(1, [at(100, 100), at(300, 100)]);
    const surface = trace(2, [at(300, 300), at(500, 300), at(500, 400), at(300, 400)], { kind: "surface" });
    const measures = traceDouble({ pages: [page({ traces: [line, surface] })], sent: options.sent });
    const forms = double({ shapes: options.shapes });
    const scene = (number: number) => {
      const shown = frame({ page: number, pinchedSince: () => Boolean(options.pinched) });
      const poste = { ...target, unit: "m" };
      return (
        <div data-workspace="">
          <HandMeasuresScope projectId={PROJECT} target={poste} page={number} showPage={() => undefined} client={measures.client}>
            <PlanShapesScope projectId={PROJECT} target={poste} page={number} client={forms.client}>
              <WorkspaceToolbar label="Outils du plan"><HandMeasuresToolbarTools /><PlanShapesToolButton /></WorkspaceToolbar>
              <PlanShapesCard />
              <HandMeasuresStrokeCard />
              <HandMeasuresLayer frame={shown} />
              <PlanShapesLayer frame={shown} />
            </PlanShapesScope>
          </HandMeasuresScope>
        </div>
      );
    };
    const screen = render(scene(1));
    return { line, surface, measures, forms, show: (number: number) => screen.rerender(scene(number)) };
  }

  it("previews a trace by its label and requires the same confirmation, cancellation and undo as the panel", async () => {
    const { line, measures, forms } = mountMeasures();
    fireEvent.click(await eraser());
    const label = screen.getByTestId("mesures-main-etiquette");
    fireEvent.pointerOver(label);
    const area = screen.getByRole("button", { name: "Retirer le tracé 2" });
    expect(area).toHaveAttribute("stroke", "var(--color-danger)");
    fireEvent.click(label);
    const prompt = await screen.findByRole("dialog", { name: "Retirer le tracé 2" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(measures.state.commands).toHaveLength(0);
    const edge = screen.getByRole("button", { name: "Retirer le tracé 1" });
    fireEvent.keyDown(edge, { key: "Enter" });
    const dialog = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
    expect(dialog).toHaveTextContent("le total du poste sur ce plan change");
    expect(measures.state.commands).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Retirer le tracé" }));
    const restore = await screen.findByRole("button", { name: "Rétablir" });
    expect(measures.state.commands[0].gestures).toEqual([{ type: "remove", id: line.id }]);
    fireEvent.click(restore);
    await waitFor(() => expect(measures.state.commands).toHaveLength(2));
    expect(measures.state.commands[1].gestures).toMatchObject([{ type: "add", kind: "length", points: line.points }]);
    expect(forms.state.commands).toHaveLength(0);
  });

  it("guards against a pinch and never keeps the eraser armed on another page or on returning", async () => {
    const { measures, show } = mountMeasures({ pinched: true });
    fireEvent.click(await eraser());
    const edge = screen.getByRole("button", { name: "Retirer le tracé 1" });
    pointerEvent(edge, "pointerdown", { ...point, pointerType: "touch" });
    fireEvent.click(edge, { ...point, detail: 1 });
    expect(screen.queryByRole("dialog")).toBeNull();
    show(2);
    expect(screen.queryByTestId("gomme-consigne")).toBeNull();
    show(1);
    expect(await eraser()).toHaveAttribute("aria-pressed", "false");
    expect(measures.state.commands).toHaveLength(0);
  });

  it("lets a finger operate the eraser until a pen is seen, then reserves touches for navigation on both layers", async () => {
    const { forms, measures } = mountMeasures({ shapes: [shape(1)] });
    fireEvent.click(await eraser());
    const edge = await screen.findByRole("button", { name: "Retirer le tracé 1" });
    const touch = (element: Element) => {
      pointerEvent(element, "pointerdown", { ...point, pointerType: "touch" });
      pointerEvent(element, "pointerup", { ...point, pointerType: "touch" });
      fireEvent.click(element, { ...point, detail: 1 });
    };
    touch(edge);
    const prompt = await screen.findByRole("dialog", { name: "Retirer le tracé 1" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Annuler" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const outline = await screen.findByTestId("formes-cible");
    pointerEvent(outline, "pointerover", { ...point, pointerType: "pen", buttons: 0 });
    touch(edge);
    touch(outline);
    await act(async () => {});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(measures.state.commands).toHaveLength(0);
    expect(forms.state.commands).toHaveLength(0);
  });

  it("cannot remove a sent trace when an unlinked shape remains editable", async () => {
    const { measures } = mountMeasures({ sent: [ITEM], shapes: [shape(1)] });
    fireEvent.click(await eraser());
    const edges = await screen.findAllByTestId("mesures-main-cible");
    fireEvent.click(edges[0]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(measures.state.commands).toHaveLength(0);
  });

  it("does not discard unfinished points when G is pressed", async () => {
    const { measures } = mountMeasures();
    await eraser();
    fireEvent.click(await screen.findByRole("button", { name: "Tracer une longueur" }));
    tap(100, 100);
    tap(300, 100);
    fireEvent.keyDown(document.body, { key: "g" });
    expect(screen.queryByTestId("gomme-consigne")).toBeNull();
    expect(screen.getByTestId("mesures-main-trait")).toHaveTextContent("2 points");
    expect(measures.state.commands).toHaveLength(0);
  });
});
