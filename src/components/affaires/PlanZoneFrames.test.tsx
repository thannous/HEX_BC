import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { PlanViewport } from "@/components/plan-traces/PlanNavigation";
import { PlanZoneFrames } from "./PlanZoneFrames";

it.each(["cadre", "coin"])("conserve la cote et l’inclusion lors d’un pincement commencé sur le %s", part => {
  const update = vi.fn();
  const zone = { ratio: 50, include: true, bounds: { x0: 20, x1: 440, y0: 20, y1: 220 },
    reference: { from: { x: 25, y: 120 }, to: { x: 205, y: 120 }, metres: 3.175 } };
  const { container } = render(<PlanViewport label="Feuille">
    <PlanZoneFrames zones={[zone]} width={900} height={500} active={0} editable select={vi.fn()}
      update={update} pointing={null} onPoint={vi.fn()} />
  </PlanViewport>);
  const layer = container.querySelector(".plan-zone-layer")!;
  vi.spyOn(layer, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 900, 500));
  const box = container.querySelector<HTMLElement>(".plan-zone-box")!;
  const handle = part === "cadre" ? screen.getByRole("button", { name: /Zone 1/ }) : container.querySelector('[data-corner="nw"]')!;
  Object.defineProperty(handle, "setPointerCapture", { value: vi.fn() });
  const first = { pointerId: 1, pointerType: "touch", isPrimary: true, button: 0, clientX: 20, clientY: 20 };
  const second = { ...first, pointerId: 2, isPrimary: false, clientX: 90 };
  const initial = box.style.left;
  fireEvent.pointerDown(handle, first);
  fireEvent.pointerMove(handle, { ...first, clientX: 30 });
  expect(box.style.left).not.toBe(initial);
  fireEvent.pointerDown(layer, second);
  fireEvent.lostPointerCapture(handle, first);
  fireEvent.pointerUp(layer, second);
  fireEvent.pointerUp(layer, first);
  expect(update).not.toHaveBeenCalled();
  expect(box.style.left).toBe(initial);
  expect(box).toHaveAttribute("data-checked", "true");

  fireEvent.pointerDown(handle, first);
  fireEvent.pointerMove(handle, { ...first, clientX: 30 });
  fireEvent.pointerUp(handle, { ...first, clientX: 30 });
  expect(update).toHaveBeenCalledExactlyOnceWith(0, expect.objectContaining({ x0: 30 }));
});
