"use client";

import { PenLine, Spline } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { workspaceContent } from "@/components/workspace";
import { cn } from "@/lib/utils";

import { useHandMeasures } from "./handMeasuresContext";

/**
 * How to measure by hand, in two gestures each with its sentence and its button that starts it: where nothing is
 * measured yet (the measures' panel without a tracé, the poste's panel of a poste without a retained quantity). The
 * toolbar's tools and their keys only go faster.
 */

export function HandMeasuresStart({ className, besidePanel = false, children }: {
  className?: string;
  /** Shown outside the measures' panel (the poste's): it gives way while that panel is open, which says the same. */
  besidePanel?: boolean;
  /** What follows the two gestures there (the poste's window: the total of its tracés and « Retenir »). */
  children?: ReactNode;
}) {
  const hand = useHandMeasures();
  if (!hand || hand.status !== "ready" || !hand.canEdit || (besidePanel && hand.panel.open)) return null;
  const start = (tool: "trace" | "follow") => hand.setTool(tool);
  return (
    <section className={cn(workspaceContent.section, className)} aria-label="Mesurer à la main" data-testid="mesures-main-depart">
      <h3 className={workspaceContent.sectionTitle}>Mesurer à la main</h3>
      <ul className="flex flex-col gap-2">
        {(["trace", "follow"] as const).map((tool) => (
          <li key={tool} className="flex flex-col items-start gap-1">
            {/* Written out, each a message of its own (the catalogue reads literals). */}
            <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => start(tool)}>
              {tool === "trace" ? <PenLine aria-hidden="true" /> : <Spline aria-hidden="true" />}
              {tool === "trace" ? "Tracer une longueur" : "Suivre un trait du plan"}
            </Button>
            <p className="text-xs text-foreground-secondary">
              {tool === "trace" ? "Touchez le plan point par point ; touchez le dernier point, ou « Terminer », pour finir."
                : "Touchez un trait dessiné, puis de nouveau pour le prendre, ou plus loin pour le chemin entre les deux."}
            </p>
          </li>
        ))}
      </ul>
      {children}
    </section>
  );
}
