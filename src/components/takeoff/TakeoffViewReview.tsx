"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { drawingKindSchema, drawingLabels, drawingPurpose, type DrawingKind } from "@/lib/takeoff/drawing-view";
import { planReviewCount } from "@/lib/takeoff/scope-restrictions";
import type { TakeoffPreparationSource as Plan } from "@/lib/takeoff/preparation";

export type ViewIssue = { page: number; reason: string };
export const viewKey = (plan: Plan, page: number) => JSON.stringify([plan.document_id, plan.source_version, page]);
export type PageHint = { kind?: DrawingKind; multiple: boolean; count: number };
export type ReportHint = (key: string, value: PageHint) => void;

function proposal(plan: Plan, page: number, hint?: PageHint) {
  const title = hint?.kind ?? plan.drawing_view?.suggestions?.find(p => p.page === page)?.kind;
  if (title && title !== "autre") return { kind: title, reason: "Titre de la page" };
  const existing = drawingPurpose(plan, page);
  if (existing && existing !== "autre") return { kind: existing,
    reason: plan.drawing_view?.kind && plan.drawing_view.kind !== "autre" ? "Dossier" : "Nom du fichier" };
  // A floor label is only a hint. It must not change the page's role before confirmation.
  const floor = /(?:^|[\s_-])(R\s*\+\s*\d+|RDC|SS\s*\d+)(?=$|[\s_.-])/i.exec(plan.document_name)?.[1];
  if (floor && (planReviewCount(plan) ?? hint?.count ?? 1) === 1)
    return { kind: "implantation" as const, reason: floor + " dans le nom" };
  return null;
}

export function pageType(plan: Plan, page: number, hint?: PageHint) {
  const reviewed = plan.reviewed_views?.find(p => p.page === page);
  const triaged = plan.page_triage?.accepted && plan.page_triage.pages.some(row => row.page === page && row.proposal !== "review");
  const known = reviewed?.kind ?? (plan.drawing_view?.manual || triaged ? drawingPurpose(plan, page) : undefined);
  const saved = known !== "autre" ? known : undefined;
  const suggestion = saved ? null : proposal(plan, page, hint);
  return { reviewed, saved, suggestion };
}

type Selected = NonNullable<Plan["reviewed_views"]>[number];
export function PlanTypeChoice({ plan, page, hint, disabled, hasMeasurement, onAccept, onDirty }: {
  onDirty?: (value: boolean) => void;
  plan: Plan; page: number; hint?: PageHint; disabled: boolean; hasMeasurement: boolean; onAccept: (choice: Selected) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<Selected["kind"]>();
  const { reviewed, saved, suggestion } = pageType(plan, page, hint);
  const kind = picked ?? saved ?? suggestion?.kind;
  const suffix = " de " + plan.document_name + ", page " + page;
  const supporting = kind === "coupe" || kind === "synoptique" || kind === "detail";
  const conflict = supporting && hasMeasurement && kind !== saved;
  const accept = () => {
    if (!kind || disabled || conflict) return;
    onDirty?.(false);
    onAccept({ page, kind });
    setEditing(false);
    setPicked(undefined);
  };
  return <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
    {editing || !kind ? <>
      <NativeSelect size="sm" wrapperClassName="w-auto max-w-full" value={kind ?? ""} disabled={disabled}
        aria-label={"Type de plan" + suffix} onChange={event => {
          const value = drawingKindSchema.parse(event.target.value);
          if (value !== "autre") { setPicked(value); setEditing(true); onDirty?.(true); }
        }}>
        {!kind && <option value="" disabled>Choisir le type de plan</option>}
        {drawingKindSchema.options.filter(k => k !== "autre").map(k => <option key={k} value={k}>{drawingLabels[k]}</option>)}
      </NativeSelect>
      {kind && <Button size="sm" variant="outline" type="button" disabled={disabled || conflict} onClick={accept}>Valider</Button>}
      {editing && <Button size="sm" variant="ghost" type="button" disabled={disabled}
        onClick={() => { setEditing(false); setPicked(undefined); onDirty?.(false); }}>Annuler</Button>}
    </> : <>
      {reviewed && <Check className="size-4 text-success" aria-hidden="true" />}
      <span className="font-medium text-foreground">{suggestion && "Type proposé · "}{drawingLabels[kind]}</span>
      {suggestion && <>
        <span className="text-xs">{suggestion.reason}</span>
        <Button size="sm" type="button" variant="outline" disabled={disabled || conflict}
          aria-label={"Valider le type" + suffix} onClick={accept}>Valider</Button>
      </>}
      <Button size="sm" type="button" variant="link" disabled={disabled}
        aria-label={"Corriger le type" + suffix} onClick={() => setEditing(true)}>Corriger</Button>
    </>}
    {conflict ? <span className="text-xs text-warning">Retirez les tracés ou les mesures de cette page avant de la passer en référence.</span>
      : supporting && !saved && <span className="text-xs">Vue de référence, sans comptage autonome.</span>}
  </div>;
}
