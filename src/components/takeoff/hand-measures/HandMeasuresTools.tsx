"use client";

import { useEffect, useEffectEvent, useLayoutEffect, useRef, type ReactNode } from "react";
import { PaintBucket, PenLine, Ruler, Spline, SquarePen } from "lucide-react";

import { bridgeSummary } from "@/lib/takeoff/vectors/pipe-gaps";
import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { bareKeyMayDecide, WorkspaceRailWindow, WorkspaceToolbarSeparator, WorkspaceToolButton, WorkspaceToolSet } from "@/components/workspace";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { HAND_FILL_TAKEN_SENTENCES, HAND_MEASURE_GESTURES, HAND_MEASURE_MIN_POINTS, HAND_MEASURE_SENTENCES as SAY, HAND_MEASURE_WORDS,
  type HandGesture, type HandMeasure } from "@/lib/takeoff/plan-traces/hand-measures";
import type { DrawnSnapKind } from "@/lib/takeoff/plan-traces/drawn-snap";
import { TRACE_PICK_MEASURE_WORDS, TRACE_PICK_SENTENCES } from "@/lib/takeoff/plan-traces/trace-pick";
import { formatPlanTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { cn } from "@/lib/utils";

import { HAND_MEASURES_PANEL_ID, useHandMeasures, useHandMeasuresScope, useHandTip, type HandTip, type HandMeasuresContextValue } from "./handMeasuresContext";
import { useCaughtWords } from "./HandMeasuresLayer";
import { HandOverlapChoice } from "./HandMeasuresOverlap";
import { cardOffersScale, HandScaleChoice, HandScaleLengthForm, SavedTraceScales, scaleEntryAsked } from "./HandScaleParts";
import { HAND_STROKE_MENU_HINT, HandStrokeMenuContent } from "./HandStrokeMenu";

/**
 * Bare keys of the tools: free on the detail of a poste (the list's V E I Q F2 digits, the marks' R T D A N P, « Plan seul »'s
 * M, « Symboles identiques »'s S: following a stroke takes the U of « suivre », filling a zone the Z of « zone »; Ctrl/⌘ + Z
 * stays the undo of the last point).
 */
export const HAND_MEASURES_KEYS = { trace: "l", follow: "u", fill: "z" } as const satisfies Record<HandGesture, string>;

/**
 * A gesture's tool wherever it is offered (the toolbar, the start rail, the way in): its name, which follows the poste's
 * measure for tracing, its short word in the toolbar, its icon. Which gestures a poste has is its measure's
 * (hand.gestures): a gesture added there gets its tool by an entry here and a key above.
 */
export const HAND_GESTURE_TOOLS: Record<HandGesture, { label: (measure: HandMeasure) => string; text: string; icon: ReactNode }> = {
  trace: { label: (measure) => HAND_MEASURE_WORDS[measure].trace, text: "Tracer", icon: <PenLine aria-hidden="true" /> },
  follow: { label: () => "Suivre un trait du plan", text: "Suivre un trait", icon: <Spline aria-hidden="true" /> },
  fill: { label: () => "Remplir une zone", text: "Remplir", icon: <PaintBucket aria-hidden="true" /> },
};

type Translate = (value: string) => string;
const valueWords = (value: PlanTraceValue | null, uiText: Translate) => (value ? "refused" in value ? uiText("Sans échelle") : formatPlanTraceValue(value) : null);

export type HandMeasuresUnavailable = {
  /** Known measure of the poste when it is a metric length or m²; null when the unit does not support hand tracing. */
  measure: HandMeasure | null;
  /** Short French sentence explaining why tracing cannot currently be used. */
  reason: string;
  /**
   * Why « Tracer puis choisir » cannot be used: the reason without the poste's unit, which only the poste's own tools
   * depend on (tracePickUnavailableReason). Absent: the same as `reason`.
   */
  pick?: string;
};

/**
 * Why a member inside HandMeasuresScope cannot trace right now; returns `null` when tracing tools are available.
 */
export function handEditUnavailableReason(hand: Pick<HandMeasuresContextValue, "status" | "canEdit" | "readOnly" | "frozen" | "pointingBlocked">): string | null {
  if (hand.status === "refused") {
    return hand.readOnly ?? "Droits insuffisants : le tracé sur ce plan n'est pas autorisé.";
  }
  if (hand.status === "loading") {
    return "Chargement des tracés du plan…";
  }
  if (hand.status === "error") {
    return "Les tracés n'ont pas pu être lus : ouvrez « Mesures à la main » pour réessayer.";
  }
  if (hand.pointingBlocked) {
    return hand.pointingBlocked;
  }
  if (hand.frozen) {
    return "Ce métré a été envoyé en devis : les tracés sur le plan sont verrouillés.";
  }
  if (hand.readOnly) {
    return hand.readOnly;
  }
  if (!hand.canEdit) {
    return "Le tracé n'est pas disponible en modification.";
  }
  return null;
}

/**
 * The hand measures' commands in the plan's toolbar, one set read apart from the zoom, worded where the frame is wide
 * enough: the gestures of the poste's measure (« Tracer une longueur » and « Suivre un trait du plan », or
 * « Tracer une surface » and « Remplir une zone » on a poste in m²; pressed while on; L, U and Z from the work,
 * as bareKeyMayDecide allows), and « Mesures à la main », the disclosure of the panel. When tracing is unavailable or
 * read-only, the buttons stay rendered and dimmed (`aria-disabled="true"`) with the reason in their accessible name,
 * tooltip, and tap/press feedback (`onDisabledPress` or `hand.inform`). A right-click or a long press on a gesture's
 * tool, dimmed or not, opens the look of the tracés it lays (HandStrokeMenuContent).
 * `rail`: in the detail's start rail (from 64rem), the gestures' tools alone, as icons; the panel's disclosure is then
 * HandMeasuresWindowButton, in the end rail. The keys are bound by whichever of the two is shown.
 */
export function HandMeasuresToolbarTools({ rail = false, unavailable = null, onDisabledPress }: {
  rail?: boolean;
  unavailable?: HandMeasuresUnavailable | null;
  onDisabledPress?: (reason: string) => void;
} = {}) {
  // The scope whatever the poste's unit (« Tracer puis choisir »); `hand`, the poste's own measures where its unit is served.
  const scope = useHandMeasuresScope();
  const hand = useHandMeasures();
  // Names and words of the tools are props of the kit's parts: translated here, where the catalogue reads them.
  const { text: uiText } = useUiLanguage();
  const anchor = useRef<HTMLSpanElement>(null);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (!scope || scope.status !== "ready" || event.repeat) return;
    const root = anchor.current?.closest("[data-workspace]") ?? null;
    // The last point laid, by the undo every application has: never from a field, nor from outside the screen.
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z") {
      if (!scope.tool || !scope.laid || event.defaultPrevented || isItemDetailFieldTarget(event.target)
        || !(root && (event.target === document.body || root.contains(event.target as Node)))) return;
      event.preventDefault();
      scope.undoVertex();
      return;
    }
    if (event.shiftKey || !bareKeyMayDecide(event, root)) return;
    const key = event.key.toLowerCase();
    // A gesture the poste's measure does not have has no key either: the letter stays free.
    const tool = hand?.gestures.find((gesture) => HAND_MEASURES_KEYS[gesture] === key);
    if (hand && tool) {
      if (!hand.canEdit) return;
      event.preventDefault();
      hand.setTool(hand.tool === tool || hand.scaleFirst === tool ? null : tool);
    } else if (event.key === "Escape" && scope.tool && !scope.pick.picked) {
      // The window of a stroke finished takes its own Escape (« Effacer »).
      event.preventDefault();
      scope.escape();
    }
  });
  useLayoutEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);
  // « Tracer puis choisir », offered whatever the poste's unit: dimmed with its own reason, which never is the unit.
  const pickReason = scope ? scope.pick.unavailable : unavailable ? unavailable.pick ?? unavailable.reason : null;
  const pickOn = Boolean(scope && !pickReason && (scope.tool === "pick" || scope.scaleFirst === "pick"));
  const pickTool = scope || unavailable ? (
    <WorkspaceToolButton key="pick" label={pickReason ? `${uiText(TRACE_PICK_SENTENCES.tool)} - ${uiText(pickReason)}` : uiText(TRACE_PICK_SENTENCES.tool)}
      text={rail ? undefined : uiText("Tracer puis choisir")} disabled={Boolean(pickReason)} pressed={pickOn}
      onDisabledPress={pickReason ? () => (onDisabledPress ? onDisabledPress(uiText(pickReason)) : scope?.inform(pickReason)) : undefined}
      icon={<SquarePen aria-hidden="true" />} onClick={pickReason || !scope ? () => {} : () => scope.setTool(pickOn ? null : "pick")} />
  ) : null;
  // In the rail, the tools stand between two hidden marks, data-hand-tools and data-hand-tools-end: the button the card
  // stands beside is found between them (ItemDetailPlanToolbar).
  if (!hand) {
    if (!unavailable) return <><span ref={anchor} hidden data-hand-tools="" />{pickTool}<span hidden data-hand-tools-end="" /></>;
    const reason = uiText(unavailable.reason);
    const notify = () => onDisabledPress?.(reason);
    const measure = unavailable.measure;
    const fallbackTools = measure ? HAND_MEASURE_GESTURES[measure].map((gesture) => {
      const { label, text, icon } = HAND_GESTURE_TOOLS[gesture];
      return <WorkspaceToolButton key={gesture} label={`${uiText(label(measure))} - ${reason}`}
        text={rail ? undefined : uiText(text)} disabled onDisabledPress={notify}
        icon={icon} onClick={() => {}} />;
    }) : (
      <WorkspaceToolButton label={`${uiText("Tracer sur le plan")} - ${reason}`}
        text={rail ? undefined : uiText("Tracer")} disabled onDisabledPress={notify}
        icon={<PenLine aria-hidden="true" />} onClick={() => {}} />
    );
    if (rail) return <><span ref={anchor} hidden data-hand-tools="" />{fallbackTools}{pickTool}<span hidden data-hand-tools-end="" /></>;
    return (
      <>
        <span ref={anchor} hidden data-hand-tools="" />
        <WorkspaceToolbarSeparator />
        <WorkspaceToolSet label={uiText("Mesure à la main")}>
          {fallbackTools}
          {pickTool}
        </WorkspaceToolSet>
      </>
    );
  }
  const { tool, scaleFirst } = hand;
  const editReason = handEditUnavailableReason(hand);
  const tools = hand.gestures.map((gesture) => {
    const { label, text, icon } = HAND_GESTURE_TOOLS[gesture];
    const on = !editReason && (tool === gesture || scaleFirst === gesture);
    // Dimmed, it stays focusable (the toolbar's aria-disabled) with its tooltip: why is read in its name, and surfaced on tap/press.
    const refusal = editReason ?? (gesture === "fill" && !on ? hand.fill.refusal : null);
    const reason = refusal ? uiText(refusal) : null;
    const name = reason ? `${uiText(label(hand.measure))} - ${reason}` : uiText(label(hand.measure));
    return <WorkspaceToolButton key={gesture} label={name} text={rail ? undefined : uiText(text)} disabled={Boolean(reason)}
      onDisabledPress={reason ? () => (onDisabledPress ? onDisabledPress(reason) : hand.inform(reason)) : undefined}
      shortcut={reason ? undefined : HAND_MEASURES_KEYS[gesture]} icon={icon} pressed={on}
      onClick={reason ? () => {} : () => hand.setTool(on ? null : gesture)}
      contextMenu={<HandStrokeMenuContent gesture={gesture} tool={uiText(label(hand.measure))} />} description={uiText(HAND_STROKE_MENU_HINT)} />;
  });
  if (rail) return <><span ref={anchor} hidden data-hand-tools="" />{tools}{pickTool}<span hidden data-hand-tools-end="" /></>;
  return (
    <>
      <span ref={anchor} hidden data-hand-tools="" />
      <WorkspaceToolbarSeparator />
      <WorkspaceToolSet label={uiText("Mesure à la main")}>
        {tools}
        {pickTool}
        {hand.status !== "refused" ? (
          <WorkspaceToolButton label={uiText("Mesures à la main")} text={uiText("Mesures")} icon={HAND_MEASURES_WINDOW_ICON} expanded={hand.panel.open} controls={HAND_MEASURES_PANEL_ID}
            onClick={() => hand.panel.set(!hand.panel.open)} />
        ) : null}
      </WorkspaceToolSet>
    </>
  );
}

