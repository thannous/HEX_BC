"use client";

import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { PenLine, Ruler, Spline } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { bareKeyMayDecide, WorkspaceToolbarSeparator, WorkspaceToolButton, WorkspaceToolSet } from "@/components/workspace";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";
import { formatPlanTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

import { HAND_MEASURES_PANEL_ID, useHandMeasures, type HandMeasuresContextValue } from "./handMeasuresContext";
import { caughtWords } from "./HandMeasuresLayer";

/** Bare keys of the tools: free on the detail of a poste (the list's V E I F2 digits, the marks' R T D A N P, « Plan seul »'s M). */
export const HAND_MEASURES_KEYS = { trace: "l", follow: "s" } as const;

const valueWords = (value: PlanTraceValue | null) => (value ? "refused" in value ? "Sans échelle" : formatPlanTraceValue(value) : null);

/**
 * The hand measures' commands in the plan's toolbar, one set read apart from the zoom, worded where the frame is wide
 * enough: « Tracer une longueur » and « Suivre un trait du plan » for a member who may draw (pressed while on; L and S from
 * the work, as bareKeyMayDecide allows), and « Mesures à la main », the disclosure of the panel. From the work, Escape
 * cancels the stroke in progress, then leaves the tool; Ctrl/⌘ + Z takes the last point back while one is laid.
 */
export function HandMeasuresToolbarTools() {
  const hand = useHandMeasures();
  const anchor = useRef<HTMLSpanElement>(null);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!hand || hand.status !== "ready" || event.repeat) return;
    const root = anchor.current?.closest("[data-workspace]") ?? null;
    // The last point laid, by the undo every application has: never from a field, nor from outside the screen.
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
      if (!hand.tool || !hand.laid || event.defaultPrevented || isItemDetailFieldTarget(event.target)
        || !(root && (event.target === document.body || root.contains(event.target as Node)))) return;
      event.preventDefault();
      hand.undoVertex();
      return;
    }
    if (event.shiftKey || !bareKeyMayDecide(event, root)) return;
    const key = event.key.toLowerCase();
    if (key === HAND_MEASURES_KEYS.trace || key === HAND_MEASURES_KEYS.follow) {
      if (!hand.canEdit) return;
      event.preventDefault();
      const tool = key === HAND_MEASURES_KEYS.trace ? "trace" : "follow";
      hand.setTool(hand.tool === tool || hand.scaleFirst === tool ? null : tool);
    } else if (event.key === "Escape" && hand.tool) {
      event.preventDefault();
      hand.escape();
    }
  });
  useLayoutEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
  if (!hand || hand.status === "refused") return <span ref={anchor} hidden />;
  const { tool, scaleFirst } = hand;
  const tracing = tool === "trace" || scaleFirst === "trace";
  const following = tool === "follow" || scaleFirst === "follow";
  return (
    <>
      <span ref={anchor} hidden />
      <WorkspaceToolbarSeparator />
      <WorkspaceToolSet label="Mesure à la main">
        {hand.canEdit ? (
          <>
            <WorkspaceToolButton label="Tracer une longueur" text="Tracer" shortcut={HAND_MEASURES_KEYS.trace} icon={<PenLine />}
              pressed={tracing} onClick={() => hand.setTool(tracing ? null : "trace")} />
            <WorkspaceToolButton label="Suivre un trait du plan" text="Suivre un trait" shortcut={HAND_MEASURES_KEYS.follow} icon={<Spline />}
              pressed={following} onClick={() => hand.setTool(following ? null : "follow")} />
          </>
        ) : null}
        <WorkspaceToolButton label="Mesures à la main" text="Mesures" icon={<Ruler />} expanded={hand.panel.open} controls={HAND_MEASURES_PANEL_ID}
          onClick={() => hand.panel.set(!hand.panel.open)} />
      </WorkspaceToolSet>
    </>
  );
}

/** What a tool on says now: how to go on, the strokes' reading, the stroke's value, what the tip is caught on. */
function instruction(hand: HandMeasuresContextValue) {
  const { tool, strokes, laid, follow } = hand;
  if (tool === "scale") return hand.scaleFirst ? SAY.scaleFirst : hand.scaleDraft.from ? SAY.scaleSecondPoint : SAY.scaleHelp;
  if (tool === "follow") {
    if (strokes.status === "reading" || strokes.status === "idle") return SAY.readingStrokes;
    if (strokes.status === "refused") return strokes.sentence;
    const shown = follow.shown;
    if (!shown) return SAY.followHelp;
    if (shown.reading) return "Lecture des traits de ce style…";
    const value = valueWords(follow.value);
    const what = shown.kind === "style" ? plural(shown.polylines.length, "trait de ce style", "traits de ce style")
      : shown.kind === "path" ? `Chemin entre les deux points${shown.paths > 1 ? ` (${shown.path + 1} sur ${shown.paths})` : ""}`
        : shown.kind === "axis" ? "Axe d’un tuyau à deux bords"
          : `Trait sélectionné${shown.candidates > 1 ? ` (${shown.candidate + 1} sur ${shown.candidates} sous ce point)` : ""}`;
    return `${what}${value ? ` · ${value}` : ""}${shown.kind === "style" ? "" : `. ${SAY.followSelected}`}`;
  }
  if (tool === "trace") {
    const value = valueWords(hand.draftValue);
    const caught = hand.caught ? ` · ${caughtWords(hand.caught.kind)}` : "";
    const reading = !hand.snap ? "" : strokes.status === "reading" ? ` · ${SAY.readingStrokes}`
      : strokes.status === "refused" && strokes.retry ? ` · ${strokes.sentence}` : "";
    return laid ? `${plural(laid, "point", "points")}${value ? ` · ${value}` : ""}${caught}${reading}` : `${SAY.traceHelp}${caught}${reading}`;
  }
  return null;
}

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/**
 * The stroke's controls beside the toolbar, for a pen or a finger without any key, kept in « Plan seul » with the
 * toolbar: « Terminer », « Annuler le dernier point », « Annuler le tracé »; for a run selected, « Prendre », « Trait
 * suivant », the axis or the face of a two-face pipe, « Autre chemin », « Tous les traits de ce style »; the scale first
 * on a page without one, « Tracer sans échelle » to decline it; and what the last command did, with its undo.
 */
