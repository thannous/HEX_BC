"use client";

import { MapPin, MapPinPlus } from "lucide-react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { Button } from "@/components/ui/button";
import { WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";

/**
 * The marks' commands in the plan's toolbar (lot 5), reached by Tab after the zoom: « Ajouter un repère » (the pointing
 * mode, for an operator who may correct these marks) and « Repères du poste » (the list, the count and the history).
 */
export const COUNT_MARKS_PANEL_ID = "poste-detail-reperes";

function useShownMarks() {
  const marks = useCountMarks();
  if (!marks || marks.status === "none" || marks.status === "refused" || marks.status === "sent-changed") return null;
  return marks;
}

export function CountMarksTools() {
  const marks = useShownMarks();
  if (!marks) return null;
  const adding = marks.mode.kind === "add";
  return (
    <>
      {marks.status === "ready" && marks.canEdit ? (
        <Button size="xs" variant={adding ? "primary" : "outline"} aria-pressed={adding} aria-keyshortcuts="N"
          disabled={Boolean(marks.pointingBlocked) || !marks.planFrame}
          onClick={() => (adding ? marks.cancelMode() : marks.startAdd())}>
          <MapPinPlus className="mr-1 size-4" />Ajouter un repère
        </Button>
      ) : null}
      <Button size="xs" variant="ghost" aria-expanded={marks.panelOpen} aria-controls={COUNT_MARKS_PANEL_ID}
        onClick={() => marks.setPanelOpen(!marks.panelOpen)}>
        <MapPin className="mr-1 size-4" />Repères du poste
      </Button>
    </>
  );
}

/** The same commands as tools of a workspace's toolbar, after a separator: pressed (ink) while the mode or panel is on. */
export function CountMarksToolbarTools() {
  const marks = useShownMarks();
  if (!marks) return null;
  const adding = marks.mode.kind === "add";
  return (
    <>
      <WorkspaceToolbarSeparator />
      {marks.status === "ready" && marks.canEdit ? (
        <WorkspaceToolButton label="Ajouter un repère" shortcut="n" icon={<MapPinPlus />} pressed={adding}
          disabled={Boolean(marks.pointingBlocked) || !marks.planFrame}
          onClick={() => (adding ? marks.cancelMode() : marks.startAdd())} />
      ) : null}
      <WorkspaceToolButton label="Repères du poste" icon={<MapPin />} pressed={marks.panelOpen}
        onClick={() => marks.setPanelOpen(!marks.panelOpen)} />
    </>
  );
}
