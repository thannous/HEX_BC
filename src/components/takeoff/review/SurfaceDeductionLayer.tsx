"use client";

import type { SurfaceDeductionReport, SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";

import { OutlineHandles, type OutlineCoordinates } from "./OutlineHandles";
import type { useSurfaceDeductionEditor } from "./useSurfaceDeductionEditor";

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

export function SurfaceDeductionHandles({ editor, ...coordinates }: OutlineCoordinates & {
  editor: ReturnType<typeof useSurfaceDeductionEditor>;
}) {
  const draft = editor.draft;
  return (
    <OutlineHandles
      {...coordinates}
      outline={draft?.mode === "edit" ? draft.outline : null}
      disabled={editor.pending || editor.stale}
      moveVertex={editor.moveVertex}
    />
  );
}
