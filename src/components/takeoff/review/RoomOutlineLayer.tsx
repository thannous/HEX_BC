"use client";

import { OutlineHandles, type OutlineCoordinates } from "./OutlineHandles";
import { outlinePath } from "./SurfaceDeductionLayer";
import type { useRoomOutlineEditor } from "./useRoomOutlineEditor";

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

export function RoomOutlineHandles({ editor, ...coordinates }: OutlineCoordinates & {
  editor: ReturnType<typeof useRoomOutlineEditor>;
}) {
  const draft = editor.draft;
  return (
    <OutlineHandles
      {...coordinates}
      room
      outline={draft?.mode === "edit" && !draft.editing?.hasDeductions ? draft.outline : null}
      disabled={editor.pending || editor.stale}
      moveVertex={editor.moveVertex}
    />
  );
}
