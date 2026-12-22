import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceToolbar } from "@/components/workspace";
import type { PlanShapeEditResult, PlanShapesView } from "@/lib/takeoff/plan-shapes/contracts";

import { frame, ITEM, PLAN, PROJECT, setUpHandMeasuresTests, VIEWER } from "./hand-measures/HandMeasures.test-utils";
import { usePlanMarkView, type PlanMark } from "./plan-mark-view";
import { PlanShapesToolButton } from "./plan-shapes/PlanShapesTools";
import { PlanShapesLayer } from "./plan-shapes/PlanShapesLayer";
import { PLAN_SHAPE_SENTENCES, PlanShapesScope } from "./plan-shapes/PlanShapesScope";
import { usePlanShapes } from "./plan-shapes/planShapesContext";
import { createTakeoffToolViewStore, TakeoffToolViewContext, type TakeoffToolViews } from "./takeoff-tool-view";

setUpHandMeasuresTests();
afterEach(() => { window.localStorage.clear(); });

const atelier = { query: "page=1", name: "RDC.pdf", visitId: 1, answerRevision: "a", painted: true, unavailable: null };
const detail = {
  query: "page=1", name: "RDC.pdf", painted: true, unavailable: null,
  identity: { itemId: ITEM, planRequest: "req", documentKey: "copy", page: 1, answerId: "a", answerRevision: "1" },
};
const mark: PlanMark = { kind: "diamond", label: "Sanitaires", box: { x0: 0.1, y0: 0.2, x1: 0.2, y1: 0.4 } };
const save = "Enregistrer la forme";
type Placement = Partial<Pick<ReturnType<typeof frame>, "offset" | "free" | "scale">>;
type SurfaceProps = Placement & { owner: TakeoffToolViews["plan"] | TakeoffToolViews["atelierPlan"]; blocked?: boolean; moving?: boolean };

function Surface({ owner, blocked = false, moving = false, ...placement }: SurfaceProps) {
  const preview = usePlanMarkView(owner, {}, frame(placement), blocked, () => moving);
  return <>{preview.drawing}{preview.controls}</>;
}

function mount(props: SurfaceProps = { owner: atelier }) {
  const store = createTakeoffToolViewStore();
  const tree = (next: SurfaceProps) =>
    <TakeoffToolViewContext.Provider value={store}><Surface {...next} /></TakeoffToolViewContext.Provider>;
  const { rerender } = render(tree(props));
  return { store, show: (next: SurfaceProps) => rerender(tree(next)) };
}

describe("Repère temporaire sur la feuille", () => {
  it.each([["circle", "ellipse"], ["rectangle", "rect"], ["diamond", "polygon"]] as const)(
    "dessine %s sans enregistrer et laisse Échap l’effacer", (kind, tag) => {
      const { store } = mount();
      const offered = store.read().planMark!;
      expect(offered.size).toEqual({ width: 1000, height: 500 });
      act(() => {
        expect(offered.preview({ ...mark, kind })).toBe(true);
        expect(offered.current()?.kind).toBe(kind);
      });
      const svg = screen.getByRole("img", { name: "Repère temporaire · Sanitaires" });
      expect(svg.querySelector(tag)).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: save })).toBeNull();
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("img")).toBeNull();
      expect(store.read().planMark!.current()).toBeNull();
    });

  it("retrouve le brouillon après un zoom, l’oublie en changeant de visite et refuse l’ancienne feuille", () => {
    const { store, show } = mount();
    const before = store.read().planMark!;
    act(() => { before.preview(mark); });
    show({ owner: { ...atelier, painted: false } });
    expect(store.read().planMark).toBeUndefined();
    expect(screen.queryByRole("img")).toBeNull();
    show({ owner: { ...atelier }, scale: 2 });
    expect(screen.getByRole("img")).toHaveAttribute("width", "2000");
    show({ owner: { ...atelier, visitId: 2 } });
    expect(before.preview(mark)).toBe(false);
    expect(store.read().planMark!.current()).toBeNull();
    show({ owner: atelier });
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("ne dessine pas pendant un geste, sur une boîte vide ou quand un autre outil prend le plan", () => {
    const { store, show } = mount({ owner: detail, moving: true });
    expect(store.read().planMark!.preview(mark)).toBe(false);
    show({ owner: detail });
    expect(store.read().planMark!.preview({ ...mark, box: { ...mark.box, x1: 0.1 } })).toBe(false);
    act(() => { store.read().planMark!.preview(mark); });
    show({ owner: detail, blocked: true });
    expect(store.read().planMark).toBeUndefined();
    show({ owner: detail });
    expect(store.read().planMark!.current()).toBeNull();
  });

  it("efface à la demande puis abandonne un nouveau brouillon quand la réponse change", () => {
    const { store, show } = mount({ owner: detail });
    act(() => { store.read().planMark!.preview(mark); });
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(store.read().planMark!.current()).toBeNull();
    act(() => { store.read().planMark!.preview(mark); });
    show({ owner: { ...detail, identity: { ...detail.identity, answerRevision: "2" } } });
    expect(screen.queryByRole("img")).toBeNull();
  });
});

