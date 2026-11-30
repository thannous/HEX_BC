"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import useSWR from "swr";

import { JourneyPanel, JourneyTextLink } from "@/components/journey/JourneyPage";
import { Button } from "@/components/ui/button";
import { itemTableLineDetailHref } from "@/lib/takeoff/item-detail-address";
import { fetchItemTable } from "@/lib/takeoff/item-table-client";
import { ITEM_TABLE_PAGE_SIZES, type ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemQuantity, ITEM_STATE_LABELS, itemReasonBlocks, itemReasonLabel } from "@/lib/takeoff/item-table-labels";
import { itemTableAddressParams, withItemTableParams, type ItemTableAddress } from "@/lib/takeoff/item-table-query";

const VISIBLE_ROWS = 5;
const priorityAddress: ItemTableAddress = {
  scope: { kind: "affaire" },
  filter: {
    decisions: ["pending", "none"],
    states: ["measured", "uncertain", "not_found", "incomplete", "failed"],
  },
  offset: 0,
  limit: ITEM_TABLE_PAGE_SIZES[0],
  focusItemId: null,
};

const priorityQuery = withItemTableParams("postes=mesures", itemTableAddressParams({ filter: priorityAddress.filter }, "poste"));

export function takeoffPriorityHref(path: string) {
  return `${path}?${priorityQuery}#postes-du-metre`;
}

export function useTakeoffPriorityItems(projectId: string, viewerKey: string, enabled: boolean, signature?: string) {
  const reading = useSWR(enabled ? ["item-table", viewerKey, projectId, priorityAddress] as const : null,
    ([, , project, address]) => fetchItemTable(project, address), { shouldRetryOnError: false });
  const refresh = reading.mutate;
  const seenSignature = useRef(signature);
  useEffect(() => {
    if (signature === undefined || seenSignature.current === signature) return;
    const previous = seenSignature.current;
    seenSignature.current = signature;
    if (previous !== undefined) void refresh();
  }, [signature, refresh]);
  return reading;
}

function itemSummary(line: ItemTableResponseLine) {
  const reason = line.reasons.find(itemReasonBlocks) ?? line.reasons[0];
  return reason ? itemReasonLabel(reason) : line.state === "measured" ? "Quantité à vérifier" : ITEM_STATE_LABELS[line.state];
}

export function TakeoffPriorityItems({
  path, projectId, reading,
}: {
  path: string;
  projectId: string;
  reading: ReturnType<typeof useTakeoffPriorityItems>;
}) {
  const data = reading.data;
  if (!reading.error && !data?.list) return null;

  return (
    <JourneyPanel headingId="postes-a-traiter" title="Postes à traiter">
      {reading.error ? (
        <div className="journey-panel-body flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-muted-foreground">Impossible de charger les postes à traiter.</p>
          <Button variant="outline" size="sm" onClick={() => void reading.mutate()}>Réessayer</Button>
        </div>
      ) : data?.page.lines.length ? (
        <ul className="divide-y divide-border">
          {data.page.lines.slice(0, VISIBLE_ROWS).map((line) => (
            <li key={line.itemId}>
              <Link prefetch={false} href={itemTableLineDetailHref(projectId, line, new URLSearchParams("postes=mesures"))}
                className="flex min-h-14 items-center gap-3 px-4 py-2.5 hover:bg-muted/50 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:px-5">
                <span className="min-w-0 flex-1">
                  <span className="block wrap-anywhere text-sm font-medium">{line.label}</span>
                  <span className="block text-xs text-muted-foreground">{itemSummary(line)}</span>
                </span>
                <span className="min-w-0 text-right text-sm tabular-nums">
                  {line.observed
                    ? formatItemQuantity(line.observed.quantity, line.observed.unit)
                    : line.expectedUnit ? `— ${line.expectedUnit}` : "—"}
                  {line.observed?.partial ? <span className="block text-xs text-muted-foreground">Partiel</span> : null}
                </span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="journey-panel-body text-sm text-muted-foreground">Aucun poste à vérifier parmi les lectures terminées.</p>
      )}
      {!reading.error && data && data.page.total > VISIBLE_ROWS ? (
        <div className="border-t border-border px-4 py-2.5 sm:px-5">
          <JourneyTextLink href={takeoffPriorityHref(path)}>Voir tous les postes à traiter</JourneyTextLink>
        </div>
      ) : null}
    </JourneyPanel>
  );
}
