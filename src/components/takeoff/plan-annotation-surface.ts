import { planShapeContains, roundPlanShapeBox } from "@/lib/takeoff/plan-shapes/geometry";

import type { PlanMark } from "./plan-mark-view";

export type PlanAnnotationScene = { repere: string; page: number; mark: PlanMark | null };
type Location = { repere: string; page: number; x: number; y: number };
export type PlanAnnotationHit = Location & { id: string; kind: "point" | PlanMark["kind"]; selected: boolean };

type Surface = { invalidate(): void; dispose(): void };
type Visit = { page: number; repere: string; prefix: string; signature: string | null; shape: string | null };
type View = { scene: PlanAnnotationScene; prefix: string; shape: string | null };
type Selection = { hoveredId: string | null; selectedId: string | null };
type Pointer = { clientX: number; clientY: number; signal?: AbortSignal };
type Target = {
  id: string; name: string; role: string; metadata: Location;
  rect: { x: number; y: number; width: number; height: number };
};
type BrowserAnnotations = {
  registerSurface?(options: {
    element: HTMLElement;
    hitTest(pointer: Pointer): Target | null;
    renderSelection(selection: Selection): void;
  }): Surface;
};

const shapes = { circle: "Cercle", rectangle: "Rectangle", diamond: "Losange" };
const percent = (coordinate: number) => Math.round(coordinate * 10_000) / 100;
const display = (value: number) => String(value).replace(".", ",") + " %";

function markBox({ x0, y0, x1, y1 }: PlanMark["box"]) {
  return roundPlanShapeBox([x0, y0, x1, y1]);
}

function centre({ box }: PlanMark) {
  return { x: percent((box.x0 + box.x1) / 2), y: percent((box.y0 + box.y1) / 2) };
}

// Reopening an annotation delivers its captured ID without another hit test. The browser may have
// visited many other objects meanwhile. Points carry canonical hundredths of one percent, 0 to 10 000.
function restore(id: string, { scene: { page, repere, mark }, prefix, shape }: View): PlanAnnotationHit | null {
  if (mark && id === shape) return { id, page, repere, ...centre(mark), kind: mark.kind, selected: true };
  const start = prefix + "-point-";
  if (typeof id !== "string" || !id.startsWith(start)) return null;
  const point = /^(0|[1-9]\d{0,3}|10000)-(0|[1-9]\d{0,3}|10000)$/.exec(id.slice(start.length));
  return point ? { id, page, repere, kind: "point", x: Number(point[1]) / 100, y: Number(point[2]) / 100, selected: true } : null;
}

