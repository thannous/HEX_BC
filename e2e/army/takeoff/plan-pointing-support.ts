import type { Browser } from "@e2e-dev/web";

/**
 * Presses a point of the sheet while a dimension is being pointed. `x` and `y` count from the sheet's top left corner,
 * in the unit of `pageWidth`: exact positions whatever the browser's width, with the pointer events of a plan click.
 * The plan takes a point only once the sheet is painted, which its crosshair says: a saved check, a pan or a zoom paints
 * it again, and a press made meanwhile is ignored. The wait and the press are one page evaluation, with no paint between.
 */
export async function pressPlanPoint(browser: Browser, point: { x: number; y: number }, pageWidth: number) {
  await browser.evaluate(async ({ x, y, pageWidth }) => {
    const ready = () => {
      const frame = document.querySelector<HTMLElement>('[aria-label="Pointage de la cote sur le plan"]');
      const sheet = frame?.querySelector("svg");
      return frame && sheet && getComputedStyle(frame).cursor === "crosshair" ? { frame, sheet } : null;
    };
    const deadline = performance.now() + 15_000;
    let plan = ready();
    while (!plan) {
      if (performance.now() > deadline) throw new Error("The plan does not take a point: its sheet is not painted.");
      await new Promise((resolve) => setTimeout(resolve, 25));
      plan = ready();
    }
    const rect = plan.sheet.getBoundingClientRect();
    const scale = rect.width / pageWidth;
    const coord = { clientX: rect.left + x * scale, clientY: rect.top + y * scale, button: 0, bubbles: true,
      // One primary mouse: the workshop ignores a pointer that is not primary, and matches the release to its press.
      pointerId: 1, pointerType: "mouse", isPrimary: true };
    plan.frame.dispatchEvent(new PointerEvent("pointerdown", coord));
    plan.frame.dispatchEvent(new PointerEvent("pointerup", coord));
    return null;
  }, { ...point, pageWidth });
}
