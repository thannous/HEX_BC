import type { NativeUi } from "./native-ui";

type Size = { width: number; height: number };

/** Coordinates in PDF points from the lower left, independent of the current CSS zoom. */
export async function tapPdf(ui: NativeUi, sheet: Size, x: number, y: number) {
  const box = await ui.getByTestId("mesures-main-calque").boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  await ui.mouse.move(box.x + x / sheet.width * box.width, box.y + (1 - y / sheet.height) * box.height);
  await ui.mouse.down();
  await ui.mouse.up();
}

export type SheetPointer = { type: "pointerdown" | "pointermove" | "pointerup"; x: number; y: number; pointerType: "pen" | "touch";
  pointerId: number; buttons: number; width?: number };

/**
 * Pointer events of a pen or a finger on the sheet (points in PDF points, y up), dispatched in the page as a tablet sends
 * them: the runner's own input is a mouse, so a pen's and a finger's pointer events are made in the page, where the
 * plan's listeners and the frame's receive them; only their trust differs from an iPad's.
 */
export async function sheetPointers(ui: NativeUi, sheet: Size, events: SheetPointer[], captured = false) {
  const box = await ui.locator('[data-testid="mesures-main-calque"]').boundingBox();
  if (!box) throw new Error("Le plan n’est pas affiché.");
  const sent = events.map((event) => ({ ...event, x: box.x + (event.x / sheet.width) * box.width,
    y: box.y + (1 - event.y / sheet.height) * box.height }));
  await ui.browser.evaluate(({ list, captured }) => {
    // A captured pointer (a finger panning the plan) keeps sending to where it was pressed, wherever it goes.
    const first = captured && list[0] ? document.elementFromPoint(list[0].x, list[0].y) : null;
    for (const event of list) {
      const target = first ?? document.elementFromPoint(event.x, event.y);
      if (!target) throw new Error("Rien sous ce point.");
      target.dispatchEvent(new PointerEvent(event.type, { bubbles: true, cancelable: true, composed: true, pointerId: event.pointerId,
        pointerType: event.pointerType, isPrimary: true, button: 0, buttons: event.buttons, clientX: event.x, clientY: event.y,
        pressure: event.buttons ? 0.5 : 0, width: event.width ?? 1, height: event.width ?? 1 }));
    }
    return true;
  }, { list: sent, captured });
}
