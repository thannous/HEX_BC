"use client";

import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { PenLine, Ruler, Spline } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { bareKeyMayDecide, WorkspaceToolbarSeparator, WorkspaceToolButton } from "@/components/workspace";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { plural } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

import { HAND_MEASURES_PANEL_ID, useHandMeasures, type HandMeasuresContextValue } from "./handMeasuresContext";

/** Bare keys of the tools: free on the detail of a poste (the list's V E I F2 digits, the marks' R T D A N P, « Plan seul »'s M). */
export const HAND_MEASURES_KEYS = { trace: "l", follow: "s" } as const;

/**
 * The hand measures' commands in the plan's toolbar, after the marks': « Tracer une longueur » and « Suivre un trait du
 * plan » for a member who may draw (pressed while on; L and S from the work, as bareKeyMayDecide allows), and « Mesures
 * à la main », the disclosure of the panel. Escape, from the work, cancels the stroke in progress, then leaves the tool.
 */
export function HandMeasuresToolbarTools() {
  const hand = useHandMeasures();
  const anchor = useRef<HTMLSpanElement>(null);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!hand || hand.status !== "ready" || event.repeat || event.shiftKey) return;
    const root = anchor.current?.closest("[data-workspace]") ?? null;
    if (!bareKeyMayDecide(event, root)) return;
    const key = event.key.toLowerCase();
    if (key === HAND_MEASURES_KEYS.trace || key === HAND_MEASURES_KEYS.follow) {
      if (!hand.canEdit) return;
      event.preventDefault();
      const tool = key === HAND_MEASURES_KEYS.trace ? "trace" : "follow";
      hand.setTool(hand.tool === tool ? null : tool);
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
  const { tool } = hand;
  return (
    <>
      <span ref={anchor} hidden />
      <WorkspaceToolbarSeparator />
      {hand.canEdit ? (
        <>
          <WorkspaceToolButton label="Tracer une longueur" shortcut={HAND_MEASURES_KEYS.trace} icon={<PenLine />} pressed={tool === "trace"}
            onClick={() => hand.setTool(tool === "trace" ? null : "trace")} />
          <WorkspaceToolButton label="Suivre un trait du plan" shortcut={HAND_MEASURES_KEYS.follow} icon={<Spline />}
            pressed={tool === "follow"} onClick={() => hand.setTool(tool === "follow" ? null : "follow")} />
        </>
      ) : null}
      <WorkspaceToolButton label="Mesures à la main" icon={<Ruler />} expanded={hand.panel.open} controls={HAND_MEASURES_PANEL_ID}
        onClick={() => hand.panel.set(!hand.panel.open)} />
    </>
  );
}

/** What a tool on says now: how to go on, the strokes' reading, the stroke's value. */
function instruction(hand: HandMeasuresContextValue) {
  const { tool, strokes, laid } = hand;
  if (tool === "follow") {
    if (strokes.status === "reading" || strokes.status === "idle") return SAY.readingStrokes;
    if (strokes.status === "refused") return strokes.sentence;
    return SAY.followHelp;
  }
  if (tool === "scale") return hand.scaleDraft.from ? SAY.scaleSecondPoint : SAY.scaleHelp;
  if (tool === "trace") {
    const value = hand.draftValue ? ` · ${"refused" in hand.draftValue ? "Sans échelle" : formatPlanTraceValue(hand.draftValue)}` : "";
    const reading = !hand.snap ? "" : strokes.status === "reading" ? ` · ${SAY.readingStrokes}`
      : strokes.status === "refused" && strokes.retry ? ` · ${strokes.sentence}` : "";
    return laid ? `${plural(laid, "point", "points")}${value}${reading}` : `${SAY.traceHelp}${reading}`;
  }
  return null;
}

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/**
 * The stroke's controls beside the toolbar, for a pen or a finger without any key, kept in « Plan seul » with the
 * toolbar: « Terminer », « Retirer le dernier point », « Annuler le tracé », the way back to tracing when no stroke can be
 * followed, and what the last command did (« Parcours ajouté · 12,40 m » and its « Annuler », « Réessayer »).
 */
export function HandMeasuresStrokeCard({ className }: { className?: string }) {
  const hand = useHandMeasures();
  if (!hand || hand.status !== "ready" || (!hand.tool && !hand.notice)) return null;
  const { tool, notice, laid, busy } = hand;
  const says = instruction(hand);
  return (
    <div role="group" aria-label="Mesure à la main en cours" data-testid="mesures-main-trait" className={cn("flex-wrap", className)}>
      {says ? <p className="flex items-center gap-2 px-1 text-xs text-foreground" data-testid="mesures-main-consigne">
        {hand.strokes.status === "reading" && (tool === "follow" || hand.snap) ? <Spinner aria-hidden="true" className="size-3" /> : null}
        {says}
      </p> : null}
      {tool === "trace" ? (
        <>
          <Button size="sm" className={touch} disabled={busy || laid < 2} onClick={hand.finish}>Terminer</Button>
          <Button size="sm" variant="outline" className={touch} disabled={busy || !laid} onClick={hand.undoVertex}>
            Retirer le dernier point
          </Button>
          <Button size="sm" variant="ghost" className={touch} disabled={busy || !laid} onClick={hand.cancelStroke}>Annuler le tracé</Button>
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
          {notice.undo ? <Button size="sm" variant="outline" className={touch} disabled={busy}
            onClick={() => { hand.remove(notice.undo!); hand.dismissNotice(); }}>Annuler</Button> : null}
          {notice.retry ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.retry}>Réessayer</Button> : null}
          <Button size="sm" variant="ghost" className={touch} onClick={hand.dismissNotice}>Fermer</Button>
        </p>
      ) : null}
    </div>
  );
}
