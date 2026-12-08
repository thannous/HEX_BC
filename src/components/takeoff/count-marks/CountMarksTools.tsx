"use client";

import { MapPin, MapPinPlus } from "lucide-react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { WorkspaceRailWindow, WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";

/** The panel « Repères du poste » opens: the list, the count and the history of the item's marks. */
export const COUNT_MARKS_PANEL_ID = "poste-detail-reperes";

/**
 * The marks' commands as tools of the plan's toolbar (lot 5), after a separator: « Ajouter un repère », the pointing
 * mode for an operator who may correct these marks, pressed (ink) while it is on; « Repères du poste », the disclosure
 * of their panel, expanded (ink) while it is open. `rail`: in the detail's start rail (from 64rem), the pointing mode
 * alone; the panel's disclosure is then CountMarksWindowButton, in the end rail.
 */
export function CountMarksToolbarTools({ rail = false }: { rail?: boolean } = {}) {
  const marks = useCountMarks();
  if (!marks || marks.status === "none" || marks.status === "refused" || marks.status === "sent-changed") return null;
  const adding = marks.mode.kind === "add";
  const add = marks.status === "ready" && marks.canEdit ? (
    <WorkspaceToolButton label="Ajouter un repère" shortcut="n" icon={<MapPinPlus />} pressed={adding}
      disabled={Boolean(marks.pointingBlocked) || !marks.planFrame}
      onClick={() => (adding ? marks.cancelMode() : marks.startAdd())} />
  ) : null;
  if (rail) return add;
  return (
    <>
      <WorkspaceToolbarSeparator />
      {add}
      <WorkspaceToolButton label="Repères du poste" icon={<MapPin />} expanded={marks.panel.open} controls={COUNT_MARKS_PANEL_ID}
        onClick={() => marks.panel.set(!marks.panel.open)} />
    </>
  );
}

/** Why the marks' window stays open while one of its tools waits for a gesture on the plan. */
export const COUNT_MARKS_HOLD = "Indisponible pendant un geste des repères sur le plan : terminez-le ou quittez d’abord l’outil.";

/**
 * Whether a tool of the marks waits for a gesture on the plan (a mark placed or moved, the symbol search's rectangle):
 * its instruction is in the marks' panel, which is held open meanwhile (a sheet under 64rem, a window from it).
 */
export function useCountMarksWaiting(): boolean {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  return Boolean(search?.selecting) || (marks?.mode.kind ?? "idle") !== "idle";
}

/**
 * « Repères du poste » in the detail's end rail: the button of the marks' window, where the toolbar offers it. It never
 * closes the window while a tool of the marks waits for a gesture: disabled then, the reason said (it still opens one).
 */
export function CountMarksWindowButton() {
  const marks = useCountMarks();
  const waiting = useCountMarksWaiting();
  if (!marks || marks.status === "none" || marks.status === "refused" || marks.status === "sent-changed") return null;
  return <WorkspaceRailWindow label="Repères du poste" icon={<MapPin />} open={marks.panel.open} controls={COUNT_MARKS_PANEL_ID}
    locked={waiting && marks.panel.open ? COUNT_MARKS_HOLD : undefined} onToggle={() => marks.panel.set(!marks.panel.open)} />;
}
