"use client";

import { UiText, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { describePlanTraceValue } from "@/lib/takeoff/plan-traces/values";

import type { HandTraceShown } from "./handMeasuresContext";

/**
 * How a tracé was laid, in the interface's language: by hand, or taken from the drawing — a printed line followed, or,
 * for a surface, the zone the drawing closes (« Remplir une zone »).
 */
export function useTraceOrigins() {
  const { text: uiText } = useUiLanguage();
  return (trace: Pick<HandTraceShown, "origin" | "shape">) => (trace.origin === "hand" ? uiText("à la main")
    : trace.shape.kind === "surface" ? uiText("zone remplie") : uiText("accroché au trait"));
}

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/** Removing a tracé asks first, from the panel or from the plan; once removed, the notice offers « Rétablir ». */
export function HandMeasuresRemoveDialog({ trace, number, onClose, onConfirm }: {
  trace: HandTraceShown; number: number; onClose: () => void; onConfirm: () => void;
}) {
  const { text: uiText } = useUiLanguage();
  const origins = useTraceOrigins();
  // Outside the JSX: the catalogue does not read inside a UiText's values.
  const value = trace.value ? describePlanTraceValue(trace.value) : uiText("Sans valeur");
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle><UiText value="Retirer le tracé {number}" values={{ number }} /></DialogTitle>
          <DialogDescription>
            <UiText value="{value}, {origin}. Le retrait est enregistré dans le journal des tracés ; le total du poste sur ce plan change."
              values={{ value, origin: origins(trace) }} />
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
