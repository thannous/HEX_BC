import { expect, it } from "vitest";
import { installRecorder } from "../../e2e/army/takeoff/metre-gestes/recorder";

it("ne relève que les gestes achevés dans les deux couches, à la position du lever", () => {
  document.body.innerHTML =
    '<div data-testid="annotations-feuille"></div><div data-tool="trace"><div data-testid="mesures-main-surface"></div></div><input>';
  const layer = document.querySelector<HTMLElement>('[data-testid="annotations-feuille"]')!;
  const surface = document.querySelector<HTMLElement>('[data-testid="mesures-main-surface"]')!;
  layer.getBoundingClientRect = () => new DOMRect(80, 100, 1000, 700);
  installRecorder(true);
  const output = document.getElementById("army-plan-gestures")!;
  const send = (el: HTMLElement, type: string, x: number, pointerId = 7) =>
    el.dispatchEvent(
      new PointerEvent(type, {
        isPrimary: true,
        pointerType: "pen",
        bubbles: true,
        button: 0,
        pointerId,
        clientX: x,
        clientY: 450,
      }),
    );
  send(surface, "pointerdown", 90);
  send(surface, "pointerup", 100, 2);
  send(surface, "pointercancel", 140);
  send(surface, "pointerup", 240);
  expect(output.dataset.points).toBe("[]");
  send(surface, "pointerdown", 240);
  send(surface, "pointermove", 330);
  expect(output.dataset.points).toBe("[]");
  send(surface, "pointerup", 580);
  expect(JSON.parse(output.dataset.points!)).toEqual([{ x: 0.5, y: 0.5, by: "pen" }]);
  layer.dataset.tool = "text";
  send(layer, "pointerdown", 280);
  send(layer, "pointerup", 280);
  const input = document.querySelector("input")!;
  input.value = "non enregistrée";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  send(input, "pointerdown", 300);
  send(input, "pointerup", 300);
  expect(JSON.parse(output.dataset.label!)).toEqual([{ x: 0.2, y: 0.5, by: "pen" }]);
  expect(output.outerHTML).not.toContain(input.value);
  document.body.replaceChildren();
});
