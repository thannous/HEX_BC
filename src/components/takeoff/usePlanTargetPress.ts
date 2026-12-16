"use client";

import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";

import { acceptPlanContact } from "@/components/plan-traces/usePlanPointers";
import { PLAN_POINTER_SLOP, planPointer } from "@/lib/takeoff/plan-pointer-arbitration";

type Press = {
  target: { id: string };
  x: number;
  y: number;
  slop: number;
  time: number;
  cancelled: boolean;
};

function moved(down: Press, event: MouseEvent) {
  return Math.hypot(event.clientX - down.x, event.clientY - down.y) >= down.slop;
}

/** One tap on an outline or label. The frame keeps all pointer events for panning and pinching.
 * In eraser mode a press cannot transfer to a changed target or erase a second object on a double click. */
export function usePlanTargetPress(erasing: boolean, pinchedSince?: (time: number) => boolean) {
  const started = useRef<Press | null>(null);
  const [over, setOver] = useState<string | null>(null);
  useLayoutEffect(() => {
    started.current = null;
    setOver(null);
  }, [erasing]);

  const press = (target: { id: string }, activate: () => void, enabled = true) => ({
    onPointerDown: (event: PointerEvent) => {
      started.current = { target, x: event.clientX, y: event.clientY, time: event.timeStamp,
        slop: PLAN_POINTER_SLOP[planPointer(event.pointerType)],
        cancelled: !enabled || event.button !== 0 || event.isPrimary === false || (erasing && !acceptPlanContact(event.pointerType)) };
    },
    onPointerMove: (event: PointerEvent) => {
      const down = started.current;
      if (down && moved(down, event)) down.cancelled = true;
    },
    onPointerCancel: () => {
      started.current = null;
      setOver(null);
    },
    onClick: (event: MouseEvent) => {
      // A keyboard or assistive activation is independent of any previous pointer gesture.
      const down = event.detail === 0 && erasing ? null : started.current;
      started.current = null;
      if (erasing) {
        event.stopPropagation();
        if (!enabled || event.defaultPrevented || event.button !== 0 || event.detail > 1) return;
        if (event.detail !== 0 && (!down || down.cancelled || down.target !== target || pinchedSince?.(down.time))) return;
      }
      if (down && moved(down, event)) return;
      event.stopPropagation();
      activate();
    },
    ...(erasing && enabled ? {
      onPointerEnter: (event: PointerEvent) => { if (acceptPlanContact(event.pointerType)) setOver(target.id); },
      onPointerLeave: () => setOver(null),
      onFocus: () => setOver(target.id),
      onBlur: () => setOver(null),
    } : {}),
  });
  return { press, over: erasing ? over : null };
}
