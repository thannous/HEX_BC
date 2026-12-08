"use client";

import type { Ref } from "react";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { KeyFigure } from "@/components/ui/key-figure";
import { StateSign } from "@/components/ui/state-sign";
import { FIND_REASONS } from "@/lib/takeoff/unlisted-finds";
import type { FindRow } from "./reviewFindsModel";

const when = (date: string) => new Date(date).toLocaleDateString("fr-FR");
const plural = (count: number, word: string) => `${count} ${word}${count > 1 ? "s" : ""}`;

/**
 * Nothing left to sort on this reading of the plan: how many postes it gave, the one targeted measure of those waiting,
 * then what was added and what was dismissed (with its reason, by whom, when, and its undo).
 */
export function ReviewFindsSummary({ planName, rows, toMeasure, canWrite, busy, onMeasure, onUndo, headingRef }: {
  planName: string;
  rows: FindRow[];
  /** The postes the next measure reads (at most ITEM_REVIEW_LIMITS.items). */
  toMeasure: number;
  canWrite: boolean;
  busy: boolean;
  onMeasure: () => void;
  onUndo: (decisionId: string, designation: string) => void;
  /** Where the focus goes once the last find is sorted. */
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const added = rows.flatMap((row) => row.status === "added" ? [row] : []);
  const dismissed = rows.flatMap((row) => row.status === "dismissed" ? [row] : []);
  const addedPostes = added.reduce((sum, row) => sum + row.postes, 0);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col gap-4 rounded-control border border-border-subtle bg-surface p-4">
        <h3 ref={headingRef} tabIndex={-1}
          className="flex min-w-0 items-center gap-2 text-sm font-medium [overflow-wrap:anywhere] focus-visible:outline-2 focus-visible:outline-ring">
          <StateSign kind="validated" />
          {rows.length === 1 ? `L’ouvrage de ${planName} est trié` : `Les ${rows.length} ouvrages de ${planName} sont triés`}
        </h3>
        <KeyFigure size="atelier" value={String(addedPostes)} unit={addedPostes > 1 ? "postes ajoutés" : "poste ajouté"}
          note={toMeasure > 0 ? `Une lecture ciblée de ${planName} pour ${toMeasure > 1 ? `ces ${toMeasure} postes` : "ce poste"}, sur votre forfait. Vous confirmez le prix avant l’envoi.` : undefined} />
        {canWrite && toMeasure > 0 ? (
          <Button type="button" className="w-fit pointer-coarse:h-11" disabled={busy} onClick={onMeasure}>
            {toMeasure > 1 ? `Mesurer les ${toMeasure} postes` : "Mesurer le poste"}
          </Button>
        ) : null}
      </div>
      {added.length > 0 ? (
        <Disclosure label="Ajoutés" count={`${plural(addedPostes, "poste")} de ${plural(added.length, "ouvrage")}`} defaultOpen>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {added.map((row) => (
              <li key={row.index} className="flex min-w-0 items-start justify-between gap-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {row.find.designation}
                  <span className="block text-xs text-muted-foreground">
                    {[plural(row.postes, "poste"), row.decision ? `${row.decision.author} · ${when(row.decision.date)}` : null].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {row.toMeasure ? <span className="flex shrink-0 items-center gap-1 text-xs"><StateSign kind="proposed" />à mesurer</span> : null}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
      {dismissed.length > 0 ? (
        <Disclosure label="Écartés" count={String(dismissed.length)} defaultOpen>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {dismissed.map(({ index, find, decision }) => (
              <li key={index} className="flex min-w-0 items-start justify-between gap-2 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {find.designation}
                  <span className="block text-xs text-muted-foreground">
                    {decision.reason ? FIND_REASONS[decision.reason] : "Sans motif"}{decision.detail ? ` · ${decision.detail}` : ""} · {decision.author} · {when(decision.date)}
                  </span>
                </span>
                {canWrite ? (
                  <Button type="button" variant="link" size="sm" className="shrink-0 pointer-coarse:min-h-11" disabled={busy}
                    aria-label={`Annuler la mise à l’écart de « ${find.designation} »`} onClick={() => onUndo(decision.id, find.designation)}>
                    Annuler
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </Disclosure>
      ) : null}
    </div>
  );
}
