"use client";

import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { TakeoffItemBulkSelection, TakeoffJobItem } from "@/lib/takeoff/types";

type Refusal = { id: string; error: string };
export type IncludeReviewResult = { refused: Refusal[]; error: string | null };

const linesLabel = (count: number) => `${count} ligne${count > 1 ? "s" : ""}`;
const displayedLabel = (count: number) => count === 1 ? "Inclure 1 ligne affichée" : `Inclure les ${count} lignes affichées`;

type Props = {
  displayed: readonly TakeoffJobItem[];
  estimated: readonly TakeoffJobItem[];
  disabled: boolean;
  fallbackFocus: () => HTMLElement | null;
  onInclude: (selection: TakeoffItemBulkSelection, items: readonly TakeoffJobItem[]) => Promise<IncludeReviewResult>;
};

export function TargetedReviewBulkInclude({ displayed, estimated, disabled, fallbackFocus, onInclude }: Readonly<Props>) {
  const [plan, setPlan] = useState<{ selection: TakeoffItemBulkSelection; items: readonly TakeoffJobItem[] } | null>(null);
  const [result, setResult] = useState<IncludeReviewResult | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const close = () => { setPlan(null); setResult(null); };

  const confirm = async () => {
    if (!plan || disabled) return;
    const outcome = await onInclude(plan.selection, plan.items);
    if (outcome.refused.length || outcome.error) setResult(outcome);
    else close();
  };

  return (
    <>
      {displayed.length || estimated.length ? (
        <div className="shrink-0 space-y-1 border-b border-border px-3 py-2">
          {displayed.length ? (
            <Button size="xs" variant="outline" disabled={disabled}
              onClick={(event) => { opener.current = event.currentTarget; setPlan({ selection: "displayed", items: displayed }); }}>
              {displayedLabel(displayed.length)}
            </Button>
          ) : null}
          {estimated.length ? (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Button size="xs" variant="outline" disabled={disabled}
                onClick={(event) => { opener.current = event.currentTarget; setPlan({ selection: "estimate", items: estimated }); }}>Tout inclure</Button>
              <span>{linesLabel(estimated.length)} à retenir comme provisions</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <Dialog open={plan !== null} onOpenChange={(open) => { if (!open && !disabled) close(); }}>
        {plan ? (
          <DialogContent size="sm" showCloseButton={!disabled && !result} aria-busy={disabled}
            finalFocus={() => opener.current?.isConnected ? opener.current : fallbackFocus() ?? true}>
            <DialogHeader>
              <DialogTitle>{result ? "Résultat de l’inclusion" : plan.selection === "estimate"
                ? "Inclure toutes les quantités estimées" : displayedLabel(plan.items.length)}</DialogTitle>
              <DialogDescription>
                {result ? result.error ?? `${plan.items.length - result.refused.length} sur ${plan.items.length} ont été incluses. Les lignes ci-dessous demandent une décision.`
                  : plan.selection === "estimate"
                    ? `Ce geste porte sur ${linesLabel(plan.items.length)}. Elles entreront au devis comme provisions lors de l’envoi. Les quantités à justifier restent à saisir.`
                    : `Le geste porte sur ${linesLabel(plan.items.length)} à inclure dans les résultats des filtres actuels.`}
              </DialogDescription>
            </DialogHeader>
            {result?.refused.length ? (
              <ul aria-label="Lignes refusées" className="max-h-52 space-y-1 overflow-y-auto text-sm">
                {result.refused.map(({ id, error }) => (
                  <li key={id}><strong>{plan.items.find((item) => item.id === id)?.designation}</strong> · {error}</li>
                ))}
              </ul>
            ) : !result ? (
              <ul aria-label="Lignes concernées" className="max-h-52 space-y-1 overflow-y-auto text-sm">
                {plan.items.map((item) => <li key={item.id}>{item.designation}</li>)}
              </ul>
            ) : null}
            <DialogFooter>
              <Button size="sm" variant="outline" disabled={disabled} onClick={close}>{result ? "Fermer" : "Annuler"}</Button>
              {result ? null : <Button size="sm" disabled={disabled} onClick={() => void confirm()}>Confirmer l’inclusion</Button>}
            </DialogFooter>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  );
}
