"use client";

import { PenLine, Spline } from "lucide-react";

import { Button } from "@/components/ui/button";
import { workspaceContent } from "@/components/workspace";
import { cn } from "@/lib/utils";

import { useHandMeasures } from "./handMeasuresContext";

/**
 * How to measure by hand, in two gestures each with its sentence and its button that starts it: where nothing is
 * measured yet (the measures' panel without a tracé, the poste's panel of a poste without a retained quantity). The
 * toolbar's tools and their keys only go faster.
 */
export const HAND_MEASURE_GESTURES = {
  trace: { label: "Tracer une longueur", sentence: "Touchez le plan point par point ; touchez le dernier point, ou « Terminer », pour finir." },
  follow: { label: "Suivre un trait du plan", sentence: "Touchez un trait dessiné, puis de nouveau pour le prendre, ou plus loin pour le chemin entre les deux." },
} as const;

export function HandMeasuresStart({ heading, className }: { heading?: string; className?: string }) {
  const hand = useHandMeasures();
  if (!hand || hand.status !== "ready" || !hand.canEdit) return null;
  const start = (tool: "trace" | "follow") => hand.setTool(tool);
  return (
    <section className={cn(workspaceContent.section, className)} aria-label={heading ?? "Mesurer à la main"} data-testid="mesures-main-depart">
      {heading ? <h3 className={workspaceContent.sectionTitle}>{heading}</h3> : null}
      <ul className="flex flex-col gap-3">
        {(["trace", "follow"] as const).map((tool) => (
          <li key={tool} className="flex flex-col items-start gap-1">
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => start(tool)}>
              {tool === "trace" ? <PenLine aria-hidden="true" /> : <Spline aria-hidden="true" />}{HAND_MEASURE_GESTURES[tool].label}
            </Button>
            <p className="text-xs text-foreground-secondary">{HAND_MEASURE_GESTURES[tool].sentence}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
