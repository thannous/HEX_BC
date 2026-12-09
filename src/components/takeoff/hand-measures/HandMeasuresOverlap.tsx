"use client";

import { useState } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/chips";
import {
  PLAN_TRACE_OVERLAP_REASON_LABELS,
  PLAN_TRACE_OVERLAP_REASONS,
  type PlanTraceOverlapReason,
} from "@/lib/takeoff/plan-traces/api-contracts";
import { formatPlanTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";

import type { HandOverlapShown } from "./useHandOverlap";

const touch = "pointer-coarse:h-11 pointer-coarse:min-w-11";

/**
 * The warning before a tracé is kept over one already kept on its page (useHandOverlap), in the stroke card, beside the
 * plan that shows the common part: which postes, how much they share, and the member's three choices. Another poste's
 * tracé asks why it is kept « quand même » (a chip); « Retirer la partie commune » is offered where something is left.
 */
export function HandOverlapChoice({ overlap, busy }: { overlap: HandOverlapShown; busy: boolean }) {
  const { text: uiText } = useUiLanguage();
  const [reason, setReason] = useState<PlanTraceOverlapReason | null>(null);
  const amount = (value: PlanTraceValue | null) => (value && !("refused" in value) ? formatPlanTraceValue(value) : null);
  const shared = amount(overlap.shared);
  const subject = overlap.kind === "length" ? uiText("Ce tracé") : uiText("Cette surface");
  const lead = shared ? uiFill(uiText("{subject} recouvre {shared} déjà retenus sur cette page."), { subject, shared })
    : uiFill(uiText("{subject} recouvre un tracé déjà retenu sur cette page."), { subject });
  const left = overlap.left ? amount(overlap.left.value) : null;
  return (
    <div role="group" aria-label={uiText("Chevauchement avec un tracé déjà retenu")} data-testid="mesures-main-chevauchement-choix"
      className="flex basis-full flex-col gap-2 px-1 text-xs text-foreground">
      <p role="alert" className="text-pretty text-warning">{lead}</p>
      <ul className="flex flex-col gap-1" aria-label={uiText("Postes recouverts")}>
        {overlap.postes.map((poste) => (
          <li key={poste.itemId} data-testid="mesures-main-chevauchement-poste">
            {[poste.label ?? uiText("Ce poste"), amount(poste.shared) ? uiFill(uiText("{value} en commun"), { value: amount(poste.shared)! })
              : uiText("en commun, sans échelle")].join(" · ")}
          </li>
        ))}
      </ul>
      {overlap.needsReason ? (
        <ChoiceChips label={uiText("Pourquoi le retenir quand même ?")} size="compact" value={reason}
          onValueChange={(next) => setReason(next as PlanTraceOverlapReason)}
          options={PLAN_TRACE_OVERLAP_REASONS.map((value) => ({ value, label: uiText(PLAN_TRACE_OVERLAP_REASON_LABELS[value]) }))} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" className={touch} disabled={busy || (overlap.needsReason && reason === null)}
          onClick={() => overlap.keep(overlap.needsReason ? reason : null)}>Retenir quand même</Button>
        {overlap.left ? (
          <Button size="sm" variant="outline" className={touch} disabled={busy} onClick={overlap.trim}>Retirer la partie commune</Button>
        ) : null}
        <Button size="sm" variant="ghost" className={touch} onClick={overlap.cancel}>Annuler</Button>
      </div>
      {overlap.left && left ? (
        <p className="text-foreground-secondary" data-testid="mesures-main-chevauchement-reste">
          {uiFill(uiText("Sans la partie commune, il reste {value}."), { value: left })}
        </p>
      ) : null}
    </div>
  );
}
