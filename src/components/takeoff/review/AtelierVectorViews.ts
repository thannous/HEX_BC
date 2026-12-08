import type { WorkspaceArea } from "@/components/workspace";
import { PLAN_MAX_ZOOM, zoomedBy } from "@/lib/takeoff/pdf-page-geometry";
import { broughtScale, type PlanBox } from "@/lib/takeoff/plan-bring";

// What each page of the vector viewer shows (TI-721), and how that view lives through a change of the free area (the
// part of the workshop's canvas no panel covers): a panel folded or opened, « Plan seul », the end column resized.

/**
 * What a page shows: its zoom over the fitted size, its pan in screen pixels, and in the workshop the free area both
 * were set in. A view without an area (the review's own frame, a view from before the frame was measured) keeps its
 * zoom and pan as they are.
 */
export type View = { zoom: number; offset: { x: number; y: number }; area?: WorkspaceArea;
  /** The focus (its items' ids) the view was brought to: coming back to it keeps the member's view of it. */
  broughtFor?: string };
export type TakeoffVectorViews = ReadonlyMap<string, View>;
type Size = { width: number; height: number };

export const FITTED: View = { zoom: 1, offset: { x: 0, y: 0 } };
/** The member's own zoom (buttons, Ctrl/⌘ + wheel), up to PLAN_MAX_ZOOM over the fitted size. */
export const zoomed = (view: View, factor: number): View => ({ ...view, zoom: zoomedBy(view.zoom, factor, PLAN_MAX_ZOOM) });

/** The views with one page's changed, a page never seen starting fitted. */
export function withView(views: TakeoffVectorViews, pageId: string, change: (view: View) => View): TakeoffVectorViews {
  return new Map(views).set(pageId, change(views.get(pageId) ?? FITTED));
}

/** Whether the member left the page fitted: never zoomed nor moved, or « Ajuster » since. */
export const isFitted = (view: View) => view.zoom === 1 && view.offset.x === 0 && view.offset.y === 0;

/** The scale that fits a page of `base` points in the area: its width, and in the workshop its height too. */
export function fitScale(base: Size, area: WorkspaceArea, contextual: boolean): number {
  return Math.min(area.width / base.width, contextual && area.height > 0 ? area.height / base.height : Infinity);
}

/** Where a fitted page's top-left corner lies: centred in the workshop's free area, at the frame's corner elsewhere. */
export function fittedOrigin(base: Size, area: WorkspaceArea, fit: number, contextual: boolean) {
  return contextual ? {
    x: area.x + Math.max(0, (area.width - base.width * fit) / 2),
    y: area.y + Math.max(0, (area.height - base.height * fit) / 2),
  } : { x: 0, y: 0 };
}

const measured = (area: WorkspaceArea | undefined): area is WorkspaceArea => Boolean(area && area.width > 0 && area.height > 0);
const sameArea = (left: WorkspaceArea, right: WorkspaceArea) =>
  left.x === right.x && left.y === right.y && left.width === right.width && left.height === right.height;

/**
 * A page's view in the free area shown now. A fitted page is fitted again in the new area. A page the member zoomed or
 * moved keeps its scale on screen (pixels per point), and the point that was at the centre of the old free area is at
 * the centre of the new one: what the member looked at stays in sight when a panel opens over it. The view returned
 * holds the new area, so a change made from it is stored in the area it was made in.
 */
export function viewIn(view: View, base: Size | null, area: WorkspaceArea): View {
  if (!base || !measured(area)) return view;
  if (isFitted(view) || !measured(view.area) || sameArea(view.area, area)) return { ...view, area };
  const before = view.area;
  const fitBefore = fitScale(base, before, true);
  const fitAfter = fitScale(base, area, true);
  const originBefore = fittedOrigin(base, before, fitBefore, true);
  const originAfter = fittedOrigin(base, area, fitAfter, true);
  // The page point at the old centre is at `centre - origin - offset` pixels from the page's corner, at the same
  // scale before and after: only the corner moves, by the centres' and the origins' difference.
  const centre = (part: WorkspaceArea) => ({ x: part.x + part.width / 2, y: part.y + part.height / 2 });
  const [from, to] = [centre(before), centre(area)];
  return {
    ...(view.broughtFor !== undefined && { broughtFor: view.broughtFor }),
    zoom: view.zoom * fitBefore / fitAfter,
    offset: {
      x: view.offset.x + to.x - from.x + originBefore.x - originAfter.x,
      y: view.offset.y + to.y - from.y + originBefore.y - originAfter.y,
    },
    area,
  };
}

/** How far the viewer brings a box into view, over the fitted size: lower than the member's own zoom (PLAN_MAX_ZOOM). */
const BRING_MAX_ZOOM = 8;

/**
 * The view that brings a box of the page (normalised) into the middle of the free area, at the scale of the shared rule
 * (plan-bring.ts): the page's corner lies at `origin + offset`, its scale is `fit × zoom`.
 */
export function broughtView({ box, base, fit, area, broughtFor }: {
  box: PlanBox; base: Size; fit: number; area: WorkspaceArea; broughtFor: string;
}): View {
  const zoom = zoomedBy(1, broughtScale({ box, page: base, area, fitted: fit, ceiling: fit * BRING_MAX_ZOOM }) / fit, BRING_MAX_ZOOM);
  const scale = fit * zoom;
  const origin = fittedOrigin(base, area, fit, true);
  const centre = { x: (box.x0 + box.x1) / 2 * base.width * scale, y: (box.y0 + box.y1) / 2 * base.height * scale };
  return { zoom, area, broughtFor, offset: {
    x: area.x + area.width / 2 - origin.x - centre.x, y: area.y + area.height / 2 - origin.y - centre.y,
  } };
}
