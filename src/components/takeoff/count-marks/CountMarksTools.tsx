"use client";

import { MapPin, MapPinPlus, ScanSearch } from "lucide-react";

import { useCountMarks, type CountMarksContextValue } from "@/components/takeoff/count-marks/CountMarksScope";
import { NewPosteButton, useNewPosteOnPlan } from "@/components/takeoff/count-marks/NewPosteOnPlan";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { KeyChip } from "@/components/takeoff/count-marks/CountMarksFoot";
import { CountZoneReviewButton } from "@/components/takeoff/count-marks/CountZoneReview";
import { Button } from "@/components/ui/button";
import { WorkspaceRailWindow, WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";
import { TAKEOFF_COUNT_MARKS_READ_ONLY_LABELS } from "@/lib/takeoff/count-marks-contracts";

/** The panel « Repères du poste » opens: the list, the count and the history of the item's marks. */
export const COUNT_MARKS_PANEL_ID = "poste-detail-reperes";
/** The icon of « Repères du poste »: its buttons (toolbar, end rail) and its window's heading (CountMarksPanel). */
export const COUNT_MARKS_WINDOW_ICON = <MapPin />;

/**
 * Why « Ajouter un repère » cannot currently be used on the shown poste/page; returns `null` when enabled.
 */
export function countMarksAddUnavailableReason(marks: CountMarksContextValue | null, fallbackReason?: string | null): string | null {
  if (!marks || marks.status === "none") {
    return fallbackReason ?? null;
  }
  if (marks.status === "loading") {
    return "Chargement des repères du plan…";
  }
  if (marks.status === "outside") {
    return "Cette page ne fait pas partie des pages lues pour ce poste.";
  }
  if (marks.status === "refused") {
    return "Droits insuffisants : vous ne pouvez pas modifier les repères de ce poste.";
  }
  if (marks.status === "sent-changed") {
    return "Le plan a été modifié depuis l’envoi en devis : les repères de cet envoi ne sont plus éditables.";
  }
  if (marks.status === "changing") {
    return "Les repères de ce poste changent pendant leur lecture : patientez un instant.";
  }
  if (marks.status === "error") {
    return "Les repères n’ont pas pu être lus : ouvrez « Repères du poste » pour réessayer.";
  }
  if (!marks.canEdit) {
    const reason = marks.loaded?.view.edit.reason;
    return (reason && TAKEOFF_COUNT_MARKS_READ_ONLY_LABELS[reason])
      ?? fallbackReason
      ?? "Lecture seule : l’ajout de repères n’est pas disponible sur ce poste.";
  }
  if (marks.pointingBlocked) {
    return marks.pointingBlocked;
  }
  if (!marks.planFrame) {
    return "Chargement du plan en cours…";
  }
  return null;
}

/**
 * The marks' commands as tools of the plan's toolbar (lot 5), after a separator: « Ajouter un repère », the pointing
 * mode for an operator who may correct these marks, pressed (ink) while it is on (or dimmed with its reason when
 * unavailable or read-only); « Repères du poste », the disclosure of their panel, expanded (ink) while it is open.
 * `rail`: in the detail's start rail (from 64rem), the pointing mode alone; the panel's disclosure is then
 * CountMarksWindowButton, in the end rail.
 */
export function CountMarksToolbarTools({ rail = false, unavailableReason = null, onDisabledPress }: {
  rail?: boolean;
  unavailableReason?: string | null;
  onDisabledPress?: (reason: string) => void;
} = {}) {
  const marks = useCountMarks();
  const disabledReason = countMarksAddUnavailableReason(marks, unavailableReason);
  if ((!marks || marks.status === "none") && !disabledReason) return null;
  const adding = marks?.status === "ready" && marks.mode.kind === "add";
  const add = disabledReason ? (
    <WorkspaceToolButton label={`Ajouter un repère · ${disabledReason}`} icon={<MapPinPlus />}
      disabled onDisabledPress={() => onDisabledPress?.(disabledReason)} onClick={() => {}} />
  ) : marks && marks.status === "ready" ? (
    <WorkspaceToolButton label="Ajouter un repère" shortcut="n" icon={<MapPinPlus />} pressed={adding}
      onClick={() => (adding ? marks.cancelMode() : marks.startAdd())} />
  ) : null;
  if (rail) return add;
  const hasPanel = Boolean(marks && marks.status !== "none" && marks.status !== "refused" && marks.status !== "sent-changed");
  return (
    <>
      <WorkspaceToolbarSeparator />
      {add}
      {hasPanel && marks ? (
        <WorkspaceToolButton label="Repères du poste" icon={COUNT_MARKS_WINDOW_ICON} expanded={marks.panel.open} controls={COUNT_MARKS_PANEL_ID}
          onClick={() => marks.panel.set(!marks.panel.open)} />
      ) : null}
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
  return <WorkspaceRailWindow label="Repères du poste" icon={COUNT_MARKS_WINDOW_ICON} open={marks.panel.open} controls={COUNT_MARKS_PANEL_ID}
    locked={waiting && marks.panel.open ? COUNT_MARKS_HOLD : undefined} onToggle={() => marks.panel.set(!marks.panel.open)} />;
}

/**
 * The tools at the top of « Repères du poste », for a member who may correct the marks: « Ajouter un repère » (the
 * toolbar's pointing mode, pressed while it is on) and, where the symbol search is offered, « Chercher par exemple »,
 * which arms its rectangle on the sheet; where the plan's analysis takes a poste pointed on it, « Nouveau poste », which
 * opens the detail's one « Ajouter un poste » dialog on this plan (NewPosteOnPlan). While a mark is placed or moved, the
 * instruction of the gesture in words, with « Annuler ». Each shows its key; the keys only accelerate.
 */
export function CountMarksWindowTools({ bare = false }: {
  /** Inside the head of a poste with no mark: no rule of its own under it. */
  bare?: boolean } = {}) {
  const marks = useCountMarks();
  const search = useCountSymbolSearch();
  // Offered where the screen knows the analysis and the server says it is the plan's current one (the command's rule).
  const newPoste = useNewPosteOnPlan() && marks?.loaded?.view.newPoste ? true : false;
  if (!marks || marks.status !== "ready" || !marks.canEdit) return null;
  const adding = marks.mode.kind === "add";
  const pointing = marks.mode.kind !== "idle";
  const sheetDrawn = Boolean(marks.planFrame?.painted && marks.planFrame.geometry && marks.planFrame.page === search?.source?.page);
  const searching = search?.selecting === "example";
  return (
    <div className={bare ? "flex flex-col gap-2 px-4 pt-2" : "flex flex-col gap-2 border-b border-border px-4 py-2"} data-testid="reperes-outils">
      <div role="group" aria-label="Outils des repères" className="flex flex-wrap gap-2">
        {/* What waits first; the one ink button while nothing else asks for it (a mark selected, gestures to save). */}
        {pointing ? null : <CountZoneReviewButton primary={!marks.activeId && !marks.draft?.entries.length} />}
        <Button size="md" variant={adding ? "primary" : "outline"} aria-pressed={adding} className="h-11 flex-1 gap-2 px-4"
          disabled={Boolean(marks.pointingBlocked) || !marks.planFrame}
          onClick={() => (adding ? marks.cancelMode() : marks.startAdd())}>
          <MapPinPlus aria-hidden="true" className="size-4" />Ajouter un repère<KeyChip>N</KeyChip>
        </Button>
        {search?.source ? (
          <Button size="md" variant={searching ? "primary" : "outline"} aria-pressed={searching} className="h-11 flex-1 gap-2 px-4"
            disabled={!sheetDrawn || search.busy || Boolean(marks.pointingBlocked)} onClick={() => search.start("example")}>
            <ScanSearch aria-hidden="true" className="size-4" />Chercher par exemple
          </Button>
        ) : null}
        {newPoste ? <NewPosteButton disabled={pointing} /> : null}
      </div>
      {pointing ? (
        <p className="flex flex-wrap items-center gap-2 text-xs text-foreground" role="status" data-testid="reperes-pointage">
          <span className="min-w-0 flex-1">
            {marks.mode.kind === "move" ? "Touchez le plan à la nouvelle place de l’objet." : "Touchez le plan à l’endroit de l’objet."}
            {" "}Au clavier : flèches 1 point, Maj + flèche 10 points, Entrée pour poser, Échap pour quitter.
          </span>
          <Button size="md" variant="outline" className="h-11 px-4" onClick={marks.cancelMode}>Annuler</Button>
        </p>
      ) : null}
    </div>
  );
}
