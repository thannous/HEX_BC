"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

import { isMiddleButtonPan } from "@/lib/takeoff/plan-pointer-arbitration";

/** Keeps a pointer on the frame; one already lifted (its up racing this handler) has nothing left to keep. */
export function captureOn(element: Element, pointerId: number) {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // The pointer is gone: its up or cancel is on its way.
  }
}

/**
 * The pan of a plan's frame, shared by its viewers (the poste's detail, the Atelier): whether the plan is being panned,
 * for the grabbing cursor, and the middle button (the wheel pressed), which pans as in CAD and plan software whatever
 * tool is active (isMiddleButtonPan). The frame takes the middle press in the capture phase, before any tool laid over
 * the plan sees it, keeps the pointer until it lifts or is cancelled, and swallows what the browser would do with it:
 * the autoscroll of Windows and Linux, the auxclick that follows.
 *
 * `onMiddlePress` starts the viewer's own drag of the view for that pointer, already past its slop: its moves pan.
 */
export function usePlanPan(onMiddlePress: (event: ReactPointerEvent<HTMLElement>) => void) {
  const [panning, setPanning] = useState(false);
  /** The pointer panning the plan: a middle press, or a primary drag past its slop (`grab`). */
  const held = useRef<number | null>(null);
  /** A middle press taken on the plan whose auxclick is still to come. */
  const pressed = useRef(false);
  const hovered = useRef<HTMLElement | null>(null);
  const space = useRef(false);
  const spaceDrag = useRef(false);
  const spaceTap = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    const options = { signal: controller.signal, capture: true };
    const reset = () => { space.current = false; };
    window.addEventListener("keydown", event => {
      const element = hovered.current;
      if (!element?.isConnected || event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target instanceof Element && event.target.closest("input,textarea,select,[contenteditable=true],[role=textbox]")) return;
      if (!event.repeat) spaceTap.current = event.target === element;
      space.current = true;
      if (event.target === element || event.target === document.body) event.preventDefault();
    }, options);
    window.addEventListener("keyup", event => { if (event.code === "Space") reset(); }, options);
    window.addEventListener("blur", () => { reset(); spaceTap.current = false; }, options);
    return () => controller.abort();
  }, []);
  const grab = useCallback((pointerId: number) => {
    held.current = pointerId;
    setPanning(true);
  }, []);
  const release = useCallback((pointerId: number) => {
    if (held.current !== pointerId) return;
    held.current = null;
    setPanning(false);
  }, []);
  const end = (event: ReactPointerEvent<HTMLElement>) => release(event.pointerId);
  return {
    panning,
    consumeSpaceTap: () => {
      const tap = spaceTap.current;
      spaceTap.current = false;
      return tap;
    },
    grab,
    release,
    /** Spread on the frame. A frame with its own onPointerDownCapture calls this one first: true when it took the press. */
    frame: {
      onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => { hovered.current = event.currentTarget; },
      onPointerLeave: () => { hovered.current = null; },
      onClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
        if (!spaceDrag.current || event.detail === 0) return;
        event.preventDefault();
        event.stopPropagation();
      },
      onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => {
        spaceDrag.current = space.current && event.button === 0;
        if (!spaceDrag.current && !isMiddleButtonPan(event.pointerType, event.button)) return false;
        if (spaceDrag.current) {
          spaceTap.current = false;
          event.currentTarget.focus({ preventScroll: true });
        }
        event.preventDefault();
        event.stopPropagation();
        captureOn(event.currentTarget, event.pointerId);
        pressed.current = event.button === 1;
        grab(event.pointerId);
        onMiddlePress(event);
        return true;
      },
      onPointerUpCapture: end,
      onPointerCancelCapture: end,
      onLostPointerCapture: end,
      onMouseDownCapture: (event: ReactMouseEvent<HTMLElement>) => {
        if (event.button === 1) event.preventDefault();
      },
      onAuxClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
        if (event.button !== 1 || !pressed.current) return;
        pressed.current = false;
        event.preventDefault();
        event.stopPropagation();
      },
    },
  };
}
