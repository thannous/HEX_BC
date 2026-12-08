"use client";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { describePlanTraceValue } from "@/lib/takeoff/plan-traces/values";

import type { HandTraceShown } from "./handMeasuresContext";

export const HAND_TRACE_ORIGINS = { hand: "à la main", drawing: "accroché au trait" } as const;

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/** Removing a tracé asks first, from the panel or from the plan; once removed, the notice offers « Rétablir ». */
export function HandMeasuresRemoveDialog({ trace, number, onClose, onConfirm }: {
  trace: HandTraceShown; number: number; onClose: () => void; onConfirm: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>Retirer le tracé {number}</DialogTitle>
          <DialogDescription>
            {trace.value ? describePlanTraceValue(trace.value) : "Sans valeur"}, {HAND_TRACE_ORIGINS[trace.origin]}.
            Le retrait est enregistré dans le journal des tracés ; le total du poste sur ce plan change.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" className={touch} />}>Annuler</DialogClose>
          <Button variant="danger" className={touch} onClick={onConfirm}>Retirer le tracé</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
