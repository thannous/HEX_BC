"use client";

import { ListPlus } from "lucide-react";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * « Nouveau poste » in « Repères du poste »: the second door of the « Nouveau poste » form in the list
 * (AddManualPosteDialog), opened on the plan shown. There, where the plan's analysis takes it, « Créer et mesurer » adds
 * the poste to the affaire's list and counts it by hand in that analysis; the detail then shows it and arms the
 * pointing, so that the next touch on the plan places its first mark (usePendingPointing, CountMarksScope).
 */

export type NewPosteOnPlan = {
  /** Opens the « Nouveau poste » form in the list of postes, on the plan shown. */
  open: () => void;
};

const NewPosteOnPlanContext = createContext<NewPosteOnPlan | null>(null);

/** Offers « Nouveau poste » to the marks' tools where the screen knows the analysis shown; none elsewhere. */
export function NewPosteOnPlanProvider({ value, children }: { value: NewPosteOnPlan | null; children: ReactNode }) {
  return <NewPosteOnPlanContext.Provider value={value}>{children}</NewPosteOnPlanContext.Provider>;
}

export function useNewPosteOnPlan() {
  return useContext(NewPosteOnPlanContext);
}

/**
 * The pointing a poste just created waits for (CountMarksScope's `armAddFor`): its answer, while the detail shows that
 * poste. Another poste shown drops it: the member who went elsewhere before the pointing started never finds it armed
 * later on a poste they come back to.
 */
export function usePendingPointing(itemId: string, page?: number | null) {
  const [pending, setPending] = useState<{ itemId: string; answerId: string; page?: number } | null>(null);
  const [shown, setShown] = useState(itemId);
  if (shown !== itemId) {
    setShown(itemId);
    if (pending && pending.itemId.toLowerCase() !== itemId.toLowerCase()) setPending(null);
  }
  if (pending?.page && pending.itemId === itemId && page !== pending.page) setPending(null);
  const clear = useCallback(() => setPending(null), []);
  return { armFor: pending && (!pending.page || pending.page === page) && pending.itemId.toLowerCase() === itemId.toLowerCase() ? pending.answerId : null, arm: setPending, clear };
}

/** The button beside « Ajouter un repère »: it opens the « Nouveau poste » form in the list of postes, on this plan. */
export function NewPosteButton({ disabled = false }: { disabled?: boolean }) {
  const context = useNewPosteOnPlan();
  if (!context) return null;
  return (
    <Button size="md" variant="outline" className="h-11 flex-1 gap-2 px-4" disabled={disabled}
      onClick={context.open}>
      <ListPlus aria-hidden="true" className="size-4" />Nouveau poste
    </Button>
  );
}
