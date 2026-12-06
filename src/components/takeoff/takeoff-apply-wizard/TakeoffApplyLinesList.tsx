"use client";

import { memo } from "react";

import type { TakeoffPreviewConversionResponse } from "@/lib/takeoff/client";
import type { TakeoffJobItem } from "@/lib/takeoff/types";

import { formatTakeoffQuantity, mappingRuleEffect } from "./shared";

type PreviewItem = TakeoffPreviewConversionResponse["items"][number];

const LINES_TITLE = "Lignes envoyées";
/** On a DPGF version: the application also leaves out the lines decided out of scope, which this list cannot tell apart. */
export const DPGF_LINES_TITLE = "Lignes retenues avant le rapprochement DPGF";
export const DPGF_OUT_OF_SCOPE_NOTE = "Ce compte inclut les lignes que le rapprochement DPGF a classées hors périmètre : elles ne sont "
  + "pas envoyées, et cette liste ne les distingue pas.";
export const SKIPPED_LINES_TITLE = "Laissées de côté par une règle";

function provenance(source: TakeoffJobItem | undefined) {
  if (!source) return "Provenance non renseignée";
  const file = source.source_file_name ?? "Fichier non renseigné";
  return `${file}, ${source.source_page !== null ? `page ${source.source_page}` : "page non renseignée"}`;
}

function LinesSection({ id, title, note, items, sourceByItemId }: {
  id: string;
  title: string;
  /** Said beside the count, before the list, which it describes. */
  note?: string;
  items: PreviewItem[];
  sourceByItemId: ReadonlyMap<string, TakeoffJobItem>;
}) {
  const noteId = note ? `${id}-note` : undefined;
  // In the flow of the dialog's body, which alone scrolls: a list scrolling inside it would hide its own end.
  return (
    <section aria-labelledby={id} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-col gap-1">
        <h3 id={id} className="m-0 text-xs font-semibold text-foreground">
          {title} ({items.length})
        </h3>
        {note ? <p id={noteId} className="m-0 text-xs text-muted-foreground">{note}</p> : null}
      </div>
      <ul aria-label={title} aria-describedby={noteId} className="m-0 flex list-none flex-col p-0 text-sm">
        {items.map((item) => {
          const effect = mappingRuleEffect(item);
          const renamed = item.transformed.designation !== item.original.designation;
          return (
            <li key={item.item_id} aria-label={item.original.designation}
              className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-border-subtle py-2 first:border-t-0">
              <span className="min-w-0 flex-[1_1_16rem]">
                <span className="block font-medium break-words text-foreground">
                  {item.original.designation}
                  {renamed ? <span className="font-normal text-foreground-secondary"> → {item.transformed.designation}</span> : null}
                </span>
                <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{provenance(sourceByItemId.get(item.item_id))}</span>
                {effect ? <span className="block text-xs font-medium text-foreground-secondary">{effect}</span> : null}
              </span>
              <span className="ms-auto font-mono text-sm whitespace-nowrap tabular-nums">
                {formatTakeoffQuantity(item.transformed.quantity)} {item.transformed.unit}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * The takeoff's lines as the estimate will receive them, read-only: designation (and the new one a rule gives), quantity
 * and unit, source file and page, and what an administrator's mapping rule did, by its name. A line a rule replaces by an
 * ouvrage is sent as that ouvrage; a line a rule leaves aside is listed apart, with that rule. The lines excluded at the
 * review are neither sent nor listed.
 *
 * On a DPGF version the application also leaves aside the lines the reconciliation decided out of scope, which this
 * preview does not compute (it applies the mapping rules only; telling them apart would need the server to return them,
 * and the read that knows them has side effects): the list is named for what it is, the lines retained before the
 * reconciliation, and its count says so beside it (the re-check of 0fd09a20, finding 4: « Lignes envoyées (2) » named a
 * line out of scope, the caveat came after the list).
 *
 * Memoized: its props hold while the rest of the dialog changes (a forcing justification typed, for example).
 */
export const TakeoffApplyLinesList = memo(function TakeoffApplyLinesList({
  items,
  sourceByItemId,
  reconcilesDpgf,
}: {
  items: PreviewItem[];
  sourceByItemId: ReadonlyMap<string, TakeoffJobItem>;
  reconcilesDpgf: boolean;
}) {
  const retained = items.filter((item) => !item.original.is_excluded);
  const sent = retained.filter((item) => item.action !== "skip");
  const skipped = retained.filter((item) => item.action === "skip");
  return (
    <div className="space-y-4">
      <LinesSection id="takeoff-apply-lines-title" title={reconcilesDpgf ? DPGF_LINES_TITLE : LINES_TITLE}
        note={reconcilesDpgf ? DPGF_OUT_OF_SCOPE_NOTE : undefined} items={sent} sourceByItemId={sourceByItemId} />
      {skipped.length > 0 ? (
        <LinesSection id="takeoff-apply-skipped-title" title={SKIPPED_LINES_TITLE} items={skipped} sourceByItemId={sourceByItemId} />
      ) : null}
    </div>
  );
});