/** The icon of « Mesures à la main »: its buttons (toolbar, end rail) and its window's heading (HandMeasuresPanel). */
export const HAND_MEASURES_WINDOW_ICON = <Ruler />;

/** « Mesures à la main » in the detail's end rail: the button of the measures' window, where the toolbar offers it. */
export function HandMeasuresWindowButton() {
  const hand = useHandMeasures();
  const { text: uiText } = useUiLanguage();
  if (!hand || hand.status === "refused") return null;
  return <WorkspaceRailWindow label={uiText("Mesures à la main")} icon={HAND_MEASURES_WINDOW_ICON} open={hand.panel.open} controls={HAND_MEASURES_PANEL_ID}
    onToggle={() => hand.panel.set(!hand.panel.open)} />;
}

/**
 * What a tool on says now: how to go on, the strokes' reading, the stroke's value, what the tip is caught on. Each fact
 * is one message of its own (« 2 points », « Accroché à une extrémité »), joined by « · »: each translates whole.
 */
function instruction(hand: HandMeasuresContextValue, tip: HandTip, uiText: Translate, caughtWords: (kind: DrawnSnapKind) => string) {
  const { tool, strokes, laid, follow } = hand;
  const facts = (...parts: Array<string | null | false>) => parts.filter(Boolean).join(" - ");
  // The fixed sentences (the tool's, the strokes' refusal) are kept in French as values: translated here, where shown.
  if (tool === "scale") return facts(hand.scaleDraft.view?.title ?? null, uiText(hand.scaleFirst ? SAY.scaleFirst : hand.scaleDraft.from ? SAY.scaleSecondPoint : SAY.scaleHelp));
  if (tool === "follow") {
    if (strokes.status === "reading" || strokes.status === "idle") return uiText(SAY.readingStrokes);
    if (strokes.status === "refused") return uiText(strokes.sentence);
    const shown = follow.shown;
    if (!shown) return uiText(SAY.followHelp);
    if (shown.reading) return uiText(shown.kind === "style" ? "Lecture des traits de ce style…" : "Recherche du chemin…");
    if (!shown.polylines.length && shown.exceptions.length) return uiText("Sélection hors mesure");
    const counted = { index: shown.candidate + 1, count: shown.candidates };
    const what = shown.kind === "style" ? uiFill(shown.polylines.length > 1 ? uiText("{count} traits de ce style") : uiText("{count} trait de ce style"),
      { count: shown.polylines.length })
      : shown.kind === "path" ? (shown.paths > 1 ? uiFill(uiText("Chemin entre les deux points ({index} sur {count})"),
        { index: shown.path + 1, count: shown.paths }) : uiText("Chemin entre les deux points"))
        : shown.kind === "axis" ? uiText("Axe d'un tuyau à deux bords")
          : shown.candidates > 1 ? uiFill(uiText("Trait sélectionné ({index} sur {count} sous ce point)"), counted) : uiText("Trait sélectionné");
    // A short state: how to go on is said by the way in (HandMeasuresStart) and to assistive tech, the card keeps one row.
    return facts(what, valueWords(follow.value, uiText), shown.joins.length > 0
      && `${uiText("Raccords déduits à vérifier")} - ${bridgeSummary(shown.joins)}`);
  }
  if (tool === "fill") {
    if (strokes.status === "reading" || strokes.status === "idle") return uiText(SAY.readingStrokes);
    if (strokes.status === "refused") return uiText(hand.fill.refusal ?? SAY.fillStrokesFailed);
    if (!hand.fill.shown) return uiText(SAY.fillHelp);
    // A page without a tracé yet has no scale read: its value comes with the zone's own command.
    return facts(uiText(SAY.fillFound), valueWords(hand.fill.value, uiText) ?? uiText(SAY.fillValueLater),
      hand.fill.taken && uiText(HAND_FILL_TAKEN_SENTENCES[hand.fill.taken]));
  }
  if (tool === "pick" || tool === "trace") {
    if (tool === "pick" && hand.pick.picked) return uiText("Tracé terminé : choisissez quoi en faire.");
    const caught = tip.caught ? caughtWords(tip.caught.kind) : null;
    const reading = tool === "trace" && hand.snap && (strokes.status === "reading" ? uiText(SAY.readingStrokes)
      : strokes.status === "refused" && strokes.retry ? uiText(strokes.sentence) : null);
    if (!laid) return facts(uiText(tool === "pick" ? TRACE_PICK_SENTENCES.help : HAND_MEASURE_WORDS[hand.measure].traceHelp), caught, reading);
    const points = uiFill(laid > 1 ? uiText("{count} points") : uiText("{count} point"), { count: laid });
    return facts(points, valueWords(tip.draftValue, uiText), caught, reading);
  }
  return null;
}

