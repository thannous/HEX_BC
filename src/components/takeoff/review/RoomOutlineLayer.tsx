"use client";

import type { PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import type { RoomOutlinePoint } from "@/lib/takeoff/room-outline-contracts";

import { outlinePath } from "./SurfaceDeductionLayer";
import type { useRoomOutlineEditor } from "./useRoomOutlineEditor";
import { useVertexDrag } from "./useVertexDrag";

export function RoomOutlineDraftPath({
  editor,
  toScreen,
}: {
  editor: ReturnType<typeof useRoomOutlineEditor>;
  toScreen: (value: number) => number;
}) {
  const { draft, batch } = editor;

  if (draft && draft.outline.length > 0) {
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

  if (batch && batch.candidates.length > 0) {
    return (
      <g aria-label="Pièces détectées sur la feuille">
        {batch.candidates.map((candidate, index) => {
          if (candidate.status === "saved" || candidate.outline.length < 3) return null;
          const focused = batch.focusedId === candidate.id;
          const hasOverlap = candidate.overlaps.length > 0;
          const stroke = hasOverlap ? "var(--color-warning)" : "var(--color-info)";
          const fillOpacity = focused ? 0.28 : candidate.selected ? 0.16 : 0.06;
          return (
            <path
              key={candidate.id}
              d={outlinePath(candidate.outline, toScreen, true)}
              data-testid="room-outline-batch-candidate"
              data-batch-selected={candidate.selected ? "true" : "false"}
              data-batch-focused={focused ? "true" : "false"}
              stroke={stroke}
              strokeWidth={focused ? 3 : 2}
              strokeDasharray={candidate.selected ? undefined : "5 4"}
              fill={stroke}
              fillOpacity={fillOpacity}
              pointerEvents="all"
              className="cursor-pointer"
              onClick={(event) => {
                event.stopPropagation();
                editor.focusBatchCandidate(candidate.id);
              }}
            >
              <title>{candidate.designation || `Pièce détectée ${index + 1}`}</title>
            </path>
          );
        })}
      </g>
    );
  }

  return null;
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
  const { drag, move, flush } = useVertexDrag();
  const draft = editor.draft;
  if (draft?.mode !== "edit" || draft.editing?.hasDeductions) return null;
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
            if (!point) return;
            const to = clampToPage(point);
            move(() => editor.moveVertex(index, to));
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
            editor.moveVertex(index, clampToPage([x + direction[0] * step, y + direction[1] * step]));
          }}
        >
          <span aria-hidden className="size-3 rounded-full border-2 border-info bg-surface shadow-sm" />
        </Button>
      ))}
    </div>
  );
}
