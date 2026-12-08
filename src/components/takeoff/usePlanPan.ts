"use client";

import { useCallback, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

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
    grab,
    release,
    /** Spread on the frame. A frame with its own onPointerDownCapture calls this one first: true when it took the press. */
    frame: {
      onPointerDownCapture: (event: ReactPointerEvent<HTMLElement>) => {
        if (!isMiddleButtonPan(event.pointerType, event.button)) return false;
        event.preventDefault();
        event.stopPropagation();
        captureOn(event.currentTarget, event.pointerId);
        pressed.current = true;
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
