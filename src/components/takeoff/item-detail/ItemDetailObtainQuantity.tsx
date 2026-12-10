"use client";

import { ArrowUpDown, Keyboard, MapPinPlus } from "lucide-react";
import { useId, type ReactNode } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import type { CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { useHandMeasures, type HandMeasuresContextValue } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { HAND_GESTURE_TOOLS, HAND_MEASURES_KEYS } from "@/components/takeoff/hand-measures/HandMeasuresTools";
import { handRetainState, type HandRetainState } from "@/components/takeoff/hand-measures/handRetainState";
import { HAND_STROKE_MENU_HINT, HandStrokeMenuContent } from "@/components/takeoff/hand-measures/HandStrokeMenu";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContextTrigger } from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { entryMismatchSentence, formatHandFigure, formatHandQuantity, HAND_MEASURE_SENTENCES as SAY, quantityInUnit, type HandGesture }
  from "@/lib/takeoff/plan-traces/hand-measures";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { cn } from "@/lib/utils";

/**
 * How the « Poste » window gets a quantity for a poste its plan gives none of (the compact window, 2026-12-10): the
 * tools that measure or count it on the plan, with the entry, in one row of short buttons; once tracés of the poste lie
 * on this plan, their total for the figure, their list, and « Retenir » for the window's foot (the measures' panel's own
 * rule, handRetainState). Once a quantity is retained, the list alone stays, with whether the entry still says what the
 * tracés total. Each tool shows only where this member may use it here (its scope says so); the plan's toolbar and the
 * keys only go faster.
 */

const touch = "pointer-coarse:h-11";

/** One tracé of the poste on this plan, as the window lists it. */
export type PosteTrace = { id: string; number: number; page: number; value: string };

export type PosteObtain = {
  /** The hand measures, when this member may trace here now. */
  hand: HandMeasuresContextValue | null;
  /** The poste's counted marks, when this member may add some here now (a count poste). */
  marks: CountMarksContextValue | null;
  /** What « Retenir » offers on the poste's tracés of this plan. */
  retain: HandRetainState;
  /** Their total in the poste's unit (« 12,40 » and « ml »), once read; null without tracés. */
  traced: { value: string; unit: string } | null;
  traces: PosteTrace[];
};

// The poste's tracés of its own measure: a length on a poste in m² is shown by the measures' panel, never counted.
const ownTraces = (hand: HandMeasuresContextValue | null) => (hand?.view?.pages ?? []).flatMap((page) => page.traces
  .filter((trace) => trace.itemId === hand?.itemId && trace.kind === hand.measure)
  .map((trace) => ({ id: trace.id, page: page.page, value: trace.value })));

/** How many tracés of its own measure the poste has on this plan. */
export const posteOwnTraceCount = (hand: HandMeasuresContextValue | null) => ownTraces(hand).length;

export function usePosteObtain(unit: string | null | undefined): PosteObtain {
  const hand = useHandMeasures();
  const marks = useCountMarks();
  const usable = hand?.status === "ready" && hand.canEdit ? hand : null;
  const counting = isTakeoffCountUnit(unit) && marks?.status === "ready" && marks.canEdit ? marks : null;
  const own = ownTraces(hand);
  const sum = hand?.total && !("refused" in hand.total) ? hand.total : null;
  const quantity = sum && hand ? quantityInUnit(sum.total, hand.unit) : null;
  return {
    hand: usable, marks: counting,
    retain: hand && own.length ? handRetainState(hand) : { kind: "none" },
    traced: own.length && quantity !== null && hand ? { value: formatHandFigure(quantity), unit: hand.unit.trim() } : null,
    traces: own.map((trace, index) => ({ id: trace.id, number: index + 1, page: trace.page,
      value: "refused" in trace.value ? "Sans échelle" : formatPlanTraceValue(trace.value) })),
  };
}

/** The short word of a gesture's button in the window: the tool's full name and how to use it are in its tooltip. */
const SHORT_WORDS = { trace: "Tracer", follow: "Suivre", fill: "Remplir" } as const;

/**
 * « Obtenir la quantité »: Tracer (L), Suivre (U) on a length poste, Compter (N) on a count poste, and Saisir (Q, or F2)
 * wherever an entry is offered, then « Liaisons verticales » (no key) where the affaire's rubric may add a part to the
 * poste, on the tool's own rule (PosteVerticalLinks): one row of compact buttons, its icon, short word and key each,
 * wrapping rather than leaving a tool out. Each one's full name is its accessible name; its tooltip says it again with
 * how to use it (« Touchez le plan point par point… »). Why a tool cannot be used here (« Remplir » on this page, a mark
 * on a plan that no longer matches) is said under the row, as text a finger reads too, and describes the tool. A
 * right-click or a long press on a hand gesture opens the look of the tracés it lays, as on the plan's toolbar
 * (HandStrokeMenuContent).
 */