function StrokeInstruction({ hand }: { hand: HandMeasuresContextValue }) {
  const { text: uiText } = useUiLanguage();
  const says = instruction(hand, useHandTip(), uiText, useCaughtWords());
  return says ? (
    <p className="flex min-w-0 items-center gap-2 px-1 text-xs text-pretty text-foreground" data-testid="mesures-main-consigne">
      {(hand.strokes.status === "reading" && (hand.tool === "follow" || hand.tool === "fill" || hand.snap)) || (hand.tool === "follow" && hand.follow.shown?.reading)
        ? <Spinner aria-hidden="true" className="size-3" /> : null}
      {says}
    </p>
  ) : null;
}

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/**
 * The stroke's controls beside the toolbar, for a pen or a finger without any key, kept in « Plan seul » with the
 * toolbar: « Terminer », « Annuler le dernier point », « Annuler le tracé »; for a run selected, « Prendre », « Trait
 * suivant », the axis or the face of a two-face pipe, « Autre chemin », « Tous les traits de ce style »; for a zone found,
 * what to check on the plan, « Enregistrer la zone » and « Annuler »; the scale first on a page without one, « Tracer
 * sans échelle » to decline it or the title block's ratio in one gesture; once both ends of a dimension are pointed,
 * its real length typed here; and what the last command did, with its undo (a tracé saved without a value offers the
 * page's scale beside it), or the outline traced by hand offered where a zone is not found.
 */
