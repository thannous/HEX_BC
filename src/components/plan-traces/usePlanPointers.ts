"use client";

import { useEffectEvent, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";

import {
  initialPlanPointerState, planPointerStep, type PlanPointerEvent, type PlanPointerIntent, type PlanPointerKind, type PlanPointerSample,
  type PlanPointerState, type PlanPointerTool,
} from "@/lib/takeoff/plan-pointer-arbitration";

/**
 * The thin React side of the arbitration of pointers on a plan (plan-pointer-arbitration.ts): on the plan's frame it
 * takes the pointer events (a pen's coalesced samples included), the wheel and Space, captures the pointers the
 * arbitration keeps, sets `touch-action: none` (two fingers zoom the plan, not the page; no double-tap zoom) and no text
 * selection or callout, and hands every intent to `onIntent` with positions in CSS pixels of the frame.
 *
 * Whether a pen was seen is kept for the session (this page's lifetime), across plans and screens: once the estimator
 * has used his pen, fingers navigate everywhere.
 */

let penSeenInSession = false;
const penListeners = new Set<() => void>();
const subscribePen = (listener: () => void) => {
  penListeners.add(listener);
  return () => penListeners.delete(listener);
};
function notePen() {
  if (penSeenInSession) return;
  penSeenInSession = true;
  for (const listener of penListeners) listener();
}

/** Existing outlines receive DOM clicks instead of drawing intents. They share the same pen session. */
export function acceptPlanContact(pointerType: string) {
  if (pointerType === "pen") notePen();
  return pointerType !== "touch" || !penSeenInSession;
}

/** Forgets the pen seen in this session (a test starts from a page that never saw one). */
export function resetPlanPenSession() {
  penSeenInSession = false;
  for (const listener of penListeners) listener();
}

const kindOf = (event: PointerEvent): PlanPointerKind => (event.pointerType === "pen" ? "pen" : event.pointerType === "touch" ? "touch" : "mouse");

/** Keys typed in a field or on a control are theirs: Space presses a button, types a space. */
function ownsSpace(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.closest("input, textarea, select, button, a[href], [role='button'], [role='textbox'], [contenteditable='true']") !== null;
}

type SafariGestureEvent = UIEvent & { scale: number; clientX: number; clientY: number };

export function usePlanPointers(frame: RefObject<HTMLElement | null>, { tool, onIntent, disabled = false }: {
  /** The active tool: the selection tool selects and pans; any other draws, measures or places. */
  tool: PlanPointerTool;
  onIntent: (intent: PlanPointerIntent) => void;
  disabled?: boolean;
}) {
  const machine = useRef<PlanPointerState | null>(null);
  const penSeen = useSyncExternalStore(subscribePen, () => penSeenInSession, () => false);

  const dispatch = useEffectEvent((event: PlanPointerEvent, element: HTMLElement | null) => {
    const step = planPointerStep(machine.current ?? initialPlanPointerState(tool, penSeenInSession), event);
    machine.current = step.state;
    if (step.state.penSeen) notePen();
    for (const intent of step.intents) {
      if (intent.type !== "capture") {
        onIntent(intent);
        continue;
      }
      try {
        element?.setPointerCapture(intent.id);
      } catch {
        // The pointer already lifted (an up raced the down's handling): its up is on its way.
      }
    }
  });

  const emit = useEffectEvent((intent: PlanPointerIntent) => onIntent(intent));

  // A page read may turn a tool on asynchronously. Its first visible frame must already accept the first point.
  useLayoutEffect(() => {
    dispatch({ type: "tool", tool }, null);
  }, [tool]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element || disabled) return;
    const style = element.style;
    const kept = ["touch-action", "user-select", "-webkit-user-select", "-webkit-touch-callout"].map((name) => [name, style.getPropertyValue(name)] as const);
    style.setProperty("touch-action", "none");
    style.setProperty("user-select", "none");
    style.setProperty("-webkit-user-select", "none");
    style.setProperty("-webkit-touch-callout", "none");

    let hovered = false;
    let lastKind: PlanPointerKind = "mouse";
    let gestureScale = 1;
    const box = () => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left + element.clientLeft, top: rect.top + element.clientTop };
    };
    const sampleOf = (event: { clientX: number; clientY: number; timeStamp: number }, origin: { left: number; top: number }): PlanPointerSample =>
      ({ x: event.clientX - origin.left, y: event.clientY - origin.top, t: event.timeStamp });

    const onDown = (event: PointerEvent) => {
      lastKind = kindOf(event);
      dispatch({ type: "down", id: event.pointerId, pointer: lastKind, at: sampleOf(event, box()), button: event.button, buttons: event.buttons,
        contact: Math.max(event.width || 1, event.height || 1) }, element);
    };
    const onMove = (event: PointerEvent) => {
      const origin = box();
      // A pen's samples between two frames (up to 240 a second): a fast stroke stays smooth.
      const coalesced = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : [];
      const samples = (coalesced.length > 0 ? coalesced : [event]).map((entry) => sampleOf(entry, origin));
      dispatch({ type: "move", id: event.pointerId, pointer: kindOf(event), samples, buttons: event.buttons }, element);
    };
    const onUp = (event: PointerEvent) => dispatch({ type: "up", id: event.pointerId, pointer: kindOf(event), at: sampleOf(event, box()) }, element);
    const onCancel = (event: PointerEvent) => dispatch({ type: "cancel", id: event.pointerId, t: event.timeStamp }, element);
    const onLost = (event: PointerEvent) => dispatch({ type: "lost", id: event.pointerId, t: event.timeStamp }, element);
    const onEnter = (event: PointerEvent) => { if (event.pointerType === "mouse") hovered = true; };
    const onLeave = (event: PointerEvent) => { if (event.pointerType === "mouse") hovered = false; };
    const onWheel = (event: WheelEvent) => {
      const zoomKey = event.ctrlKey || event.metaKey;
      // Ctrl/⌘ + wheel (and a trackpad's pinch in Chromium) zooms the plan, never the page.
      if (zoomKey) event.preventDefault();
      const origin = box();
      dispatch({ type: "wheel", at: { x: event.clientX - origin.left, y: event.clientY - origin.top }, deltaY: event.deltaY,
        deltaMode: event.deltaMode, zoomKey }, element);
    };
    // Safari's own pinch: on a Mac's trackpad it is the only zoom it sends; on a tablet the fingers already zoom the plan.
    const onGesture = (event: Event) => {
      event.preventDefault();
      const gesture = event as SafariGestureEvent;
      if (event.type === "gesturestart") gestureScale = 1;
      if (event.type !== "gesturechange" || navigator.maxTouchPoints > 0 || !(gesture.scale > 0)) return;
      const origin = box();
      emit({ type: "zoom", factor: gesture.scale / gestureScale, at: { x: gesture.clientX - origin.left, y: gesture.clientY - origin.top } });
      gestureScale = gesture.scale;
    };
    // A long press of a finger or a pen opens no menu on the plan; a mouse's right button keeps its own.
    const onContextMenu = (event: Event) => { if (lastKind !== "mouse") event.preventDefault(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== "Space" || ownsSpace(event.target)) return;
      if (hovered) event.preventDefault();
      dispatch({ type: "space", held: event.type === "keydown" }, element);
    };
    const interrupt = () => dispatch({ type: "interrupt", t: performance.now() }, element);
    const onVisibility = () => { if (document.visibilityState === "hidden") interrupt(); };

    element.addEventListener("pointerdown", onDown);
    element.addEventListener("pointermove", onMove);
    element.addEventListener("pointerup", onUp);
    element.addEventListener("pointercancel", onCancel);
    element.addEventListener("lostpointercapture", onLost);
    element.addEventListener("pointerenter", onEnter);
    element.addEventListener("pointerleave", onLeave);
    element.addEventListener("wheel", onWheel, { passive: false });
    element.addEventListener("contextmenu", onContextMenu);
    for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.addEventListener(type, onGesture, { passive: false });
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    window.addEventListener("blur", interrupt);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      element.removeEventListener("pointerdown", onDown);
      element.removeEventListener("pointermove", onMove);
      element.removeEventListener("pointerup", onUp);
      element.removeEventListener("pointercancel", onCancel);
      element.removeEventListener("lostpointercapture", onLost);
      element.removeEventListener("pointerenter", onEnter);
      element.removeEventListener("pointerleave", onLeave);
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("contextmenu", onContextMenu);
      for (const type of ["gesturestart", "gesturechange", "gestureend"]) element.removeEventListener(type, onGesture);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
      window.removeEventListener("blur", interrupt);
      document.removeEventListener("visibilitychange", onVisibility);
      // A stroke in progress is cancelled and a navigation ended, so nothing is left half done.
      interrupt();
      for (const [name, value] of kept) style.setProperty(name, value);
    };
  }, [frame, disabled]);

  return { penSeen };
}
