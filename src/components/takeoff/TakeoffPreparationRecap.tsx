"use client";

import { Bot, ChevronsDownUp, ChevronsUpDown, type LucideIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";

const recapOrder = ["plans", "quantities", "scale", "conventions", "purchase", "scope", "postes", "questions", "destination", "ai"] as const;
export type RecapTarget = (typeof recapOrder)[number];
type SummarizedTarget = Exclude<RecapTarget, "ai" | "destination">;
const stepOrder = {
  plans: ["plans", "scope"],
  quantities: ["postes", "quantities", "scale", "questions"],
} satisfies Record<string, RecapTarget[]>;

type RecapRow = {
  icon: LucideIcon;
  term: string;
  value: string;
  detail?: React.ReactNode;
  editor?: React.ReactNode;
};
export type RecapRows = Record<RecapTarget, RecapRow | null>;

/** Every confirmation the launch asks for, as one: the retained pieces, the objective, the scope, the conventions, the destination. */
export function isPreparationConfirmed(draft: TakeoffPreparation, retainedIds: ReadonlySet<string>) {
  return draft.sources.filter((source) => retainedIds.has(source.document_id)).every((source) => source.confirmed)
    && draft.objective_confirmed && draft.scope.confirmed && draft.conventions.confirmed && draft.destination.confirmed;
}

/** Ticks or unticks every confirmation at once; an edit elsewhere still reopens its own. */
export function confirmPreparation(draft: TakeoffPreparation, retainedIds: ReadonlySet<string>, confirmed: boolean): TakeoffPreparation {
  return { ...draft, objective_confirmed: confirmed,
    sources: draft.sources.map((source) => retainedIds.has(source.document_id) ? { ...source, confirmed } : source),
    scope: { ...draft.scope, confirmed }, conventions: { ...draft.conventions, confirmed }, destination: { ...draft.destination, confirmed } };
}

/**
 * The launch summarises earlier decisions and takes the reader back to the original fields.
 * Keep them mounted so unfinished input, scale readings and document previews survive navigation.
 */
export function TakeoffPreparationRecap({ id, rows, step, only, expanded, onExpand, onEdit, confirmed, onConfirm, locked, assistance, beforeLaunch, action }: {
  id: string; rows: RecapRows; only?: RecapTarget; step: keyof typeof stepOrder | "launch";
  onEdit: (key: SummarizedTarget) => void;
  expanded: RecapTarget[]; onExpand: (next: RecapTarget[]) => void;
  confirmed: boolean; onConfirm: (confirmed: boolean) => void; locked: boolean;
  assistance: React.ReactNode; beforeLaunch?: React.ReactNode; action?: React.ReactNode;
}) {
  const reviewing = step === "launch";
  // From the launch step on: its code is not asked for before, and its requests under way outlive a step back.
  const [reached, setReached] = useState(reviewing);
  if (reviewing && !reached) setReached(true);
  const visible: readonly RecapTarget[] = reviewing ? recapOrder : only ? [only] : stepOrder[step];
  const order = reviewing ? recapOrder : [...visible, ...recapOrder.filter(key => !visible.includes(key))];
  // At the launch, a row leads back to its step (« Modifier »); the AI and the estimate, which have none, open on their
  // own fields. One with nothing more to say than its value offers no fold.
  const summarized = (key: RecapTarget): key is SummarizedTarget => reviewing && key !== "ai" && key !== "destination";
  const folds = (key: RecapTarget) => Boolean(summarized(key) || rows[key]?.detail || rows[key]?.editor);
  const allOpen = recapOrder.every(key => !rows[key] || !folds(key) || expanded.includes(key));
  const ToggleIcon = allOpen ? ChevronsDownUp : ChevronsUpDown;
  return <section aria-labelledby={reviewing ? `${id}-title` : undefined} className={reviewing ? "takeoff-prep-recap" : undefined}>
    {reviewing && <div className="flex flex-wrap items-center justify-between gap-x-4">
      <h4 id={`${id}-title`} className="font-semibold">Ce que vous lancez</h4>
      <Button type="button" variant="link" size="sm" className="min-h-11 px-0"
        onClick={() => onExpand(allOpen ? [] : recapOrder.filter(key => rows[key]))}>
        <ToggleIcon aria-hidden="true" />{allOpen ? "Tout replier" : "Tout déplier"}
      </Button>
    </div>}
    <div className={reviewing ? "takeoff-prep-recap-rows" : "takeoff-prep-step"}>
      {order.map(key => {
        const row = rows[key];
        if (!row) return null;
        const { icon: Icon, term, value, detail, editor } = row;
        const open = expanded.includes(key);
        const summary = summarized(key);
        const toggle = (next: boolean) => onExpand(next ? [...expanded, key] : expanded.filter(k => k !== key));
        const label = <span className="takeoff-prep-recap-label">
          <Icon className="size-4 text-primary" aria-hidden="true" />
          <span className="font-medium text-foreground">{term}</span>{" "}
          <span>{value}</span>
        </span>;
        return <div key={key} hidden={!visible.includes(key)} className={reviewing ? "takeoff-prep-recap-row" : undefined}>
          {/* The label stays under the others', past the room of their chevron. */}
          {reviewing && !folds(key) ? <p className="flex min-h-13 items-center ps-6 text-sm text-muted-foreground *:flex-1">{label}</p> : <Disclosure folds={reviewing}
            open={open} onOpenChange={toggle} label={label} contentClassName="border-t-0 pt-0 pb-4">
            <div className="takeoff-prep-step">
              {reviewing && detail && <div className="text-sm text-muted-foreground wrap-anywhere">{detail}</div>}
              {summary && <Button type="button" variant="link" size="sm" className="w-fit px-0"
                aria-label={`Modifier ${term}`} onClick={() => onEdit(key)}>Modifier</Button>}
              <div hidden={summary} className={summary ? undefined : "contents"}>{editor}</div>
            </div>
          </Disclosure>}
        </div>;
      })}
    </div>
    <Disclosure hidden={Boolean(only)} label={<span className="flex items-center gap-4 font-medium text-primary">
      <Bot className="size-4" aria-hidden="true" />Ouvrir l&apos;assistant
    </span>} contentClassName="border-t-0 pt-0 pb-4">
      {assistance}
    </Disclosure>
    {reached && beforeLaunch && <div hidden={!reviewing} className="empty:hidden">{beforeLaunch}</div>}
    {reviewing && <div className="takeoff-prep-launch-row">
      <label className="takeoff-prep-choice px-0!">
        <input type="checkbox" className="size-4 shrink-0" checked={confirmed} disabled={locked}
          onChange={(event) => onConfirm(event.target.checked)} />
        <span className="font-medium">Je confirme ce récapitulatif</span>
      </label>
      {action && <div className="takeoff-prep-launch-button">{action}</div>}
    </div>}
  </section>;
}
