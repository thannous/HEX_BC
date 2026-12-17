"use client";

import { Hand, Minus, Plus, Scan } from "lucide-react";
import { useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { isMiddleButtonPan, planWheelFactor } from "@/lib/takeoff/plan-pointer-arbitration";
import { captureOn } from "@/components/takeoff/usePlanPan";

type Point = { x: number; y: number };
type Options = {
  frame: RefObject<HTMLElement | null>;
  sheet: RefObject<HTMLElement | null>;
  zoom: number;
  renderedZoom?: number;
  setZoom: (next: number) => void;
  min?: number;
  max?: number;
  fit?: number;
  /** A left press already draws a rectangle or drags a handle in this viewer. */
  dragTool?: boolean;
  /** A second finger takes over from the current tool. Discard its uncommitted edit. */
  cancelTool?: () => void;
  disabled?: boolean;
};

/** A scrollable sheet. Keep geometry in document coordinates and move only the viewport.
 * Call after the renderer so its CSS dimensions have been committed when we restore the anchor. */
export function usePlanNavigation({ frame, sheet, zoom, renderedZoom, setZoom, min = 0.5, max = 8, fit = 1, dragTool, cancelTool, disabled }: Options) {
  const [hand, setHand] = useState(false);
  const anchor = useRef<{ point: Point; screen: Point; scale: number } | null>(null);
  const change = (factor: number, at?: Point, to = at) => {
    const element = frame.current;
    const rect = sheet.current?.getBoundingClientRect();
    if (!element || !rect?.width || !rect.height || disabled) return;
    const next = Math.max(min, Math.min(max, (anchor.current?.scale ?? zoom) * factor));
    const box = element.getBoundingClientRect();
    const screen = at ?? { x: box.left + element.clientWidth / 2, y: box.top + element.clientHeight / 2 };
    if (next === zoom) {
      anchor.current = null;
      if (at && to) {
        element.scrollLeft += at.x - to.x;
        element.scrollTop += at.y - to.y;
      }
    } else {
      anchor.current = { screen: to ?? screen, scale: next,
        point: { x: (screen.x - rect.left) / rect.width, y: (screen.y - rect.top) / rect.height } };
    }
    setZoom(next);
  };
  const reset = () => {
    anchor.current = null;
    setZoom(fit);
    if (frame.current) frame.current.scrollLeft = frame.current.scrollTop = 0;
  };
  useLayoutEffect(() => {
    const element = frame.current;
    const surface = sheet.current;
    const saved = anchor.current;
    if (!element || !surface || !saved || (renderedZoom !== undefined && renderedZoom !== zoom)) return;
    if (saved.scale !== zoom) { anchor.current = null; return; }
    anchor.current = null;
    const rect = surface.getBoundingClientRect();
    element.scrollLeft += rect.left + rect.width * saved.point.x - saved.screen.x;
    element.scrollTop += rect.top + rect.height * saved.point.y - saved.screen.y;
  }, [zoom, frame, sheet, renderedZoom]);

  const zoomBy = useEffectEvent(change);
  const adjust = useEffectEvent(reset);
  const cancel = useEffectEvent(() => cancelTool?.());
  const handActive = useEffectEvent(() => hand);
  useEffect(() => {
    const el = frame.current;
    if (!el || disabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const capture = { signal, capture: true };
    const contacts = new Map<number, Point>();
    let hovered = false, space = false, moving = false, swallow = false;
    let delegated = false;
    let safariScale = 1;
    const pos = (e: MouseEvent) => ({ x: e.clientX, y: e.clientY });
    const mid = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
    const finish = (e: PointerEvent) => {
      if (e.type === "lostpointercapture" && e.target !== el) return;
      if (!contacts.delete(e.pointerId)) return;
      if (moving) e.stopPropagation();
      if (!contacts.size) {
        moving = false;
        delete el.dataset.panning;
      }
    };
    const clear = () => {
      contacts.clear();
      space = moving = false;
      delete el.dataset.panning;
      delete el.dataset.grab;
    };
    el.addEventListener("pointerenter", () => { hovered = true; }, { signal });
    el.addEventListener("pointerleave", () => { hovered = false; }, { signal });
    el.addEventListener("pointerdown", e => {
      const explicit = isMiddleButtonPan(e.pointerType, e.button) || (e.button === 0 && (space || handActive()));
      if (!contacts.size) swallow = false;
      if (!explicit && (e.button !== 0 || e.pointerType === "pen")) return;
      if (contacts.size >= 2) { e.stopPropagation(); return; }
      // A tool gets the first contact on a handle. Keep tracking it so that a pinch can
      // take both contacts back, including when either finger landed on a handle.
      if (!contacts.size) delegated = !explicit && Boolean(dragTool ||
        (e.target instanceof Element && e.target.closest("[data-plan-handle]")));
      contacts.set(e.pointerId, pos(e));
      // Leave a stationary click to the tool. A deliberate hand gesture never places a point.
      if (explicit || contacts.size === 2) {
        e.preventDefault();
        e.stopPropagation();
        if (contacts.size === 2) cancel();
        delegated = false;
        moving = swallow = true;
        el.dataset.panning = "";
        for (const id of contacts.keys()) captureOn(el, id);
        el.focus({ preventScroll: true });
      }
    }, capture);
    el.addEventListener("pointermove", e => {
      const before = contacts.get(e.pointerId);
      if (!before) return;
      const after = pos(e);
      if (delegated) {
        // The tool keeps the move, but a second finger must pinch from the latest position.
        contacts.set(e.pointerId, after);
        return;
      }
      if (!moving && distance(before, after) < 4) return;
      if (!moving) {
        moving = swallow = true;
        el.dataset.panning = "";
        captureOn(el, e.pointerId);
      }
      e.stopPropagation();
      const other = [...contacts].find(([id]) => id !== e.pointerId)?.[1];
      if (other) {
        const span = distance(before, other);
        zoomBy(span > 0 ? distance(after, other) / span : 1, mid(before, other), mid(after, other));
      } else {
        el.scrollLeft += before.x - after.x;
        el.scrollTop += before.y - after.y;
      }
      contacts.set(e.pointerId, after);
    }, capture);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const) el.addEventListener(type, finish, capture);
    // An ordinary press has no capture until it becomes a drag. It can finish outside the sheet.
    window.addEventListener("pointerup", finish, { signal });
    window.addEventListener("pointercancel", finish, { signal });
    el.addEventListener("click", e => {
      if (swallow && e.detail !== 0) {
        e.preventDefault();
        e.stopPropagation();
        swallow = false;
      }
    }, capture);
    el.addEventListener("auxclick", e => { if (e.button === 1) e.preventDefault(); }, capture);
    el.addEventListener("wheel", e => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      if (e.deltaY && !contacts.size && !e.buttons) zoomBy(planWheelFactor(e), pos(e));
    }, { passive: false, signal });
    // Safari on Mac sends GestureEvent for a trackpad pinch instead of Ctrl+wheel.
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) el.addEventListener(type, event => {
      event.preventDefault();
      const e = event as MouseEvent & { scale: number };
      if (type === "gesturestart") safariScale = 1;
      if (type !== "gesturechange" || contacts.size || !(e.scale > 0)) return;
      zoomBy(e.scale / safariScale, pos(e));
      safariScale = e.scale;
    }, { signal, passive: false });
    window.addEventListener("keydown", e => {
      if (e.code !== "Space" || e.altKey || e.ctrlKey || e.metaKey || !hovered || e.defaultPrevented) return;
      if (e.target instanceof Element && e.target.closest("input,textarea,select,[contenteditable=true],[role=textbox]")) return;
      if (!(e.target instanceof Element && e.target.closest("button,a[href]"))) e.preventDefault();
      space = true;
      el.dataset.grab = "";
    }, { signal });
    window.addEventListener("keyup", e => {
      if (e.code === "Space") { space = false; delete el.dataset.grab; }
    }, { signal });
    window.addEventListener("blur", clear, { signal });
    el.addEventListener("keydown", e => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (e.key === "+" || e.key === "=") zoomBy(1.25);
      else if (e.key === "-") zoomBy(0.8);
      else if (e.key === "0") adjust();
      else return;
      e.preventDefault();
    }, { signal });
    return () => { controller.abort(); clear(); };
  }, [frame, disabled, dragTool]);

  return { zoom, min, max, hand, setHand, change, reset, disabled,
    viewport: { tabIndex: 0, "data-hand": hand ? "" : undefined } };
}

