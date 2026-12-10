import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  frame, GEOMETRY, ITEM, OTHER_ITEM, PLAN, pointerEvent, PROJECT, setUpHandMeasuresTests, VIEWER,
} from "@/components/takeoff/hand-measures/HandMeasures.test-utils";
import { WorkspaceToolbar } from "@/components/workspace";
import { countPageGeometry } from "@/lib/takeoff/count-marks-view";
import type { PlanShapeCommand, PlanShapeEditResult, PlanShapesView, PlanShapeView } from "@/lib/takeoff/plan-shapes/contracts";
import type { PlanShapesClient } from "@/lib/takeoff/plan-shapes/client";
import { HAND_STROKE_COLOR_TOKENS } from "@/lib/takeoff/plan-traces/hand-stroke-style";

import { PlanShapesLayer } from "./PlanShapesLayer";
import { PlanShapesScope } from "./PlanShapesScope";
import { PlanShapesCard, PlanShapesToolButton } from "./PlanShapesTools";

// The shape tool on the plan (the owner's request, 2026-12-10: « faire des cercles ou des losanges pour mieux repérer ce
// qu'ils souhaitent créer comme poste »): a circle, a diamond or a rectangle posed « à rattacher » by a drag, a tap or the
// keyboard, seen from every poste of the plan until it is linked; a label; the member's own colour and weight.

setUpHandMeasuresTests();
afterEach(() => window.localStorage.clear());

const POSTE_LABEL = "Regards EU fictifs";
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
    postes: { [ITEM]: POSTE_LABEL, [OTHER_ITEM]: "Autre poste fictif" },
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

function mount(client: PlanShapesClient) {
  return render(
    <div data-workspace="">
      <PlanShapesScope projectId={PROJECT} target={target} page={1} client={client}>
        <WorkspaceToolbar label="Outils du plan"><PlanShapesToolButton /></WorkspaceToolbar>
        <PlanShapesCard />
        <PlanShapesLayer frame={frame()} />
      </PlanShapesScope>
    </div>,
  );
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

  it("dims the tool with its reason where the member may not pose a shape", async () => {
    mount(double({ edit: { allowed: false, reason: "forbidden" } }).client);
    const dimmed = await toolbar().findByRole("button", { name: /^Forme · Lecture seule/ });
    expect(dimmed).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(document.body, { key: "f" });
    expect(screen.queryByTestId("formes-surface")).toBeNull();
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
});
