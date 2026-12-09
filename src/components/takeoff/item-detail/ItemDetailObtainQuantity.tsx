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
import { entryMismatchSentence, formatHandFigure, formatHandQuantity, HAND_MEASURE_SENTENCES as SAY, quantityInUnit, type HandGesture }
  from "@/lib/takeoff/plan-traces/hand-measures";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { isTakeoffCountUnit } from "@/lib/takeoff/units";
import { cn } from "@/lib/utils";

/**
 * How the « Poste » window gets a quantity for a poste its plan gives none of (layout A of the window, 2026-12-08): the
 * tools that measure or count it on the plan, with the entry, in one row of equal buttons; once tracés of the poste lie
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

/**
 * « Obtenir la quantité »: Tracer (L), Suivre un trait (U) on a length poste, Ajouter un repère (N) on a count poste, and
 * Saisir (Q, or F2) wherever an entry is offered, each a labelled button of the same width, with one line of how; under
 * them, on a row of its own so its two words are never cut, « Liaisons verticales » (no key) where the affaire's rubric
 * may add a part to the poste, on the tool's own rule (PosteVerticalLinks). A right-click or a long press on a hand
 * gesture opens the look of the tracés it lays, as on the plan's toolbar (HandStrokeMenuContent).
 */
export function PosteObtainTools({ obtain, onEnter, onVerticalLinks = null }: { obtain: PosteObtain; onEnter: (() => void) | null;
  onVerticalLinks?: (() => void) | null }) {
  const headingId = useId();
  const { marks } = obtain;
  // While the measures' panel is open, its own way in names the hand gestures: they are not said twice.
  const hand = obtain.hand?.panel.open ? null : obtain.hand;
  const adding = marks?.mode.kind === "add";
  // Each says its whole gesture (« Tracer une longueur »), its short visible label included, as the toolbar names it.
  const howId = useId();
  // « Remplir une zone » on a page whose strokes cannot be read: dimmed, still focusable, its reason in the line of how.
  const fillRefusal = hand?.gestures.includes("fill") && hand.tool !== "fill" ? hand.fill.refusal : null;
  const tools: Array<{ key: string; label: string; name: string; shortcut?: string; icon: ReactNode; pressed?: boolean; disabled?: boolean;
    refused?: boolean; opens?: true; wide?: true; gesture?: HandGesture; onClick: () => void }> = [
    // The gestures of the poste's measure (« Tracer une longueur » and « Suivre un trait du plan », or « Tracer une
    // surface » and « Remplir une zone » on a poste in m²), named as the toolbar names them.
    ...(hand ? hand.gestures.map((gesture) => ({ key: gesture, label: HAND_GESTURE_TOOLS[gesture].text,
      name: HAND_GESTURE_TOOLS[gesture].label(hand.measure), shortcut: HAND_MEASURES_KEYS[gesture].toUpperCase(), icon: HAND_GESTURE_TOOLS[gesture].icon,
      pressed: hand.tool === gesture, disabled: gesture === "fill" && Boolean(fillRefusal), refused: gesture === "fill" && Boolean(fillRefusal),
      gesture, onClick: () => hand.setTool(hand.tool === gesture ? null : gesture) })) : []),
    ...(marks ? [{ key: "count", label: "Ajouter un repère", name: "Ajouter un repère", shortcut: "N", icon: <MapPinPlus />, pressed: adding,
      disabled: Boolean(marks.pointingBlocked) || !marks.planFrame, onClick: () => (adding ? marks.cancelMode() : marks.startAdd()) }] : []),
    ...(onEnter ? [{ key: "enter", label: "Saisir", name: "Saisir une quantité", shortcut: "Q", icon: <Keyboard />, opens: true as const, onClick: onEnter }] : []),
    ...(onVerticalLinks ? [{ key: "vertical", label: "Liaisons verticales", name: "Ajouter les liaisons verticales",
      icon: <ArrowUpDown />, opens: true as const, wide: true as const, onClick: onVerticalLinks }] : []),
  ];
  if (!tools.length) return null;
  const columns = Math.max(1, tools.filter((tool) => !tool.wide).length);
  const how = hand ? hand.measure === "surface" ? fillRefusal ? `Touchez le plan point par point autour de la surface. ${fillRefusal}`
    : "Touchez le plan point par point autour de la surface, ou l’intérieur d’une pièce fermée pour la remplir."
    : "Touchez le plan point par point, ou un trait dessiné."
    : marks ? marks.pointingBlocked ?? "Touchez le plan à chaque élément à compter ; chaque repère compte une unité." : null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2" data-testid="poste-obtenir">
      <h3 id={headingId} className="typo-meta">Obtenir la quantité</h3>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {tools.map((tool) => {
          // Stacked, its icon and key over its word, so a narrow window (a tablet held sideways) never cuts the word.
          // A wide tool takes the whole row, its icon beside its words.
          const shown = {
            size: "sm" as const, variant: "outline" as const, style: tool.wide ? { gridColumn: "1 / -1" } : undefined,
            className: tool.wide ? "h-auto min-h-11 min-w-0 gap-2 whitespace-normal px-2 py-2"
              : "h-auto min-h-11 min-w-0 flex-col gap-1 whitespace-normal px-1 py-2",
            "aria-label": tool.name, "aria-keyshortcuts": tool.shortcut, "aria-pressed": tool.opens ? undefined : Boolean(tool.pressed),
            disabled: tool.disabled, focusableWhenDisabled: tool.refused, "aria-describedby": tool.refused && how ? howId : undefined,
            onClick: tool.onClick,
          };
          const face = (
            <>
              <span aria-hidden="true" className="flex items-center gap-1">
                {tool.icon}{tool.shortcut ? <kbd className="font-mono text-micro font-normal opacity-70">{tool.shortcut}</kbd> : null}
              </span>
              <span className="text-center leading-tight [overflow-wrap:anywhere]">{tool.label}</span>
            </>
          );
          if (!tool.gesture) return <Button key={tool.key} {...shown}>{face}</Button>;
          return (
            <DropdownMenu key={tool.key}>
              <DropdownMenuContextTrigger render={<Button {...shown} aria-description={HAND_STROKE_MENU_HINT} />}>{face}</DropdownMenuContextTrigger>
              <HandStrokeMenuContent gesture={tool.gesture} tool={tool.name} />
            </DropdownMenu>
          );
        })}
      </div>
      {how ? <p id={howId} className="text-xs text-foreground-secondary">{how}</p> : null}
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
