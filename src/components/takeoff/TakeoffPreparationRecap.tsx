"use client";

import { Button } from "@/components/ui/button";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";

export type RecapRow = {
  term: string;
  value: React.ReactNode;
  /** Leads to where the value is set (the page's goTo); none when nothing on the page sets it. */
  onEdit?: () => void;
};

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
 * « Ce que vous lancez »: what the launch reads and how, one row each with its « Modifier », then the one confirmation
 * of the page, « Je confirme ce récapitulatif », and what it commits to.
 */
export function TakeoffPreparationRecap({ id, rows, confirmed, onConfirm, locked }: {
  id: string; rows: RecapRow[]; confirmed: boolean; onConfirm: (confirmed: boolean) => void; locked: boolean;
}) {
  return <section aria-labelledby={`${id}-title`} className="takeoff-prep-recap">
    <h4 id={`${id}-title`} className="text-sm font-semibold">Ce que vous lancez</h4>
    <dl className="takeoff-prep-recap-rows">
      {rows.map((row) => <div key={row.term} className="takeoff-prep-recap-row">
        <dt>{row.term}</dt>
        <dd>{row.value}</dd>
        {row.onEdit ? <Button type="button" variant="link" size="sm" aria-label={`Modifier ${row.term}`}
          className="h-auto! min-h-11 px-0 sm:pointer-fine:min-h-0" onClick={row.onEdit}>Modifier</Button> : <span />}
      </div>)}
    </dl>
    <fieldset id={`${id}-confirm`} tabIndex={-1} disabled={locked} className="takeoff-prep-confirm">
      <label className="takeoff-prep-choice">
        <input type="checkbox" className="size-4 shrink-0" checked={confirmed} aria-describedby={`${id}-consequence`}
          onChange={(event) => onConfirm(event.target.checked)} />
        <span className="font-medium">Je confirme ce récapitulatif</span>
      </label>
      <p id={`${id}-consequence`} className="takeoff-prep-note">Le métré lit ces plans avec ces réglages. Rien n’entre au devis sans votre validation dans la revue.</p>
    </fieldset>
  </section>;
}
