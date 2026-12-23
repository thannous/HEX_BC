import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type {
  EstimatePurchaseOrderDraftBlockedLine,
  EstimatePurchaseOrderDraftBlockedReason,
  EstimatePurchaseOrderDraftPreparation,
} from "@/lib/estimates/purchase-order-draft-contracts";
import { plural } from "@/lib/text/plural";

import { formatReasonLabel, formatReasonSummary, orderStatusLabel } from "./AffaireOrderDraftsPanel.labels";

export const MAX_BLOCKED_LINES = 6;

export function renderBlockedLines({
  preparation,
  blockedReasonCounts,
  blockedLinesPreview,
  projectId,
  versionHref,
}: {
  preparation: EstimatePurchaseOrderDraftPreparation;
  blockedReasonCounts: Array<[EstimatePurchaseOrderDraftBlockedReason, number]>;
  blockedLinesPreview: EstimatePurchaseOrderDraftBlockedLine[];
  projectId: string;
  versionHref: string | null;
}) {
  return (
    <article className="mt-6 border-t border-border-subtle pt-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h4 className="text-md font-semibold">À traiter avant la création</h4>
        <div className="flex flex-wrap gap-2">
          {blockedReasonCounts.map(([reason, count]) => (
            <Badge key={reason} variant="warning">
              {formatReasonSummary(reason, count)}
            </Badge>
          ))}
        </div>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{plural(preparation.summary.blockedLines, "ligne")} hors brouillon.</p>

      <ul className="mt-4 divide-y divide-border-subtle border-y border-border-subtle">
        {blockedLinesPreview.map((line) => (
          <li key={line.itemId} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
            <div className="min-w-0">
              <p className="font-medium">{line.itemTitle}</p>
              <p className="text-muted-foreground">{line.reasonDetail ?? formatReasonLabel(line.reason)}</p>
            </div>
            <span className="shrink-0">Quantité : {line.quantity ?? "—"}</span>
          </li>
        ))}
      </ul>

      {preparation.blockedLines.length > MAX_BLOCKED_LINES ? (
        <p className="mt-2 text-sm text-muted-foreground">
          et {plural(preparation.blockedLines.length - MAX_BLOCKED_LINES, "autre ligne", "autres lignes")} à traiter.
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-2">
        <Link href={`/dashboard/affaires/${projectId}/prices`} className={buttonVariants({ variant: "outline" })}>
          Revoir les fournisseurs
        </Link>
        {versionHref ? (
          <Link href={versionHref} className={buttonVariants({ variant: "ghost" })}>
            Reprendre le devis
          </Link>
        ) : null}
      </div>
    </article>
  );
}

export function renderTransferredLines(preparation: EstimatePurchaseOrderDraftPreparation) {
  return (
    <article className="mt-6 border-t border-border-subtle pt-6">
      <h4 className="text-md font-semibold">Lignes déjà transférées</h4>
      <p className="mt-1 text-sm text-muted-foreground">
        Ces lignes restent rattachées à leur préparation. Une annulation
        ou une suppression ne permet pas de les commander à nouveau ici.
      </p>
      <ul className="mt-4 divide-y divide-border-subtle border-y border-border-subtle">
        {preparation.transferredLines.map((line) => (
          <li
            key={`${line.purchaseOrderId}:${line.itemId}`}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm"
          >
            <div className="min-w-0">
              <p className="font-medium">{line.itemTitle}</p>
              <p className="text-muted-foreground">
                Quantité transférée : {line.quantity} · {line.reference} ·{" "}
                {orderStatusLabel(line.status)}
              </p>
              {line.status === "canceled" ? (
                <p className="text-muted-foreground">
                  Commande annulée, hors engagements actifs.
                </p>
              ) : null}
            </div>
            {line.canOpen && line.status !== "deleted" ? (
              <Link href={`/dashboard/orders/${line.purchaseOrderId}`} className={buttonVariants({ variant: "ghost" })}>
                Consulter la commande {line.reference}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </article>
  );
}
