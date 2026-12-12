"use client";

import type { PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import type { SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";

import { useVertexDrag } from "./useVertexDrag";

export type OutlineCoordinates = {
  toScreen: (value: number) => number;
  pointAt: (event: PointerEvent) => SurfacePoint | null;
  clampToPage: (point: SurfacePoint) => SurfacePoint;
};

const delta: Record<string, SurfacePoint> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function OutlineHandles({
  outline, disabled, moveVertex, room, toScreen, pointAt, clampToPage,
}: OutlineCoordinates & {
  outline: readonly SurfacePoint[] | null;
  disabled: boolean;
  moveVertex: (index: number, point: SurfacePoint) => void;
  room?: boolean;
}) {
  const { drag, move, flush } = useVertexDrag();
  if (!outline) return null;
  return (
    <div className="pointer-events-none absolute inset-0">
      {outline.map(([x, y], index) => (
        <Button
          key={index}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Déplacer le sommet ${index + 1}${room ? " de la pièce" : ""}`}
          disabled={disabled}
          className="pointer-events-auto absolute grid size-6 -translate-1/2 touch-none cursor-move place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          style={{ left: toScreen(x), top: toScreen(y) }}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { index, pointer: event.pointerId };
          }}
          onPointerMove={(event) => {
            if (drag.current?.index !== index || drag.current.pointer !== event.pointerId) return;
            event.stopPropagation();
            const point = pointAt(event);
            if (!point) return;
            const to = clampToPage(point);
            move(() => moveVertex(index, to));
          }}
          onPointerUp={flush}
          onLostPointerCapture={() => {
            flush();
            drag.current = null;
          }}
          onKeyDown={(event) => {
            const direction = delta[event.key];
            if (!direction) return;
            event.preventDefault();
            event.stopPropagation();
            flush();
            const step = event.shiftKey ? 0.1 : 0.01;
            moveVertex(index, clampToPage([x + direction[0] * step, y + direction[1] * step]));
          }}
        >
          <span aria-hidden className={`size-3 rounded-full border-2 ${room ? "border-info" : "border-primary"} bg-surface shadow-sm`} />
        </Button>
      ))}
    </div>
  );
}
