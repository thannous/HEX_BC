"use client";

import type { PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import type { SurfaceDeductionReport, SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";

import type { useSurfaceDeductionEditor } from "./useSurfaceDeductionEditor";
import { useVertexDrag } from "./useVertexDrag";

export function outlinePath(points: readonly SurfacePoint[], toScreen: (value: number) => number, closed = true) {
  if (points.length === 0) return "";
  return `M${points.map(([x, y]) => `${toScreen(x)},${toScreen(y)}`).join(" L")}${closed ? " Z" : ""}`;
}

export function SurfaceDeductionPaths({ zones, zoneId, editor, toScreen }: {
  zones: SurfaceDeductionReport["zones"];
  zoneId: string | null;
  editor: ReturnType<typeof useSurfaceDeductionEditor>;
  toScreen: (value: number) => number;
}) {
  const draft = editor.draft;
  return <g aria-hidden="true">
    {zones.filter((zone) => zone.id !== draft?.id).map((zone) => <path key={zone.id} data-zone={zone.id}
      data-selected={zone.id === zoneId || undefined}
      d={outlinePath(zone.outline, toScreen)} stroke="var(--color-danger)"
      strokeWidth={zone.id === zoneId ? 3 : 2} strokeDasharray="5 3" fill="var(--color-danger)"
      fillOpacity={zone.id === zoneId ? 0.24 : 0.1} />)}
    {draft && draft.outline.length > 0 && <path
      d={outlinePath(draft.outline, toScreen, draft.mode === "edit")} data-testid="deduction-draft-outline"
      stroke="var(--color-primary)" strokeWidth="2" fill={draft.mode === "edit" ? "var(--color-primary)" : "none"} fillOpacity={0.15} />}
  </g>;
}

export function SurfaceDeductionHandles({ editor, toScreen, pointAt, clampToPage }: {
  editor: ReturnType<typeof useSurfaceDeductionEditor>;
  toScreen: (value: number) => number;
  pointAt: (event: PointerEvent) => SurfacePoint | null;
  clampToPage: (point: SurfacePoint) => SurfacePoint;
}) {
  const { drag, move, flush } = useVertexDrag();
  const draft = editor.draft;
  if (draft?.mode !== "edit") return null;
  const delta: Record<string, SurfacePoint> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  return <div className="pointer-events-none absolute inset-0">
    {draft.outline.map(([x, y], index) => <Button key={index} type="button" variant="ghost" size="icon-xs" aria-label={`Déplacer le sommet ${index + 1}`}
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
      onLostPointerCapture={() => { flush(); drag.current = null; }}
      onKeyDown={(event) => {
        const direction = delta[event.key];
        if (!direction) return;
        event.preventDefault();
        event.stopPropagation();
        flush();
        const step = event.shiftKey ? 0.1 : 0.01;
        editor.moveVertex(index, clampToPage([x + direction[0] * step, y + direction[1] * step]));
      }}>
      <span aria-hidden className="size-3 rounded-full border-2 border-primary bg-surface shadow-sm" />
    </Button>)}
  </div>;
}