export function HandMeasuresStrokeCard({ className }: { className?: string }) {
  const hand = useHandMeasures();
  if (!hand || hand.status !== "ready" || (!hand.tool && !hand.notice)) return null;
  const { tool, notice, laid, busy, follow } = hand;
  const says = instruction(hand);
  const shown = tool === "follow" ? follow.shown : null;
  const takeLabel = !shown ? "" : shown.kind === "style" ? `Prendre les ${shown.polylines.length} traits` : shown.kind === "path" ? "Prendre ce chemin"
    : "Prendre ce parcours";
  return (
    <div role="group" aria-label="Mesure à la main en cours" data-testid="mesures-main-trait" className={cn("flex-wrap", className)}>
      {says ? <p className="flex max-w-prose items-center gap-2 px-1 text-xs text-foreground" data-testid="mesures-main-consigne">
        {(hand.strokes.status === "reading" && (tool === "follow" || hand.snap)) || shown?.reading
          ? <Spinner aria-hidden="true" className="size-3" /> : null}
        {says}
      </p> : null}
      {tool === "scale" && hand.scaleFirst ? (
        <Button size="sm" variant="outline" className={touch} onClick={hand.declineScale}>
          {hand.scaleFirst === "trace" ? "Tracer sans échelle" : "Suivre sans échelle"}
        </Button>
      ) : null}
      {(tool === "trace" || tool === "follow") && hand.scaleOffer?.kind === "unknown" && !laid && !shown ? (
        <Button size="sm" variant="outline" className={touch} onClick={() => hand.setTool("scale")}>Poser l’échelle d’abord</Button>
      ) : null}
      {tool === "trace" ? (
        <>
          <Button size="sm" className={touch} disabled={busy || laid < 2} onClick={hand.finish}>Terminer</Button>
          <Button size="sm" variant="outline" className={touch} disabled={busy || !laid} onClick={hand.undoVertex}>
            Annuler le dernier point
          </Button>
          <Button size="sm" variant="ghost" className={touch} disabled={busy || !laid} onClick={hand.cancelStroke}>Annuler le tracé</Button>
        </>
      ) : null}
      {shown && !shown.reading ? (
        <>
          <Button size="sm" className={touch} disabled={busy || !shown.polylines.length} onClick={follow.take}>{takeLabel}</Button>
          {shown.kind !== "style" && shown.kind !== "path" && shown.candidates > 1 ? (
            <Button size="sm" variant="outline" className={touch} onClick={follow.nextCandidate}>Trait suivant</Button>
          ) : null}
          {shown.axis && shown.candidates > 0 && shown.kind !== "style" && shown.kind !== "path" ? (
            <Button size="sm" variant="outline" className={touch} onClick={follow.toggleAxis}>
              {shown.axis.taken ? "Prendre le bord" : "Prendre l’axe"}
            </Button>
          ) : null}
          {shown.kind === "path" && shown.paths > 1 ? <Button size="sm" variant="outline" className={touch} onClick={follow.nextPath}>Autre chemin</Button> : null}
          {shown.kind !== "style" && shown.candidates > 0 ? (
            <Button size="sm" variant="outline" className={touch} onClick={follow.sameStyle}>Tous les traits de ce style</Button>
          ) : null}
          {shown.kind === "style" || shown.kind === "path" ? (
            <Button size="sm" variant="ghost" className={touch} onClick={follow.back}>Revenir au trait</Button>
          ) : <Button size="sm" variant="ghost" className={touch} onClick={follow.clear}>Désélectionner</Button>}
        </>
      ) : null}
      {tool && hand.strokes.status === "refused" && hand.strokes.retry ? (
        <Button size="sm" variant="outline" className={touch} onClick={hand.retryStrokes}>Réessayer</Button>
      ) : null}
      {tool === "follow" && hand.strokes.status === "refused" ? (
        <Button size="sm" variant="outline" className={touch} onClick={() => hand.setTool("trace")}>Tracer une longueur</Button>
      ) : null}
      {tool ? <Button size="sm" variant="ghost" className={touch} onClick={() => hand.setTool(null)}>Quitter l’outil</Button> : null}
      {notice ? (
        <p className={cn("flex flex-wrap items-center gap-2 px-1 text-xs", notice.tone === "danger" ? "text-danger" : "text-foreground")}
          role={notice.tone === "danger" ? "alert" : "status"} data-testid="mesures-main-avis">
          <span>{notice.text}</span>
          {notice.undo?.length ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.undoNotice}>Annuler</Button> : null}
          {notice.restore ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.undoNotice}>Rétablir</Button> : null}
          {notice.retry ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.retry}>Réessayer</Button> : null}
          <Button size="sm" variant="ghost" className={touch} onClick={hand.dismissNotice}>Fermer</Button>
        </p>
      ) : null}
    </div>
  );
}
