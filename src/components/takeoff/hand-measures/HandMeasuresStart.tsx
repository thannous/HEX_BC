"use client";

import { useId } from "react";

import { Button } from "@/components/ui/button";
import { workspaceContent } from "@/components/workspace";
import { HAND_MEASURE_SENTENCES as SAY, HAND_MEASURE_WORDS, type HandGesture, type HandMeasure } from "@/lib/takeoff/plan-traces/hand-measures";
import { cn } from "@/lib/utils";

import { useHandMeasures } from "./handMeasuresContext";
import { HAND_GESTURE_TOOLS } from "./HandMeasuresTools";

/**
 * How to measure by hand: the gestures of the poste's measure, each with its sentence and its button that starts it
 * (tracing and following for a length, tracing and filling a zone for a surface), where nothing is measured yet on the
 * page (the measures' panel without a tracé; the poste's window has its own row of tools, ItemDetailObtainQuantity).
 * « Remplir une zone » on a page whose strokes cannot be read stays listed, dimmed, its sentence saying why. The
 * toolbar's tools and their keys only go faster.
 */

const sentence = (gesture: HandGesture, measure: HandMeasure) => (gesture === "trace" ? HAND_MEASURE_WORDS[measure].start
  : gesture === "fill" ? SAY.fillStart
    : "Touchez un trait dessiné, puis de nouveau pour le prendre, ou plus loin pour le chemin entre les deux.");

export function HandMeasuresStart({ className }: { className?: string }) {
  const hand = useHandMeasures();
  const id = useId();
  if (!hand || hand.status !== "ready" || !hand.canEdit) return null;
  return (
    <section className={cn(workspaceContent.section, className)} aria-label="Mesurer à la main" data-testid="mesures-main-depart">
      <h3 className={workspaceContent.sectionTitle}>Mesurer à la main</h3>
      <ul className="flex flex-col gap-2">
        {hand.gestures.map((gesture) => {
          const refusal = gesture === "fill" ? hand.fill.refusal : null;
          return (
            <li key={gesture} className="flex flex-col items-start gap-1">
              <Button size="sm" variant="outline" className="pointer-coarse:h-11" disabled={Boolean(refusal)} focusableWhenDisabled
                aria-describedby={`${id}-${gesture}`} onClick={() => hand.setTool(gesture)}>
                {HAND_GESTURE_TOOLS[gesture].icon}
                {HAND_GESTURE_TOOLS[gesture].label(hand.measure)}
              </Button>
              <p id={`${id}-${gesture}`} className="text-xs text-foreground-secondary">{refusal ?? sentence(gesture, hand.measure)}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