function ShapesState() {
  const shapes = usePlanShapes()!;
  return <>
    <output data-testid="tool">{shapes.canEdit ? shapes.kind : shapes.status}</output>{shapes.notice?.text}
    <button type="button" onClick={shapes.retry}>Relire les formes</button>
  </>;
}

async function mountDetail(allowed = true, outcome: "applied" | "stale" = "applied", toolbar = false) {
  const store = createTakeoffToolViewStore();
  const view: PlanShapesView = {
    planLogicalId: PLAN.logicalId, planContentSha256: PLAN.contentSha256, itemId: ITEM,
    pages: [], sentItemIds: [], removedItemIds: [], edit: { allowed, reason: null },
    viewerId: VIEWER, names: {}, postes: { [ITEM]: "Sanitaires" },
  };
  const client = {
    read: vi.fn(async () => view),
    edit: vi.fn(async (): Promise<PlanShapeEditResult> => ({ outcome, revision: 1 })),
  };
  const sheet = frame();
  const tree = (placement: Placement = {}) => (
    <TakeoffToolViewContext.Provider value={store}>
      <PlanShapesScope projectId={PROJECT} target={{ itemId: ITEM, unit: "u", plan: PLAN }} page={1} client={client}>
        <PlanShapesLayer frame={sheet} />
        <Surface owner={detail} {...placement} />
        <ShapesState />
        {toolbar && <WorkspaceToolbar label="Outils du plan"><PlanShapesToolButton /></WorkspaceToolbar>}
      </PlanShapesScope>
    </TakeoffToolViewContext.Provider>
  );
  const { rerender } = render(tree());
  await waitFor(() => expect(screen.getByTestId("tool")).toHaveTextContent(allowed ? "circle" : "ready"));
  // The view that knows the shapes' revision is published by an effect, after the screen it was drawn with (#1592).
  await act(async () => {});
  act(() => { expect(store.read().planMark!.preview(mark)).toBe(true); });
  expect(client.edit).not.toHaveBeenCalled();
  return { client, store, view, place: (placement: Placement) => rerender(tree(placement)) };
}

