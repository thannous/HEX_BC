"use client";

import { Button } from "@/components/ui/button";
import { workspaceContent } from "@/components/workspace";
import { HAND_MEASURE_WORDS } from "@/lib/takeoff/plan-traces/hand-measures";
import { cn } from "@/lib/utils";

import { useHandMeasures } from "./handMeasuresContext";
import { HAND_GESTURE_TOOLS } from "./HandMeasuresTools";

/**
 * How to measure by hand: the gestures of the poste's measure, each with its sentence and its button that starts it
 * (tracing and following for a length, tracing alone for a surface), where nothing is measured yet (the measures' panel
 * without a tracé, the poste's panel of a poste without a retained quantity). The toolbar's tools and their keys only
 * go faster.
 */

export function HandMeasuresStart({ className, besidePanel = false }: {
  className?: string;
  /** Shown outside the measures' panel (the poste's): it gives way while that panel is open, which says the same. */
  besidePanel?: boolean;
}) {
  const hand = useHandMeasures();
  if (!hand || hand.status !== "ready" || !hand.canEdit || (besidePanel && hand.panel.open)) return null;
  return (
    <section className={cn(workspaceContent.section, className)} aria-label="Mesurer à la main" data-testid="mesures-main-depart">
      <h3 className={workspaceContent.sectionTitle}>Mesurer à la main</h3>
      <ul className="flex flex-col gap-2">
        {hand.gestures.map((gesture) => (
          <li key={gesture} className="flex flex-col items-start gap-1">
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => hand.setTool(gesture)}>
              {HAND_GESTURE_TOOLS[gesture].icon}
              {HAND_GESTURE_TOOLS[gesture].label(hand.measure)}
            </Button>
            <p className="text-xs text-foreground-secondary">
              {gesture === "trace" ? HAND_MEASURE_WORDS[hand.measure].start
                : "Touchez un trait dessiné, puis de nouveau pour le prendre, ou plus loin pour le chemin entre les deux."}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}
