import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import type { EstimatePurchaseOrderDraftCreationResult } from "@/lib/estimates/purchase-order-draft-contracts";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

import { orderStatusLabel } from "./AffaireOrderDraftsPanel.labels";

export function renderCreatedOrders(creationResult: EstimatePurchaseOrderDraftCreationResult) {
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      {creationResult.orders.map((order) => (
        <div
          key={order.purchaseOrderId}
          className="rounded-card border border-success-border bg-surface px-4 py-4"
        >
          <p className="text-sm font-semibold text-foreground">
            {order.supplierName}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            {order.reference} · {orderStatusLabel(order.currentStatus)} ·{" "}
            {order.itemCount} ligne
            {order.itemCount > 1 ? "s" : ""}
          </p>
          <p className="mt-1 text-sm text-muted-foreground">
            HT {formatEUR(order.totalHtCents)} · TVA{" "}
            {formatEUR(order.totalTaxCents)} · TTC{" "}
            {formatEUR(order.totalTtcCents)}
          </p>
          <div className="mt-4 flex flex-wrap gap-4">
            {order.canOpen && order.currentStatus !== "deleted" ? (
              <Link
                href={`/dashboard/orders/${order.purchaseOrderId}`}
                className={cn(
                  buttonVariants({ variant: "outline", size: "md" }),
                )}
              >
                {order.currentStatus === "draft"
                  ? "Ouvrir le brouillon"
                  : "Ouvrir la commande"}
              </Link>
            ) : null}
            {order.canOpen && order.currentStatus === "draft" ? (
              <Link
                href={`/dashboard/orders/${order.purchaseOrderId}/edit`}
                className={buttonVariants({
                  variant: "ghost",
                  size: "md",
                })}
              >
                Ajuster si besoin
              </Link>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}