// The host spans the entire rendered sheet. Its current CSS bounds already include rotation, zoom and pan.
function pick({ prefix, shape: shapeId, scene: { mark, page, repere } }: View, bounds: DOMRect, { clientX, clientY }: Pointer) {
  const { left, top, width, height } = bounds;
  if (![left, top, width, height, clientX, clientY].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  const u = (clientX - left) / width, v = (clientY - top) / height;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  const shape = mark && planShapeContains(mark.kind, markBox(mark.box), { x: u, y: v }) ? mark : null;
  const { x, y } = shape ? centre(shape) : { x: percent(u), y: percent(v) };
  const id = shape && shapeId ? shapeId : `${prefix}-point-${Math.round(x * 100)}-${Math.round(y * 100)}`;
  const name = shape ? shapes[shape.kind] + " temporaire" : "Point du plan";
  // A point has a small, constant screen footprint clipped to the sheet, even at a corner.
  const x0 = shape ? shape.box.x0 * width : Math.max(0, clientX - left - 8);
  const x1 = shape ? shape.box.x1 * width : Math.min(width, clientX - left + 8);
  const y0 = shape ? shape.box.y0 * height : Math.max(0, clientY - top - 8);
  const y1 = shape ? shape.box.y1 * height : Math.min(height, clientY - top + 8);
  const target: Target = {
    id, name: `${name} · X ${display(x)}, Y ${display(y)}`, role: shape ? "repere-temporaire" : "point-du-plan",
    metadata: { page, repere, x, y },
    rect: { x: left + x0, y: top + y0, width: x1 - x0, height: y1 - y0 },
  };
  return { target, hit: { ...target.metadata, id, kind: shape?.kind ?? "point" as const, selected: false } };
}

/** A local selection only. No drawing text, file identity, assistant request or application command is emitted. */
export function attachPlanAnnotationSurface(element: HTMLElement, read: () => PlanAnnotationScene | null | undefined,
  onSelection: (hit: PlanAnnotationHit | null) => void, onRevoked?: () => void): (Surface & { clearSelection(): void }) | null {
  if (typeof document === "undefined" || window.top !== window || window.isSecureContext === false ||
    !(element instanceof HTMLElement) || element.getRootNode() !== document) return null;

  // Only transient hovers rely on this bounded cache.
  const recent = new Map<string, PlanAnnotationHit>();
  let shown: PlanAnnotationHit | null = null;
  let visit: Visit | null = null;
  let disposed = false;

  function show(hit: PlanAnnotationHit | null) {
    if (shown?.id === hit?.id && shown?.selected === hit?.selected) return;
    shown = hit;
    onSelection(hit);
  }

  function current() {
    if (disposed) return null;
    const scene = element.getRootNode() === document ? read() : null;
    // A zoom repaints the same PDF. Reject hits until the new frame is ready, retaining the selected point.
    if (scene === undefined) return null;
    if (!scene || scene.page !== visit?.page || scene.repere !== visit.repere) {
      recent.clear();
      visit = scene ? { page: scene.page, repere: scene.repere, prefix: crypto.randomUUID(), signature: null, shape: null } : null;
      show(null);
    }
    if (!visit || !scene) return null;
    const signature = scene.mark && [scene.mark.kind, ...markBox(scene.mark.box)].join("-");
    if (visit.signature !== signature) {
      // Recreating an erased mark at the same place must never redeem its old target.
      visit.signature = signature;
      visit.shape = signature && crypto.randomUUID();
    }
    const { prefix, shape } = visit;
    if (shown && shown.kind !== "point" && shown.id !== shape) show(null);
    return { scene, prefix, shape };
  }

  function hitTest(pointer: Pointer) {
    if (pointer.signal?.aborted) return null;
    const view = current();
    if (!view) return null;
    const picked = pick(view, element.getBoundingClientRect(), pointer);
    if (!picked) return null;
    const { hit, target } = picked;
    recent.delete(hit.id);
    recent.set(hit.id, hit);
    if (recent.size > 32) recent.delete(recent.keys().next().value!);
    return target;
  }

  function renderSelection({ hoveredId, selectedId }: Selection) {
    const view = current();
    if (!view) return;
    const id = selectedId ?? hoveredId;
    const hit = id && (shown?.id === id ? shown : recent.get(id) ?? (selectedId ? restore(selectedId, view) : null));
    show(hit && (hit.kind === "point" || hit.id === view.shape) ? { ...hit, selected: id === selectedId } : null);
  }

  let surface: Surface | undefined;
  function dispose() {
    if (disposed) return;
    disposed = true;
    recent.clear();
    show(null);
    try { surface?.dispose(); } catch { /* The browser may have revoked access. */ }
  }

  try {
    const api = (document as Document & { oai?: { annotation?: BrowserAnnotations } }).oai?.annotation;
    surface = api?.registerSurface?.({ element, hitTest, renderSelection });
    if (typeof surface?.invalidate !== "function" || typeof surface.dispose !== "function") {
      dispose();
      return null;
    }
  } catch {
    dispose();
    return null;
  }
  return {
    invalidate() {
      if (disposed) return;
      current();
      try { surface?.invalidate(); } catch {
        dispose();
        onRevoked?.();
      }
    },
    clearSelection() { if (!disposed) show(null); },
    dispose,
  };
}