describe("Confirmation d’une forme dans le détail", () => {
  it("refuse la gomme tant que l’aperçu attend une décision, même au clavier", async () => {
    const { client, store } = await mountDetail(true, "applied", true);
    const button = screen.getByRole("button", { name: /Gomme du métré.*repère temporaire/ });
    fireEvent.click(button);
    fireEvent.keyDown(document, { key: "g" });
    expect(store.read().planMark?.current()).toBe(mark);
    expect(client.edit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(screen.queryByRole("button", { name: /Gomme du métré.*repère temporaire/ })).toBeNull();
  });

  it("pose une seule forme à rattacher après le clic, sans changer l’outil courant", async () => {
    const { client, store } = await mountDetail();
    fireEvent.click(screen.getByRole("button", { name: save }));
    expect(await screen.findByText(PLAN_SHAPE_SENTENCES.posed)).toBeInTheDocument();
    expect(client.edit).toHaveBeenCalledTimes(1);
    expect(client.edit).toHaveBeenCalledWith(expect.objectContaining({
      seen_revision: 0,
      gestures: [expect.objectContaining({ type: "add", kind: "diamond", label: "Sanitaires", box: [0.1, 0.2, 0.2, 0.4], item_id: null })],
    }));
    expect(screen.getByTestId("tool")).toHaveTextContent("circle");
    // While it is written, the sheet takes no mark: its view comes back once the write has ended.
    await waitFor(() => expect(store.read().planMark?.current()).toBeNull());
  });

  it("attend le rendu du repère hors champ avant de proposer de l’enregistrer", async () => {
    const { client, store, place } = await mountDetail();
    const move = vi.fn(() => true);
    store.publish("atelierFrame", { owner: detail, lecture: "pdf", position: { x: 90, y: 80, zoom: 4 }, move });
    place({ scale: 4, offset: { x: -3100, y: -1350 } });
    expect(screen.queryByRole("button", { name: save })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Afficher le repère" }));
    expect(move).toHaveBeenCalledWith({ x: expect.closeTo(15), y: expect.closeTo(30), zoom: expect.closeTo(1.75) });
    expect(screen.queryByRole("button", { name: save })).toBeNull();
    place({ scale: 1.75, offset: { x: 237.5, y: -12.5 } });
    expect(screen.queryByRole("button", { name: "Afficher le repère" })).toBeNull();
    expect(screen.getByRole("button", { name: save })).toBeVisible();
    expect(client.edit).not.toHaveBeenCalled();
  });

  it("refuse la pose si le centre est visible mais le contour passe sous un panneau, sans déplacer une autre feuille", async () => {
    const { client, store, place } = await mountDetail();
    const move = vi.fn(() => true);
    store.publish("atelierFrame", { owner: atelier, lecture: "vectorielle", position: { x: 50, y: 50, zoom: 1 }, move });
    place({ free: { x: 140, y: 40, width: 800, height: 420 } });
    expect(screen.queryByRole("button", { name: save })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Afficher le repère" }));
    expect(move).not.toHaveBeenCalled();
    expect(client.edit).not.toHaveBeenCalled();
  });

  it("réserve la place des boutons quand le zoom fait occuper toute la hauteur au contour", async () => {
    const { place } = await mountDetail();
    place({ scale: 5, offset: { x: -250, y: -500 } });
    expect(screen.queryByRole("button", { name: save })).toBeNull();
    expect(screen.getByRole("button", { name: "Afficher le repère" })).toBeVisible();
  });

  it("ne rejoue jamais la confirmation sur une révision plus récente", async () => {
    const { client } = await mountDetail(true, "stale");
    fireEvent.click(screen.getByRole("button", { name: save }));
    expect(await screen.findByText(PLAN_SHAPE_SENTENCES.stale)).toBeInTheDocument();
    expect(client.edit).toHaveBeenCalledTimes(1);
    expect(client.read).toHaveBeenCalledTimes(2);
  });

  it("oublie le brouillon lors d’une nouvelle lecture pour un autre membre", async () => {
    const { client, store, view } = await mountDetail();
    const before = store.read().planMark!;
    client.read.mockResolvedValueOnce({ ...view, viewerId: "e0000000-0000-4000-8000-000000000001" });
    fireEvent.click(screen.getByRole("button", { name: "Relire les formes" }));
    await waitFor(() => expect(screen.getByTestId("tool")).toHaveTextContent("circle"));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: save })).toBeNull();
    expect(store.read().planMark!.current()).toBeNull();
    expect(before.preview(mark)).toBe(false);
    expect(client.edit).not.toHaveBeenCalled();
  });

  it("laisse seulement l’aperçu en lecture seule", async () => {
    const { client } = await mountDetail(false);
    expect(screen.getByRole("img", { name: "Repère temporaire · Sanitaires" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: save })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Effacer" }));
    expect(client.edit).not.toHaveBeenCalled();
  });
});
