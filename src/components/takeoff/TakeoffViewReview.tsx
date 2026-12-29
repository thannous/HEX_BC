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

// A freshly copied PDF can have page evidence before its length has been
// recorded. Use that lower bound for review only, never for a page selection.
export function reviewPageExtent(plan: Plan, hints?: ReadonlyMap<string, PageHint>) {
  const first = plan.pages[0] ?? 1;
  const count = planReviewCount(plan) ?? hints?.get(viewKey(plan, first))?.count;
  if (count) return count;
  const last = Math.max(first, ...plan.pages, ...[...plan.drawing_view?.pages ?? [], ...plan.drawing_view?.suggestions ?? [],
    ...plan.reviewed_views ?? [], ...plan.drawing_view?.scaleSheets?.sheets ?? [], ...plan.view_scales?.sheets ?? []].map(p => p.page));
  return last > 1 ? last : undefined;
}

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

// A confirmed filing applies to the whole PDF only while this page agrees.
// Never turn a title or a filename guess into a human decision.
function dossierPageKind(plan: Plan, page: number, hint?: PageHint, extent?: number) {
  const view = plan.drawing_view;
  if (!view || view.kind === "autre") return;
  const book = plan.view_scales?.sheets.some(s => s.page === page) ? plan.view_scales : view.scaleSheets;
  if (view.kind === "mixte" && book?.sheets.some(s => s.page === page && s.zones.length)
    && (!plan.content_hash || book.sha256 === plan.content_hash)) return drawingPurpose(plan, page);
  const explicit = view.pages?.find(row => row.page === page)?.kind;
  const kind = view.kind === "mixte" && (extent ?? hint?.count ?? reviewPageExtent(plan)) !== 1 ? explicit : view.kind;
  if (!kind || kind === "autre") return;
  const suggested = view.suggestions?.find(row => row.page === page)?.kind;
  if ([explicit, suggested, hint?.kind].some(value => value && value !== "autre" && value !== kind)) return;
  return kind;
}

export function pageType(plan: Plan, page: number, hint?: PageHint, dossierValidated?: boolean, extent?: number) {
  const reviewed = plan.reviewed_views?.find(p => p.page === page);
  const triaged = plan.page_triage?.accepted && plan.page_triage.pages.some(row => row.page === page && row.proposal !== "review");
  const known = reviewed?.kind ?? (triaged ? drawingPurpose(plan, page)
    : (dossierValidated ?? plan.drawing_view?.manual) ? dossierPageKind(plan, page, hint, extent) : undefined);
  const saved = known !== "autre" ? known : undefined;
  const suggestion = saved ? null : proposal(plan, page, hint);
  return { reviewed, saved, suggestion };
}

type Selected = NonNullable<Plan["reviewed_views"]>[number];
export function PlanTypeChoice({ plan, page, hint, dossierValidated, extent, disabled, hasMeasurement, onAccept, onDirty }: {
  dossierValidated?: boolean;
  extent?: number;
  onDirty?: (value: boolean) => void;
  plan: Plan; page: number; hint?: PageHint; disabled: boolean; hasMeasurement: boolean; onAccept: (choice: Selected) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [picked, setPicked] = useState<Selected["kind"]>();
  const { saved, suggestion } = pageType(plan, page, hint, dossierValidated, extent);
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
      {saved && <Check className="size-4 text-success" aria-hidden="true" />}
      <span className="font-medium text-foreground">{suggestion && "Type proposé - "}{drawingLabels[kind]}</span>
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
