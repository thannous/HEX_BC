"use client";

import { createContext, useContext, useMemo, useState, type ReactNode } from "react";

import { Chip } from "@/components/ui/chips";
import type { CountMarkShownState } from "@/lib/takeoff/count-marks-view";
import { cn } from "@/lib/utils";

/**
 * The sign of a mark's state, the same on the plan and in the list of « Repères du poste »: a shape and a sign, never its
 * colour alone (a full disc ✓ retained, a dashed disc ? proposed, a dashed square ! to attribute, a dotted disc N of a
 * newer reading). Removed and withdrawn marks are not drawn on the plan; in the list they keep a quiet empty ring.
 */

const SIGNS: Record<CountMarkShownState, string> = {
  proposed: "?", to_attribute: "!", retained: "✓", pending: "N", removed: "", withdrawn: "",
};

// Only the legend and plan subscribe to this visual preference. A toggle leaves the draft and the list alone.
const Display = createContext<{ compact: boolean; setCompact: (compact: boolean) => void } | null>(null);

export function CountMarksDisplayProvider({ children }: { children: ReactNode }) {
  const [compact, setCompact] = useState(false);
  const display = useMemo(() => ({ compact, setCompact }), [compact]);
  return <Display.Provider value={display}>{children}</Display.Provider>;
}

export const useCompactCountMarks = () => useContext(Display)?.compact ?? false;

export const countMarkSignText = (state: CountMarkShownState) => SIGNS[state];

export const countMarkRadiusClass = (state: CountMarkShownState) => state === "to_attribute" ? "rounded-tag" : "rounded-full";

/** The shape of a state: its outline, fill and ink. The size is the caller's. */
export function countMarkShapeClass(state: CountMarkShownState) {
  return cn(
    "flex items-center justify-center border-2 font-bold leading-none", countMarkRadiusClass(state),
    state === "retained" && "border-success bg-success text-success-foreground",
    state === "proposed" && "border-dashed border-warning bg-paper/90 text-foreground",
    state === "to_attribute" && "border-dashed border-danger bg-paper/90 text-danger",
    state === "pending" && "border-dotted border-primary bg-paper/90 text-primary",
    (state === "removed" || state === "withdrawn") && "border-border-strong bg-transparent",
  );
}

/** A decorative sign: the list gives the state in words. */
export function CountMarkSign({ state, className }: { state: CountMarkShownState; className?: string }) {
  return (
    <span aria-hidden="true" data-sign={state} className={cn("size-5 shrink-0 text-micro", countMarkShapeClass(state), className)}>
      {SIGNS[state]}
    </span>
  );
}

/** What each sign drawn on the plan means, in the order a member meets them, and what a click does. */
const LEGEND: Array<[CountMarkShownState, string]> = [
  ["proposed", "proposé, à relire"],
  ["retained", "retenu, compté dans la quantité"],
  ["to_attribute", "à attribuer à un poste"],
  ["pending", "issu d’une nouvelle lecture"],
];

/** The legend of the signs of the plan, always shown above the list: a sign beside its meaning, never the colour alone. */
export function CountMarksLegend() {
  const display = useContext(Display);
  return (
    <div data-testid="reperes-legende" className="px-4 pb-1 pt-1 text-xs text-muted-foreground">
      <ul aria-label="Légende des repères sur le plan" className="flex flex-wrap gap-x-4 gap-y-1">
        {LEGEND.map(([state, meaning]) => (
          <li key={state} className="flex items-center gap-2">
            <CountMarkSign state={state} className="size-4" />
            <span>{meaning}</span>
          </li>
        ))}
      </ul>
      {display ? (
        <Chip className="mt-1 min-h-7 px-2 text-xs" aria-pressed={display.compact} onClick={() => display.setCompact(!display.compact)}>
          Petits repères sur le plan
        </Chip>
      ) : null}
      <p className="mt-1">Sélectionnez un repère sur le plan pour le relire, puis retenez-le ou retirez-le.</p>
    </div>
  );
}
