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

export const countMarkSignText = (state: CountMarkShownState) => SIGNS[state];

/** The shape of a state: its outline, fill and ink. The size is the caller's (the plan's 16 px, the list's). */
export function countMarkShapeClass(state: CountMarkShownState) {
  return cn(
    "flex items-center justify-center font-bold leading-none",
    state === "retained" && "rounded-full border-2 border-success bg-success text-success-foreground",
    state === "proposed" && "rounded-full border-2 border-dashed border-warning bg-paper/90 text-foreground",
    state === "to_attribute" && "rounded-tag border-2 border-dashed border-danger bg-paper/90 text-danger",
    state === "pending" && "rounded-full border-2 border-dotted border-primary bg-paper/90 text-primary",
    (state === "removed" || state === "withdrawn") && "rounded-full border-2 border-border-strong bg-transparent",
  );
}

/** The sign of a state beside a row of the list: decorative, the row says the state in words. */
export function CountMarkSign({ state, className }: { state: CountMarkShownState; className?: string }) {
  return (
    <span aria-hidden="true" data-sign={state} className={cn("size-5 shrink-0 text-micro", countMarkShapeClass(state), className)}>
      {SIGNS[state]}
    </span>
  );
}

/** What each sign drawn on the plan means, in the order a member meets them, and what a click does. */
const LEGEND: Array<[CountMarkShownState, string]> = [
  ["proposed", "proposé par la lecture, à relire"],
  ["retained", "retenu, compté dans la quantité"],
  ["to_attribute", "à attribuer à un poste"],
  ["pending", "issu d’une nouvelle lecture"],
];

/** The legend of the signs of the plan, always shown above the list: a sign beside its meaning, never the colour alone. */
export function CountMarksLegend() {
  return (
    <div data-testid="reperes-legende" className="px-4 pb-1 pt-1 text-xs text-muted-foreground">
      <ul aria-label="Légende des repères sur le plan" className="flex flex-wrap gap-x-3 gap-y-1">
        {LEGEND.map(([state, meaning]) => (
          <li key={state} className="flex items-center gap-1.5">
            <CountMarkSign state={state} className="size-4" />
            <span>{meaning}</span>
          </li>
        ))}
      </ul>
      <p className="mt-1">Sélectionnez un repère sur le plan pour le relire, puis retenez-le ou retirez-le.</p>
    </div>
  );
}