export const planViewportClass = "overflow-auto overscroll-contain touch-none select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring data-hand:cursor-grab data-hand:[&_*]:cursor-grab! data-grab:[&_*]:cursor-grab! data-panning:[&_*]:cursor-grabbing!";

export function PlanNavigationControls({ navigation: nav, label = "le plan", adjust = "Ajuster", step = 1.5 }: {
  navigation: ReturnType<typeof usePlanNavigation>; label?: string; adjust?: string; step?: number;
}) {
  return <div role="group" aria-label="Navigation du plan" className="flex flex-wrap items-center gap-1 pointer-coarse:[&>button]:min-h-11 pointer-coarse:[&>button]:min-w-11">
    <Button type="button" size="icon-sm" variant="outline" aria-label={"Réduire " + label}
      disabled={nav.disabled || nav.zoom <= nav.min} onClick={() => nav.change(1 / step)}><Minus /></Button>
    <span className="min-w-12 text-center text-xs tabular-nums">{Math.round(nav.zoom * 100)} %</span>
    <Button type="button" size="icon-sm" variant="outline" aria-label={"Agrandir " + label}
      disabled={nav.disabled || nav.zoom >= nav.max} onClick={() => nav.change(step)}><Plus /></Button>
    <Button type="button" size="sm" variant="outline" disabled={nav.disabled} onClick={nav.reset}><Scan />{adjust}</Button>
    <Button type="button" size="sm" variant="outline" disabled={nav.disabled} aria-pressed={nav.hand}
      className="aria-pressed:bg-primary aria-pressed:text-primary-foreground" title="Glisser pour déplacer le plan sans tracer"
      onClick={() => nav.setHand(!nav.hand)}><Hand />Déplacer</Button>
  </div>;
}

