"use client";

import { useRef, type PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import type { RoomOutlinePoint } from "@/lib/takeoff/room-outline-contracts";

import { outlinePath } from "./SurfaceDeductionLayer";
import type { useRoomOutlineEditor } from "./useRoomOutlineEditor";

export function RoomOutlineDraftPath({
  editor,
  toScreen,
}: {
  editor: ReturnType<typeof useRoomOutlineEditor>;
  toScreen: (value: number) => number;
}) {
  const draft = editor.draft;
  if (!draft || draft.outline.length === 0) return null;
  const closed = draft.mode === "edit";
  return (
    <g aria-hidden="true">
      <path
        d={outlinePath(draft.outline, toScreen, closed)}
        data-testid="room-outline-draft"
        stroke="var(--color-info)"
        strokeWidth="2.5"
        strokeDasharray={closed ? "6 3" : undefined}
        fill={closed ? "var(--color-info)" : "none"}
        fillOpacity={0.18}
      />
    </g>
  );
}

export function RoomOutlineHandles({
  editor,
  toScreen,
  pointAt,
  clampToPage,
}: {
  editor: ReturnType<typeof useRoomOutlineEditor>;
  toScreen: (value: number) => number;
  pointAt: (event: PointerEvent) => RoomOutlinePoint | null;
  clampToPage: (point: RoomOutlinePoint) => RoomOutlinePoint;
}) {
  const drag = useRef<{ index: number; pointer: number } | null>(null);
  const draft = editor.draft;
  if (draft?.mode !== "edit") return null;
  const delta: Record<string, RoomOutlinePoint> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  };
  return (
    <div className="pointer-events-none absolute inset-0">
      {draft.outline.map(([x, y], index) => (
        <Button
          key={index}
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`Déplacer le sommet ${index + 1} de la pièce`}
          disabled={editor.pending || editor.stale}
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
            if (point) editor.moveVertex(index, clampToPage(point));
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
          onKeyDown={(event) => {
            const direction = delta[event.key];
            if (!direction) return;
            event.preventDefault();
            event.stopPropagation();
            const step = event.shiftKey ? 0.1 : 0.01;
            editor.moveVertex(index, clampToPage([x + direction[0] * step, y + direction[1] * step]));
          }}
        >
          <span aria-hidden className="size-3 rounded-full border-2 border-info bg-surface shadow-sm" />
        </Button>
      ))}
    </div>
  );
}
