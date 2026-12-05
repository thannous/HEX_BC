"use client";

import { MapPin, MapPinPlus } from "lucide-react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";

/** The panel « Repères du poste » opens: the list, the count and the history of the item's marks. */
export const COUNT_MARKS_PANEL_ID = "poste-detail-reperes";

/**
 * The marks' commands as tools of the plan's toolbar (lot 5), after a separator: « Ajouter un repère », the pointing
 * mode for an operator who may correct these marks, pressed (ink) while it is on; « Repères du poste », the disclosure
 * of their panel, expanded (ink) while it is open.
 */
export function CountMarksToolbarTools() {
  const marks = useCountMarks();
  if (!marks || marks.status === "none" || marks.status === "refused" || marks.status === "sent-changed") return null;
  const adding = marks.mode.kind === "add";
  return (
    <>
      <WorkspaceToolbarSeparator />
      {marks.status === "ready" && marks.canEdit ? (
        <WorkspaceToolButton label="Ajouter un repère" shortcut="n" icon={<MapPinPlus />} pressed={adding}
          disabled={Boolean(marks.pointingBlocked) || !marks.planFrame}
          onClick={() => (adding ? marks.cancelMode() : marks.startAdd())} />
      ) : null}
      <WorkspaceToolButton label="Repères du poste" icon={<MapPin />} expanded={marks.panelOpen} controls={COUNT_MARKS_PANEL_ID}
        onClick={() => marks.setPanelOpen(!marks.panelOpen)} />
    </>
  );
}
