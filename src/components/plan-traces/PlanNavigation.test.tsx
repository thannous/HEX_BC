import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PlanViewport } from "./PlanNavigation";

function viewer(dragTool = false, cancelTool = vi.fn()) {
  const plot = vi.fn();
  render(<PlanViewport label="Feuille" dragTool={dragTool} cancelTool={cancelTool}>
    <button type="button" onClick={plot}>Tracer</button>
    <button type="button" data-plan-handle="">Sommet</button>
  </PlanViewport>);
  const frame = screen.getByRole("region", { name: "Feuille" });
  const sheet = frame.firstElementChild as HTMLElement;
  const tool = screen.getByText("Tracer");
  Object.defineProperties(frame, { clientWidth: { value: 400 }, clientHeight: { value: 300 } });
  vi.spyOn(sheet, "getBoundingClientRect").mockImplementation(() => {
    const scale = Number.parseFloat(sheet.style.width) / 100;
    return new DOMRect(-frame.scrollLeft, -frame.scrollTop, 400 * scale, 300 * scale);
  });
  return { frame, sheet, tool, plot };
}

const pointer = { pointerId: 1, pointerType: "mouse", button: 0, clientX: 120, clientY: 100 };

describe("navigation des plans", () => {
  it("laisse défiler le pavé tactile et zoome sous le pointeur avec Ctrl ou Cmd", () => {
    const { frame, sheet } = viewer();
    expect(fireEvent.wheel(frame, { deltaX: 50, deltaY: 2 })).toBe(true);
    expect(sheet.style.width).toBe("100%");
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(fireEvent.wheel(frame, { ...modifier, clientX: 200, clientY: 80, deltaY: -100 })).toBe(false);
      const rect = sheet.getBoundingClientRect();
      expect(rect.width).toBeGreaterThan(400);
      expect((200 - rect.left) / rect.width).toBeCloseTo(0.5);
      expect((80 - rect.top) / rect.height).toBeCloseTo(80 / 300);
    }
    fireEvent.click(screen.getByText("Ajuster"));
    expect(frame.scrollLeft).toBe(0);
    expect(sheet.style.width).toBe("100%");
    fireEvent.keyDown(frame, { key: "+" });
    expect(sheet.style.width).toBe("125%");
    fireEvent.keyDown(frame, { key: "-" });
    expect(sheet.style.width).toBe("100%");
  });

  it.each(["glisser", "main", "milieu", "espace"])("déplace sans tracer (%s) et rend le clic au tracé", mode => {
    const { frame, tool, plot } = viewer(mode !== "glisser");
    const hand = screen.getByText("Déplacer");
    if (mode === "main") fireEvent.click(hand);
    if (mode === "espace") {
      fireEvent.pointerEnter(frame);
      fireEvent.keyDown(window, { code: "Space" });
    }
    const start = { ...pointer, button: mode === "milieu" ? 1 : 0 };
    fireEvent.pointerDown(tool, start);
    fireEvent.pointerMove(tool, { ...pointer, clientX: 60, clientY: 80 });
    fireEvent.pointerUp(tool, start);
    fireEvent.click(tool, { detail: 1 });
    expect([frame.scrollLeft, frame.scrollTop]).toEqual([60, 20]);
    expect(plot).not.toHaveBeenCalled();
    if (mode === "main") fireEvent.click(hand);
    fireEvent.keyUp(window, { code: "Space" });
    fireEvent.pointerDown(tool, pointer);
    fireEvent.pointerUp(tool, pointer);
    fireEvent.click(tool, { detail: 1 });
    expect(plot).toHaveBeenCalledTimes(1);
  });

  it.each(["premier doigt sur le sommet", "second doigt sur le sommet", "recadrage"])("annule le geste au pincement (%s)", mode => {
    const cancel = vi.fn();
    const { frame, sheet, tool, plot } = viewer(mode === "recadrage", cancel);
    const handle = screen.getByText("Sommet");
    const finger = { ...pointer, pointerType: "touch" };
    const first = mode.startsWith("premier") ? handle : tool;
    fireEvent.pointerDown(first, finger);
    fireEvent.pointerMove(first, { ...finger, clientX: 140 });
    // The span starts at 40 px from the current finger, not 60 px from its initial press.
    fireEvent.pointerDown(mode.startsWith("second") ? handle : tool, { ...finger, pointerId: 2, clientX: 180 });
    fireEvent.pointerMove(frame, { ...finger, pointerId: 2, clientX: 220 });
    expect(cancel).toHaveBeenCalledOnce();
    expect(sheet.style.width).toBe("200%");
    fireEvent.pointerUp(frame, finger);
    fireEvent.pointerUp(frame, { ...finger, pointerId: 2 });
    fireEvent.click(tool, { detail: 1 });
    expect(plot).not.toHaveBeenCalled();
  });

  it("réserve les poignées au tracé et reconnaît un pincement à deux doigts", () => {
    const { frame, sheet } = viewer();
    const handle = screen.getByText("Sommet");
    fireEvent.pointerDown(handle, pointer);
    fireEvent.pointerMove(handle, { ...pointer, clientX: 20 });
    fireEvent.pointerUp(handle, pointer);
    expect(frame.scrollLeft).toBe(0);
    const finger = { ...pointer, pointerType: "touch" };
    fireEvent.pointerDown(frame, finger);
    fireEvent.pointerDown(frame, { ...finger, pointerId: 2, clientX: 160 });
    fireEvent.pointerMove(frame, { ...finger, pointerId: 2, clientX: 200 });
    expect(sheet.style.width).toBe("200%");
    fireEvent.pointerCancel(frame, finger);
    fireEvent.pointerCancel(frame, { ...finger, pointerId: 2 });
    expect(frame.dataset.panning).toBeUndefined();
  });
});