export function HandMeasuresStrokeCard({ className }: { className?: string }) {
  const hand = useHandMeasuresScope();
  const { text: uiText } = useUiLanguage();
  // The real length of a dimension pointed is typed here, where the member works, rather than in the panel.
  const hostScaleEntry = hand?.hostScaleEntry;
  useEffect(() => hostScaleEntry?.(), [hostScaleEntry]);
  const entry = Boolean(hand && scaleEntryAsked(hand));
  if (!hand || hand.status !== "ready" || (!hand.tool && !hand.notice && !entry && !hand.overlap && !hand.pick.erased)) return null;
  const { tool, notice, laid, busy, follow } = hand;
  const shown = tool === "follow" ? follow.shown : null;
  const zone = tool === "fill" ? hand.fill.shown : null;
  const traceWord = uiText(HAND_MEASURE_WORDS[hand.measure].trace);
  const takeLabel = !shown ? "" : shown.kind === "style" ? (shown.polylines.length > 1
    ? uiFill(uiText("Prendre les {count} traits"), { count: shown.polylines.length }) : uiText("Prendre ce trait"))
    : shown.kind === "path" ? uiText("Prendre ce chemin") : uiText("Prendre ce parcours");
  return (
    <div role="group" aria-label="Mesure à la main en cours" data-testid="mesures-main-trait" className={cn("flex-wrap", className)}>
      <StrokeInstruction hand={hand} />
      {tool === "scale" && hand.scaleFirst ? (
        <>
          <HandScaleChoice hand={hand} point={false} size="sm" />
          {/* « Tracer puis choisir » never traces without a scale: its tracé is retained by what it measures. */}
          {hand.scaleFirst !== "pick" ? <Button size="sm" variant="outline" className={touch} onClick={hand.declineScale}>
            {hand.scaleFirst === "trace" ? "Tracer sans échelle" : hand.scaleFirst === "fill" ? "Remplir sans échelle" : "Suivre sans échelle"}
          </Button> : null}
        </>
      ) : null}
      {entry ? <HandScaleLengthForm hand={hand} className="basis-full px-1" /> : null}
      {/* A zone shown keeps it: on a page without tracé its surface is read only once saved, or once the scale is posed. */}
      {(tool === "trace" || tool === "pick" || tool === "follow" || tool === "fill") && hand.scaleOffer?.kind === "unknown" && !laid && !shown ? (
        <Button size="sm" variant="outline" className={touch} onClick={() => hand.setTool("scale")}>Poser l&apos;échelle d&apos;abord</Button>
      ) : null}
      {tool === "trace" ? (
        <>
          <Button size="sm" className={touch} disabled={busy || laid < HAND_MEASURE_MIN_POINTS[hand.measure]} onClick={hand.finish}>Terminer</Button>
          <Button size="sm" variant="outline" className={touch} disabled={busy || !laid} onClick={hand.undoVertex}>
            Annuler le dernier point
          </Button>
          <Button size="sm" variant="ghost" className={touch} disabled={busy || !laid} onClick={hand.cancelStroke}>Annuler le tracé</Button>
        </>
      ) : null}
      {/* The stroke to choose for: its measure before the first point, then the gestures of « Tracer »; once finished,
          the window decides (TracePickWindow) and the card only says so. */}
      {tool === "pick" && !hand.pick.picked ? (
        <>
          <div role="group" aria-label={uiText("Mesure tracée")} className="flex items-center gap-1">
            {(["length", "surface"] as const).map((measure) => (
              <Button key={measure} size="sm" variant={hand.pick.measure === measure ? "outline" : "ghost"} className={touch}
                aria-pressed={hand.pick.measure === measure} disabled={busy || Boolean(laid)} onClick={() => hand.pick.setMeasure(measure)}>
                {uiText(TRACE_PICK_MEASURE_WORDS[measure].name)}
              </Button>
            ))}
          </div>
          <Button size="sm" className={touch} disabled={busy || laid < HAND_MEASURE_MIN_POINTS[hand.pick.measure]} onClick={hand.finish}>Terminer</Button>
          <Button size="sm" variant="outline" className={touch} disabled={busy || !laid} onClick={hand.undoVertex}>
            Annuler le dernier point
          </Button>
          <Button size="sm" variant="ghost" className={touch} disabled={busy || !laid} onClick={hand.cancelStroke}>Annuler le tracé</Button>
        </>
      ) : null}
      {hand.pick.erased ? (
        <p role="status" className="flex flex-wrap items-center gap-2 px-1 text-xs text-foreground" data-testid="tracer-choisir-efface">
          <span>{uiText(TRACE_PICK_SENTENCES.erased)}</span>
          <Button size="sm" variant="outline" className={touch} onClick={hand.pick.restore}>Rétablir</Button>
        </p>
      ) : null}
      {shown && !shown.reading && follow.room && (shown.polylines.length > follow.room.traces
        || shown.polylines.reduce((sum, points) => sum + points.length, 0) > follow.room.points) ? (
        <p role="status" className="px-1 text-xs text-warning" data-testid="mesures-main-place">
          Cette page n&apos;a plus la place pour toute cette sélection : la prise s&apos;arrêtera avant la fin.
        </p>
      ) : null}
      {shown?.reading && shown.kind !== "style" ? (
        <Button size="sm" variant="ghost" className={touch} onClick={follow.clear}>Annuler</Button>
      ) : null}
      {shown && !shown.reading ? (
        <>
          {shown.partialReview && <p className="basis-full text-xs text-warning">Vérifiez les légendes et cotations. Leur détection est incomplète.</p>}
          {follow.note && <p role="status" className="basis-full text-xs text-warning">{follow.note}</p>}
          {shown.exceptions.length > 0 && (
            <div className="max-h-32 basis-full overflow-auto" aria-label="Éléments hors mesure" role="group">
              {shown.exceptions.map(({ points, reason, included, toggle }, i) => (
                <div key={i} className="flex flex-wrap items-center gap-1 text-xs">
                  <span>{uiText(reason)} - {valueWords(follow.measure(points), uiText) ?? "-"} - {included ? "Inclus" : "Hors total"}</span>
                  <Button size="sm" variant="ghost" className={touch} onClick={() => follow.inspect(points)}>Voir</Button>
                  <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={toggle}>
                    {included ? "Exclure" : "Réintégrer"}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <Button size="sm" className={touch} disabled={busy || !shown.polylines.length} onClick={follow.take}>{takeLabel}</Button>
          {shown.kind !== "style" && shown.kind !== "path" && shown.candidates > 1 ? (
            <Button size="sm" variant="outline" className={touch} onClick={follow.nextCandidate}>Trait suivant</Button>
          ) : null}
          {shown.axis && shown.candidates > 0 && shown.kind !== "style" && shown.kind !== "path" ? (
            <Button size="sm" variant="outline" className={touch} onClick={follow.toggleAxis}>
              {shown.axis.taken ? "Prendre le bord" : "Prendre l'axe"}
            </Button>
          ) : null}
          {shown.kind === "path" && shown.paths > 1 ? <Button size="sm" variant="outline" className={touch} onClick={follow.nextPath}>Autre chemin</Button> : null}
          {/* Not from a pipe's axis: its pen is a face's, and every face taken would count the pipe twice. */}
          {shown.kind !== "style" && shown.kind !== "axis" && shown.candidates > 0 ? (
            <Button size="sm" variant="outline" className={touch} onClick={follow.sameStyle}>Tous les traits de ce style</Button>
          ) : null}
          {shown.kind === "style" || shown.kind === "path" ? (
            <Button size="sm" variant="ghost" className={touch} onClick={follow.back}>Revenir au trait</Button>
          ) : <Button size="sm" variant="ghost" className={touch} onClick={follow.clear}>Désélectionner</Button>}
        </>
      ) : null}
      {zone ? (
        <>
          {/* The zone is checked by eye before it is kept: a room open by a door leaks into the next closed zone. One
              that may not be saved (already measured) has nothing to check: the card says why instead. */}
          {hand.fill.taken === null
            ? <p className="px-1 text-xs text-pretty text-warning" data-testid="mesures-main-zone-verifier">{uiText(SAY.fillCheck)}</p> : null}
          <Button size="sm" className={touch} disabled={busy || hand.fill.taken !== null} onClick={hand.fill.confirm}>Enregistrer la zone</Button>
          <Button size="sm" variant="ghost" className={touch} disabled={busy} onClick={hand.fill.clear}>Annuler</Button>
        </>
      ) : null}
      {/* What is about to be kept overlaps a tracé already kept on the page: the member decides, the plan shows where. */}
      {hand.overlap ? <HandOverlapChoice key={hand.overlap.serial} overlap={hand.overlap} busy={busy} /> : null}
      {tool && hand.strokes.status === "refused" && hand.strokes.retry ? (
        <Button size="sm" variant="outline" className={touch} onClick={hand.retryStrokes}>Réessayer</Button>
      ) : null}
      {(tool === "follow" || tool === "fill") && hand.strokes.status === "refused" && !notice?.manual ? (
        <Button size="sm" variant="outline" className={touch} onClick={() => hand.setTool("trace")}>{traceWord}</Button>
      ) : null}
      {/* As Escape does: a stroke, a selection or a zone in progress is cancelled first (its own control), then the tool is
          left (here, or by its pressed tool in the toolbar). The card keeps one row the while. */}
      {tool && !laid && !shown && !zone && !(tool === "scale" && hand.scaleDraft.from) && !(tool === "pick" && hand.pick.picked) ? (
        <Button size="sm" variant="ghost" className={touch} onClick={() => hand.setTool(null)}>Quitter l&apos;outil</Button>
      ) : null}
      {notice ? (
        <p className={cn("flex flex-wrap items-center gap-2 px-1 text-xs", notice.tone === "danger" ? "text-danger" : "text-foreground")}
          role={notice.tone === "danger" ? "alert" : "status"} data-testid="mesures-main-avis">
          <span>{uiText(notice.text)}</span>
          {notice.scale ? <SavedTraceScales hand={hand} /> : null}
          {notice.undo?.length ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.undoNotice}>Annuler</Button> : null}
          {notice.restore ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.undoNotice}>Rétablir</Button> : null}
          {notice.retry ? <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={hand.retry}>Réessayer</Button> : null}
          {notice.manual && hand.canEdit ? (
            <Button size="sm" variant="outline" className={touch} onClick={() => { hand.dismissNotice(); hand.setTool("trace"); }}>{traceWord}</Button>
          ) : null}
          <Button size="sm" variant="ghost" className={touch} onClick={hand.dismissNotice}>Fermer</Button>
        </p>
      ) : null}
      {/* A tracé or a take saved without a value: the page's scale, where a scale is to be posed and may be. */}
      {notice?.scale && cardOffersScale(hand) ? <HandScaleChoice hand={hand} point size="sm" className="px-1" /> : null}
    </div>
  );
}
