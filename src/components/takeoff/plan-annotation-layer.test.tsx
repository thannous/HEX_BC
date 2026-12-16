// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { fixtureItemTable, fixturePoste } from "@/lib/takeoff/item-table.test-fixtures";
import { frame, setUpHandMeasuresTests } from "./hand-measures/HandMeasures.test-utils";
import { usePlanMarkView } from "./plan-mark-view";
import { currentPlanRef } from "./takeoff-plan-command";
import { createTakeoffToolViewStore, TakeoffBrowserToolsEnabledContext, TakeoffToolViewContext, type TakeoffToolViews } from "./takeoff-tool-view";

type Surface = {
  element: HTMLElement;
  hitTest(point: { clientX: number; clientY: number }): { id: string; metadata: Record<string, unknown> } | null;
  renderSelection(selection: { selectedId: string; hoveredId: null }): void;
};

setUpHandMeasuresTests();
afterEach(() => {
  Reflect.deleteProperty(document, "oai");
  window.history.replaceState(null, "", "/");
});

function Viewer({ sheet }: { sheet: TakeoffToolViews["plan"] }) {
  const view = usePlanMarkView(sheet, {}, sheet.painted ? frame() : null, false, () => false);
  return <div data-testid="page"><canvas />{view.drawing}{view.controls}</div>;
}

function mount({ earlier = false, enabled = true, native = true } = {}) {
  const store = createTakeoffToolViewStore();
  const line = fixtureItemTable({ items: [fixturePoste(1, "Sanitaires")], readings: [] }).page.lines[0];
  const query = "poste=" + line.itemId;
  window.history.replaceState(null, "", "/takeoff?" + query);
  const identity = { itemId: line.itemId, planRequest: "a", documentKey: "a", page: 2 };
  const owner = { query, identity, painted: true, unavailable: null, name: "RDC" };
  store.publish("detail", { line, query, planName: owner.name, planIdentity: identity, decision: { shown: true },
    queue: null, canDecide: false, confirming: false, offered: [], actions: { move: vi.fn(), prepare: vi.fn(), evidence: vi.fn() } });
  const api = { invalidate: vi.fn(), dispose: vi.fn() };
  const disposeControls = vi.fn();
  const isActive = vi.fn(() => true);
  const registerSurface = vi.fn<(options: Surface) => typeof api>(() => api);
  if (native) Object.defineProperty(document, "oai", { configurable: true, value: { annotation: {
    registerSurface, isActive, toggle: vi.fn(), registerControls: () => ({ dispose: disposeControls }),
  } } });
  if (earlier) window.history.replaceState(null, "", "/takeoff?" + query + "&anterieure=1");
  function tree(sheet: typeof owner) {
    store.publish("plan", sheet);
    return <TakeoffBrowserToolsEnabledContext.Provider value={enabled}>
      <TakeoffToolViewContext.Provider value={store}><Viewer sheet={sheet} /></TakeoffToolViewContext.Provider>
    </TakeoffBrowserToolsEnabledContext.Provider>;
  }
  const { rerender, unmount } = render(tree(owner));
  const redraw = (sheet: typeof owner) => rerender(tree(sheet));
  const surface = async () => {
    await waitFor(() => expect(store.read().planAnnotation?.owner).toBe(owner));
    return registerSurface.mock.calls[0][0];
  };
  return { surface, owner, store, redraw, registerSurface, unmount, api, isActive, disposeControls };
}

const point = { clientX: 250, clientY: 375 };
const selection = (selectedId: string) => ({ selectedId, hoveredId: null });
const preview = () => document.querySelector("[data-chatgpt-preview]");
const dot = () => document.querySelector("[data-chatgpt-point]");

it("conserve le point lors du zoom et de la pose d’un repère, sans transmettre un geste ni effacer le repère à la sortie", async () => {
  const { surface, store, registerSurface, owner, redraw, isActive } = mount();
  const sheet = await surface();
  expect(sheet.element).toBe(screen.getByTestId("page"));
  const repere = currentPlanRef(store);
  const target = sheet.hitTest(point)!;
  expect(target.metadata).toEqual({ x: 25, y: 75, page: 2, repere });
  act(() => sheet.renderSelection(selection(target.id)));
  expect(dot()).toHaveAttribute("data-chatgpt-point", "selection");
  const detail = { action: "preview", callback: "planForme", value: "entourer", virtualTarget: { surfaceId: 1, targetId: target.id } };
  fireEvent(sheet.element, new CustomEvent("oaiannotationcontrolchange", { detail }));
  expect(preview()).toHaveAttribute("data-chatgpt-preview", "entourer");
  expect(store.read().planMark?.current()).toBeNull();

  redraw({ ...owner, painted: false });
  expect(sheet.hitTest(point)).toBeNull();
  expect(store.read().planAnnotation).toBeUndefined();
  expect(preview()).toBeNull();
  redraw({ ...owner });
  expect(currentPlanRef(store)).toBe(repere);
  expect(sheet.hitTest(point)?.id).toBe(target.id);
  const mark = { label: "WC", kind: "diamond" as const, box: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.3 } };
  act(() => { store.read().planMark!.preview(mark); });
  expect(registerSurface).toHaveBeenCalledTimes(1);
  expect(preview()).toBeInTheDocument();
  fireEvent.keyDown(document, { key: "Escape" });
  isActive.mockReturnValue(false);
  fireEvent(document, new CustomEvent("oaiannotationmodechange", { detail: { active: false } }));
  expect(preview()).toBeNull();
  expect(dot()).toBeNull();
  expect(store.read().planMark?.current()).toBe(mark);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(store.read().planMark?.current()).toBeNull();
  act(() => sheet.renderSelection(selection(target.id)));
  expect(dot()).toBeInTheDocument();
  redraw({ ...owner, identity: { ...owner.identity, page: 3 } });
  expect(dot()).toBeNull();
  expect(sheet.hitTest(point)).toBeNull();
  expect(currentPlanRef(store)).not.toBe(repere);
});

it("retire les commandes si le navigateur révoque la surface", async () => {
  const { surface, api, store, disposeControls, unmount } = mount();
  const sheet = await surface();
  act(() => sheet.renderSelection(selection(sheet.hitTest(point)!.id)));
  api.invalidate.mockImplementation(() => { throw new Error("Accès révoqué"); });
  fireEvent.resize(window);
  await waitFor(() => expect(store.read().planAnnotation).toBeUndefined());
  expect(dot()).toBeNull();
  expect(sheet.hitTest(point)).toBeNull();
  unmount();
  expect(api.dispose).toHaveBeenCalledTimes(1);
  expect(disposeControls).toHaveBeenCalledTimes(1);
});

it.each([{ earlier: true }, { enabled: false }, { native: false }])("garde la lecture seule et les navigateurs ordinaires intacts %o", options => {
  const { registerSurface, store } = mount(options);
  expect(registerSurface).not.toHaveBeenCalled();
  expect(store.read().planAnnotation).toBeUndefined();
});
