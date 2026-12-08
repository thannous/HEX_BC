import { PLAN_BRING } from "@/lib/takeoff/plan-bring";

/** Where a plan's page lies on screen: its corner's offset in the frame and its scale (pixels per sheet point). */
export type PlanPlacement = { x: number; y: number; scale: number };

export function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * A programmatic move of the plan, shown as one short motion so the eye follows it: the page is already laid out where
 * it goes (`element`'s transform is the new offset, its content drawn at the new scale), and is animated from where it
 * was (a scale about its corner, then the offsets). Nothing for who asked the system for less motion, or a move too small
 * to see. The caller cancels it when the member takes the plan (a drag, a pinch, a wheel): the plan is then where it goes.
 */
export function animatePlanMove(element: HTMLElement | null, from: PlanPlacement, to: PlanPlacement): Animation | null {
  if (!element || typeof element.animate !== "function" || prefersReducedMotion() || !(to.scale > 0)) return null;
  const ratio = from.scale / to.scale;
  if (Math.abs(ratio - 1) < 0.001 && Math.hypot(from.x - to.x, from.y - to.y) < 1) return null;
  return element.animate([
    { transformOrigin: "0 0", transform: `translate(${from.x}px, ${from.y}px) scale(${ratio})` },
    { transformOrigin: "0 0", transform: `translate(${to.x}px, ${to.y}px) scale(1)` },
  ], { duration: PLAN_BRING.motionMs, easing: "cubic-bezier(0.2, 0, 0, 1)" });
}

/**
 * Where a page is seen now while a move runs: its corner and scale as the animation has them (`layout`: the scale the
 * page is laid out at), so a new move starts from there. Null without an element or a transform to read.
 */
export function currentPlacement(element: HTMLElement | null, layout: number): PlanPlacement | null {
  if (!element || typeof getComputedStyle !== "function" || typeof DOMMatrixReadOnly !== "function") return null;
  const transform = getComputedStyle(element).transform;
  if (!transform || transform === "none") return null;
  const matrix = new DOMMatrixReadOnly(transform);
  return { x: matrix.e, y: matrix.f, scale: layout * matrix.a };
}
