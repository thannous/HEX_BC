import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import type {
  EstimatePurchaseOrderDraftBlockedLine,
  EstimatePurchaseOrderDraftBlockedReason,
  EstimatePurchaseOrderDraftPreparation,
} from "@/lib/estimates/purchase-order-draft-contracts";
import { cn } from "@/lib/utils";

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
    <article className="mt-4 rounded-card border border-warning-border bg-warning-subtle/70 p-4">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-start lg:justify-between">
        <div>
          <p className="text-sm font-semibold text-foreground">
            À traiter avant la création
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {preparation.summary.blockedLines} ligne
            {preparation.summary.blockedLines > 1
              ? "s restent"
              : " reste"}{" "}
            hors brouillon pour garder une création fiable.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {blockedReasonCounts.map(([reason, count]) => (
            <Badge key={reason} variant="warning">
              {formatReasonSummary(reason, count)}
            </Badge>
          ))}
        </div>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        {blockedLinesPreview.map((line) => (
          <div
            key={line.itemId}
            className="rounded-card border border-warning-border bg-surface px-4 py-4"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-foreground">
                  {line.itemTitle}
                </p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {line.reasonDetail ?? formatReasonLabel(line.reason)}
                </p>
              </div>
              <Badge variant="warning">
                Quantité : {line.quantity ?? "-"}
              </Badge>
            </div>
          </div>
        ))}
      </div>

      {preparation.blockedLines.length > MAX_BLOCKED_LINES ? (
        <p className="mt-4 text-xs text-muted-foreground">
          {preparation.blockedLines.length - MAX_BLOCKED_LINES} autre
          {preparation.blockedLines.length - MAX_BLOCKED_LINES > 1
            ? "s"
            : ""}{" "}
          ligne
          {preparation.blockedLines.length - MAX_BLOCKED_LINES > 1
            ? "s restent"
            : " reste"}{" "}
          a traiter dans la même logique.
        </p>
      ) : null}

      <div className="mt-4 flex flex-wrap gap-4">
        <Link
          href={`/dashboard/affaires/${projectId}/prices`}
          className={cn(
            buttonVariants({ variant: "outline", size: "md" }),
          )}
        >
          Revoir les fournisseurs
        </Link>
        {versionHref ? (
          <Link
            href={versionHref}
            className={buttonVariants({ variant: "ghost", size: "md" })}
          >
            Reprendre le devis
          </Link>
        ) : null}
      </div>
    </article>
  );
}

export function renderTransferredLines(preparation: EstimatePurchaseOrderDraftPreparation) {
  return (
    <article className="mt-4 rounded-card border border-border bg-surface-subtle p-4">
      <h4 className="text-sm font-semibold text-foreground">
        Lignes déjà transférées
      </h4>
      <p className="mt-1 text-sm text-muted-foreground">
        Ces lignes restent rattachées à leur préparation. Une annulation
        ou une suppression ne permet pas de les commander à nouveau ici.
      </p>
      <ul className="mt-4 grid gap-4">
        {preparation.transferredLines.map((line) => (
          <li
            key={`${line.purchaseOrderId}:${line.itemId}`}
            className="rounded-control border border-border bg-surface px-4 py-4"
          >
            <p className="font-medium text-foreground">
              {line.itemTitle}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              Quantité transférée : {line.quantity} · {line.reference} ·{" "}
              {orderStatusLabel(line.status)}
            </p>
            {line.status === "canceled" ? (
              <p className="mt-1 text-sm text-muted-foreground">
                Commande annulée, hors engagements actifs.
              </p>
            ) : null}
            {line.canOpen && line.status !== "deleted" ? (
              <Link
                href={`/dashboard/orders/${line.purchaseOrderId}`}
                className={cn(
                  buttonVariants({ variant: "ghost", size: "md" }),
                  "mt-2",
                )}
              >
                Consulter la commande {line.reference}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </article>
  );
}