export function PosteObtainTools({ obtain, onEnter, onVerticalLinks = null }: { obtain: PosteObtain; onEnter: (() => void) | null;
  onVerticalLinks?: (() => void) | null }) {
  const headingId = useId();
  const reasonId = useId();
  const { marks } = obtain;
  // While the measures' panel is open, its own way in names the hand gestures: they are not said twice.
  const hand = obtain.hand?.panel.open ? null : obtain.hand;
  const adding = marks?.mode.kind === "add";
  // Each says its whole gesture (« Tracer une longueur »), its short visible label included, as the toolbar names it.
  // « Remplir une zone » on a page whose strokes cannot be read: dimmed, still focusable, its reason said under the row.
  const fillRefusal = hand?.gestures.includes("fill") && hand.tool !== "fill" ? hand.fill.refusal : null;
  const tools: Array<{ key: string; label: string; name: string; shortcut?: string; icon: ReactNode; pressed?: boolean; disabled?: boolean;
    refused?: string | null; opens?: true; how?: true; gesture?: HandGesture; onClick: () => void }> = [
    // The gestures of the poste's measure (« Tracer une longueur » and « Suivre un trait du plan », or « Tracer une
    // surface » and « Remplir une zone » on a poste in m²), named as the toolbar names them.
    ...(hand ? hand.gestures.map((gesture) => ({ key: gesture, label: SHORT_WORDS[gesture],
      name: HAND_GESTURE_TOOLS[gesture].label(hand.measure), shortcut: HAND_MEASURES_KEYS[gesture].toUpperCase(), icon: HAND_GESTURE_TOOLS[gesture].icon,
      pressed: hand.tool === gesture, disabled: gesture === "fill" && Boolean(fillRefusal), refused: gesture === "fill" ? fillRefusal : null,
      how: true as const, gesture, onClick: () => hand.setTool(hand.tool === gesture ? null : gesture) })) : []),
    ...(marks ? [{ key: "count", label: "Compter", name: "Ajouter un repère", shortcut: "N", icon: <MapPinPlus />, pressed: adding, how: true as const,
      // Why a mark cannot be placed here is said under the row: the button stays focusable, described by it.
      disabled: Boolean(marks.pointingBlocked) || !marks.planFrame, refused: marks.pointingBlocked, onClick: () => (adding ? marks.cancelMode() : marks.startAdd()) }] : []),
    ...(onEnter ? [{ key: "enter", label: "Saisir", name: "Saisir une quantité", shortcut: "Q", icon: <Keyboard />, opens: true as const, onClick: onEnter }] : []),
    ...(onVerticalLinks ? [{ key: "vertical", label: "Liaisons verticales", name: "Ajouter les liaisons verticales",
      icon: <ArrowUpDown />, opens: true as const, onClick: onVerticalLinks }] : []),
  ];
  if (!tools.length) return null;
  const how = hand ? hand.measure === "surface" ? fillRefusal ? "Touchez le plan point par point autour de la surface."
    : "Touchez le plan point par point autour de la surface, ou l’intérieur d’une pièce fermée pour la remplir."
    : "Touchez le plan point par point, ou un trait dessiné."
    : marks ? "Touchez le plan à chaque élément à compter ; chaque repère compte une unité." : null;
  // Each refusal once, in the row's order: the tools it refuses point to it.
  const reasons = [...new Set(tools.flatMap((tool) => (tool.refused ? [tool.refused] : [])))];
  const reasonOf = (refused: string) => `${reasonId}-${reasons.indexOf(refused)}`;
  return (
    <section aria-labelledby={headingId} data-testid="poste-obtenir">
      <h3 id={headingId} className="sr-only">Obtenir la quantité</h3>
      <div className="flex flex-wrap gap-2">
        {tools.map((tool) => {
          const button = (
            <Button size="sm" variant="outline" className="grow gap-1 px-2 pointer-coarse:h-11 aria-pressed:bg-secondary"
              aria-label={tool.name} aria-keyshortcuts={tool.shortcut}
              aria-pressed={tool.opens ? undefined : Boolean(tool.pressed)} disabled={tool.disabled}
              aria-describedby={tool.refused ? reasonOf(tool.refused) : undefined}
              aria-description={tool.gesture ? HAND_STROKE_MENU_HINT : undefined}
              focusableWhenDisabled={Boolean(tool.refused)} onClick={tool.onClick} />
          );
          const shown = (
            <Tooltip key={tool.key}>
              <TooltipTrigger render={tool.gesture ? <DropdownMenuContextTrigger render={button} /> : button}>
                <span aria-hidden="true" className="flex shrink-0 items-center">{tool.icon}</span>
                <span aria-hidden="true" className="whitespace-nowrap">{tool.label}</span>
                {tool.shortcut ? <kbd aria-hidden="true" className="font-mono text-micro font-normal opacity-70">{tool.shortcut}</kbd> : null}
              </TooltipTrigger>
              <TooltipContent className="flex-col items-start gap-1">
                <span className="font-semibold">{tool.name}{tool.shortcut ? ` (${tool.shortcut})` : ""}</span>
                {how && tool.how ? <span className="font-normal">{how}</span> : null}
              </TooltipContent>
            </Tooltip>
          );
          if (!tool.gesture) return shown;
          return (
            <DropdownMenu key={tool.key}>
              {shown}
              <HandStrokeMenuContent gesture={tool.gesture} tool={tool.name} />
            </DropdownMenu>
          );
        })}
      </div>
      {reasons.map((reason) => <p key={reason} id={reasonOf(reason)} className="mt-1 text-xs text-muted-foreground" data-testid="poste-obtenir-refus">{reason}</p>)}
    </section>
  );
}