/** Raster previews keep their overlays inside the same scaled box as the sheet. */
export type PlanFrame = { zoom: number; x: number; y: number };
export type FrameControl = {
  view?: PlanFrame; ready: boolean; capture: RefObject<(() => PlanFrame | null) | null>;
};

export function PlanViewport({ children, label, dragTool, cancelTool, framing }: {
  children: ReactNode; label: string; dragTool?: boolean; cancelTool?: () => void; framing?: FrameControl;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(framing?.view?.zoom ?? 1);
  const restored = useRef(false);
  useLayoutEffect(() => {
    const box = frame.current, page = sheet.current;
    if (restored.current || !framing?.ready || !box || !page || !page.offsetHeight) return;
    restored.current = true;
    if (framing.view) {
      box.scrollLeft = framing.view.x * page.offsetWidth - box.clientWidth / 2;
      box.scrollTop = framing.view.y * page.offsetHeight - box.clientHeight / 2;
    }
  }, [framing]);
  useImperativeHandle(framing?.capture, () => () => {
    const box = frame.current, page = sheet.current;
    if (!framing?.ready || !box || !page?.offsetHeight || !page.offsetWidth) return null;
    const region = box.getBoundingClientRect(), surface = page.getBoundingClientRect();
    return { zoom, x: Math.max(0, Math.min(1, (region.left + box.clientWidth / 2 - surface.left) / surface.width)),
      y: Math.max(0, Math.min(1, (region.top + box.clientHeight / 2 - surface.top) / surface.height)) };
  }, [framing, zoom]);
  const navigation = usePlanNavigation({ frame, sheet, zoom, setZoom, dragTool, cancelTool });
  return <div className="w-full min-w-0 space-y-2">
    <PlanNavigationControls navigation={navigation} />
    <div {...navigation.viewport} ref={frame} role="region" aria-label={label}
      className={planViewportClass + " max-h-[65dvh] rounded-control bg-surface-subtle"}>
      <div ref={sheet} className="relative mx-auto" style={{ width: zoom * 100 + "%" }}>{children}</div>
    </div>
  </div>;
}
