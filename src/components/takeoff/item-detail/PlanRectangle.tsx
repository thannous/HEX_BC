"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { nudgeCountPoint, type CountMarkPoint } from "@/lib/takeoff/count-marks-view";
import type { Box } from "@/lib/takeoff/vectors/geometry";

/**
 * A rectangle drawn on the plan's page, in its own frame (it zooms and pans with it): the gesture of the search by
 * example and of « Symboles identiques » when a tap is not enough. Drag from one corner to the other, or click (tap) two
 * corners; from the keyboard, move the target with the arrows (ten points with Shift) and confirm each corner with
 * Enter; Escape cancels. The rectangle takes the pointer while it is drawn: the plan neither pans nor hears a tap.
 */

export function planRectangle(from: CountMarkPoint, to: CountMarkPoint): Box {
  return { x0: Math.min(from.x, to.x), y0: Math.min(from.y, to.y), x1: Math.max(from.x, to.x), y1: Math.max(from.y, to.y) };
}

/** A normalised box of the page outlined: the example (ink of the accent), or a zone set apart (dashed, warning). */
export function PlanOutline({ box, exclusion }: { box: Box; exclusion?: boolean }) {
  return (
    <span aria-hidden="true" className={exclusion ? "pointer-events-none absolute border-2 border-dashed border-warning"
      : "pointer-events-none absolute border-2 border-primary"}
      style={{ left: `${box.x0 * 100}%`, top: `${box.y0 * 100}%`,
        width: `${(box.x1 - box.x0) * 100}%`, height: `${(box.y1 - box.y0) * 100}%` }} />
  );
}

export function PlanRectangle({ frame, label, exclusion = false, testId = "plan-rectangle", onAdd, onCancel }: {
  frame: ItemDetailPageFrame;
  /** Names the drawing surface: « Rectangle de l’exemple ». */
  label: string;
  exclusion?: boolean;
  testId?: string;
  onAdd: (box: Box) => void;
  onCancel: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; point: CountMarkPoint } | null>(null);
  const help = useId();
  const [start, setStart] = useState<CountMarkPoint | null>(null);
  const [cursor, setCursor] = useState<CountMarkPoint | null>(null);
  const size = { width: frame.size.width * frame.scale, height: frame.size.height * frame.scale };
  useEffect(() => { layer.current?.focus({ preventScroll: true }); }, []);
  const point = cursor ?? { x: Math.max(0, Math.min(1, (frame.frame.width / 2 - frame.offset.x) / size.width)),
    y: Math.max(0, Math.min(1, (frame.frame.height / 2 - frame.offset.y) / size.height)) };

  function pointAt(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) };
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") onCancel();
      else if (start) onAdd(planRectangle(start, point));
      else { setStart(point); setCursor(point); }
      return;
    }
    const next = nudgeCountPoint(point, event, frame.size);
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    setCursor(next);
    frame.centre(next);
  }

  return (
    <div ref={layer} role="group" tabIndex={0} aria-label={label}
      aria-describedby={help} className="absolute left-0 top-0 z-20 touch-none select-none cursor-crosshair focus-visible:outline-ring"
      data-testid={testId}
      style={size} onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return;
        event.stopPropagation();
        const point = pointAt(event);
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, point };
        setCursor(point);
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.isPrimary) setCursor(pointAt(event));
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onPointerUp={(event) => {
        const down = drag.current;
        if (!down || down.pointerId !== event.pointerId) return;
        event.stopPropagation();
        drag.current = null;
        const to = pointAt(event);
        if (Math.hypot(event.clientX - down.x, event.clientY - down.y) >= 4) onAdd(planRectangle(down.point, to));
        else if (start) onAdd(planRectangle(start, to));
        else setStart(to);
      }}>
      <p id={help} className="sr-only">Glissez ou cliquez sur deux coins. Au clavier, déplacez la cible avec les flèches et confirmez chaque coin avec Entrée. Échap annule.</p>
      {start || drag.current ? <PlanOutline box={planRectangle(start ?? drag.current!.point, point)} exclusion={exclusion} /> : null}
      <span aria-hidden="true" className="pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-primary"
        style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} />
    </div>
  );
}
