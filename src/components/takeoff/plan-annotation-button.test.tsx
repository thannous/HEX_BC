import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceRail, WorkspaceToolbar, WorkspaceToolButton } from "@/components/workspace";

import { PlanAnnotationButton } from "./plan-annotation-button";
import { AtelierPlanToolbar } from "./review/AtelierVectorParts";
import { createTakeoffToolViewStore, TakeoffToolViewContext } from "./takeoff-tool-view";

const enter = "Pointer dans ChatGPT";
const leave = "Quitter le pointage";

function install(annotation: unknown) {
  Object.defineProperty(document, "oai", { configurable: true, value: { annotation } });
}

function modeChanged() {
  act(() => { document.dispatchEvent(new Event("oaiannotationmodechange")); });
}

function host(initial = false) {
  const store = createTakeoffToolViewStore();
  const owner = {};
  const toggle = vi.fn(() => ({ accepted: true }));
  const isActive = vi.fn(() => initial);
  install({ toggle, isActive });
  return { store, owner, toggle, isActive };
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "oai");
  vi.unstubAllGlobals();
});

describe("PlanAnnotationButton", () => {
  it("only follows its own registered surface and never changes the mode on mount or disposal", () => {
    const { store, owner, toggle } = host();
    render(<TakeoffToolViewContext.Provider value={store}>
      <PlanAnnotationButton owner={owner} />
    </TakeoffToolViewContext.Provider>);
    expect(screen.queryByRole("button")).toBeNull();
    act(() => { store.publish("planAnnotation", { owner: {} }); });
    expect(screen.queryByRole("button")).toBeNull();
    let remove: () => void;
    act(() => { remove = store.publish("planAnnotation", { owner }); });
    expect(screen.getByRole("button", { name: enter }).title).toBe(enter);
    act(() => { remove(); });
    expect(screen.queryByRole("button")).toBeNull();
    expect(toggle).not.toHaveBeenCalled();
  });

  it("reserves the inline toolbar slot during a refit without accepting a point on an unpainted PDF", () => {
    const { store, owner, toggle, isActive } = host();
    install({ toggle, isActive, registerSurface: vi.fn() });
    const view = (current: object) => <TakeoffToolViewContext.Provider value={store}>
      <PlanAnnotationButton owner={current} />
    </TakeoffToolViewContext.Provider>;
    const { rerender } = render(view(owner));
    const slot = screen.getByRole("button", { hidden: true });
    expect(slot.style.visibility).toBe("hidden");
    expect(screen.queryByRole("button")).toBeNull();
    act(() => { store.publish("planAnnotation", { owner }); });
    expect(screen.getByRole("button", { name: enter })).toBe(slot);
    expect(slot.style.visibility).toBe("");
    const next = {};
    rerender(view(next));
    expect(screen.getByRole("button", { hidden: true })).toBe(slot);
    expect(slot.style.visibility).toBe("hidden");
    fireEvent.click(slot);
    expect(toggle).not.toHaveBeenCalled();
    act(() => { store.publish("planAnnotation", { owner: next }); });
    expect(screen.getByRole("button", { name: enter })).toBe(slot);
  });

  it("keeps the same tool in the wrapping toolbar while the sheet refits", () => {
    const { store, owner, toggle, isActive } = host();
    install({ toggle, isActive, registerSurface: vi.fn() });
    render(<TakeoffToolViewContext.Provider value={store}>
      <WorkspaceToolbar label="Outils du plan">
        <PlanAnnotationButton owner={owner} tool={WorkspaceToolButton} />
      </WorkspaceToolbar>
    </TakeoffToolViewContext.Provider>);
    const tool = screen.getByRole("button", { name: enter });
    fireEvent.click(tool);
    expect(toggle).not.toHaveBeenCalled();
    let remove: () => void;
    act(() => { remove = store.publish("planAnnotation", { owner }); });
    expect(screen.getByRole("button", { name: enter })).toBe(tool);
    fireEvent.click(tool);
    expect(toggle).toHaveBeenCalledTimes(1);
    act(() => { remove(); });
    expect(screen.getByRole("button", { name: enter })).toBe(tool);
    fireEvent.click(tool);
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("stays hidden without the API, either method or a readable mode", () => {
    const store = createTakeoffToolViewStore();
    store.publish("planAnnotation", { owner: {} });
    render(<TakeoffToolViewContext.Provider value={store}><PlanAnnotationButton /></TakeoffToolViewContext.Provider>);
    expect(screen.queryByRole("button")).toBeNull();
    for (const api of [{ toggle: vi.fn() }, { isActive: () => false },
      { toggle: vi.fn(), isActive: () => { throw new Error("Revoked"); } }]) {
      install(api);
      modeChanged();
      expect(screen.queryByRole("button")).toBeNull();
    }
  });

  it("requests a change on click and waits for the host to confirm the new mode", () => {
    const { store, owner, toggle, isActive } = host();
    store.publish("planAnnotation", { owner });
    const view = render(<TakeoffToolViewContext.Provider value={store}><PlanAnnotationButton /></TakeoffToolViewContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: enter }));
    expect(toggle.mock.calls).toEqual([[true]]);
    modeChanged();
    expect(screen.queryByRole("button", { name: leave })).toBeNull();
    isActive.mockReturnValue(true);
    modeChanged();
    const exit = screen.getByRole("button", { name: leave });
    expect(exit.title).toContain("Espace");
    fireEvent.click(exit);
    expect(toggle.mock.calls).toEqual([[true], [false]]);
    view.unmount();
    isActive.mockClear();
    modeChanged();
    expect(isActive).not.toHaveBeenCalled();
    expect(toggle).toHaveBeenCalledTimes(2);
  });

  it("ignores an inactive gesture or stale mode, and tolerates revocation", () => {
    const { store, owner, toggle, isActive } = host(true);
    store.publish("planAnnotation", { owner });
    render(<TakeoffToolViewContext.Provider value={store}><PlanAnnotationButton /></TakeoffToolViewContext.Provider>);
    const button = screen.getByRole("button", { name: leave });
    vi.stubGlobal("navigator", { userActivation: { isActive: false } });
    fireEvent.click(button);
    vi.unstubAllGlobals();
    isActive.mockReturnValue(false);
    fireEvent.click(button);
    expect(toggle).not.toHaveBeenCalled();
    isActive.mockReturnValue(true);
    toggle.mockImplementation(() => { throw new Error("Revoked"); });
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledTimes(1);
    install(undefined);
    modeChanged();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("fits the workshop toolbar and the icon-only rail without switching plan tools", () => {
    const { store, owner, toggle } = host();
    const planAction = vi.fn();
    store.publish("planAnnotation", { owner });
    const view = render(<TakeoffToolViewContext.Provider value={store}>
      <AtelierPlanToolbar panMode={false} toolsDisabled={false} setPanMode={planAction} trace={null}
        zoom="100 %" zoomBy={planAction} resetZoom={planAction} fit={planAction} rendering={false} />
    </TakeoffToolViewContext.Provider>);
    const toolbarButton = screen.getByRole("button", { name: enter });
    expect(toolbarButton.textContent).toContain(enter);
    fireEvent.click(toolbarButton);
    view.rerender(<TakeoffToolViewContext.Provider value={store}>
      <WorkspaceRail label="Outils du plan"><PlanAnnotationButton tool={WorkspaceToolButton} rail /></WorkspaceRail>
    </TakeoffToolViewContext.Provider>);
    const railButton = screen.getByRole("button", { name: enter });
    expect(railButton.querySelector("[data-tool-text]")).toBeNull();
    fireEvent.click(railButton);
    expect(toggle.mock.calls).toEqual([[true], [true]]);
    expect(planAction).not.toHaveBeenCalled();
  });
});