/**
 * The poste's tracés on this plan, like the board's runs: number, page and length; a touch shows it on the plan.
 * `children`: what follows the list in its section (PosteEntryCheck once the quantity is retained).
 */
export function PosteTraces({ obtain, children = null }: { obtain: PosteObtain; children?: ReactNode }) {
  const hand = useHandMeasures();
  const headingId = useId();
  if (!hand || !obtain.traces.length) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1" data-testid="poste-traces">
      <h3 id={headingId} className="typo-meta">Tracés · {obtain.traces.length}</h3>
      <ul className="flex flex-col">
        {obtain.traces.map((trace) => (
          <li key={trace.id}>
            <Button size="sm" variant="ghost" aria-pressed={hand.selectedId === trace.id}
              aria-label={`Tracé ${trace.number}, page ${trace.page} : ${trace.value}`}
              className="-mx-2 w-[calc(100%+1rem)] justify-start gap-2 px-2 font-normal pointer-coarse:h-11 aria-pressed:bg-secondary"
              onClick={() => (trace.page === hand.page ? hand.select(hand.selectedId === trace.id ? null : trace.id) : hand.showPage(trace.page))}>
              <span className="typo-data w-8 text-start text-muted-foreground">{trace.number}</span>
              <span className="min-w-0 flex-1 text-start text-foreground-secondary">Page {trace.page}</span>
              <span className="typo-data">{trace.value}</span>
            </Button>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}

/**
 * Under the tracés of a poste whose quantity is retained, for the estimator who comes back to it: whether its entry on
 * this plan still says what they total, quietly when it does; when they changed since, the measures' panel's sentence and
 * « Remplacer la saisie par … » (PosteRetainAction, the same rule). Without an entry here (a quantity retained otherwise)
 * or with nothing to retain (a plan sent), nothing: the window does not offer a second quantity.
 */
export function PosteEntryCheck({ obtain }: { obtain: PosteObtain }) {
  const state = obtain.retain;
  if (state.kind !== "offer" || !state.entry) return null;
  if (state.agrees) return <p className="text-xs text-success" data-testid="poste-retenir">{SAY.entryMatches}</p>;
  return <PosteRetainAction obtain={obtain} primary={false} />;
}

/**
 * « Retenir 12,40 ml » at the window's foot, or the sentence that says why the tracés cannot be retained here: it opens
 * the entry prefilled (this plan, « Calcul documenté », the tool's note), confirmed like any entry.
 */
export function PosteRetainAction({ obtain, primary }: { obtain: PosteObtain; primary: boolean }) {
  const state = obtain.retain;
  if (state.kind === "none") return null;
  if (state.kind !== "offer") return <p className="text-xs text-foreground-secondary" data-testid="poste-retenir">{state.sentence}</p>;
  const { entry, agrees, shown } = state;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1" data-testid="poste-retenir">
      {entry && !agrees ? <p role="status" className="text-xs text-warning">
        {entryMismatchSentence(formatHandQuantity(entry.quantity, entry.unit), shown)}</p> : null}
      {entry && agrees ? <p className="text-xs text-success">{SAY.entryMatches}</p> : null}
      {state.affaireEntry ? <p className="text-xs text-foreground-secondary">{SAY.affaireEntry}</p> : null}
      {state.refusal ? <p className="text-xs text-foreground-secondary">{state.refusal}</p> : entry && agrees ? null : (
        <Button size="sm" variant={primary ? "primary" : "outline"} className={cn("w-full", touch)} disabled={state.settling} onClick={state.open}>
          {entry ? `Remplacer la saisie par ${shown}` : `Retenir ${shown}`}
        </Button>
      )}
    </div>
  );
}

/** Whether the foot shows « Retenir » (or why not) in place of the window's other next step. */
export const posteRetains = (obtain: PosteObtain) => obtain.retain.kind !== "none";
