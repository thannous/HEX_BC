import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import type { EstimatePurchaseOrderDraftCreationResult } from "@/lib/estimates/purchase-order-draft-contracts";
import { formatEUR } from "@/lib/money";

import { orderStatusLabel } from "./AffaireOrderDraftsPanel.labels";

export function renderCreatedOrders(creationResult: EstimatePurchaseOrderDraftCreationResult) {
  return (
    <ul className="mt-2 divide-y divide-border-subtle border-y border-border-subtle">
      {creationResult.orders.map((order) => (
        <li key={order.purchaseOrderId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2 text-sm">
          <div className="min-w-0">
            <p className="font-medium">{order.supplierName}</p>
            <p className="text-muted-foreground">
              {order.reference} · {orderStatusLabel(order.currentStatus)} ·{" "}
              {order.itemCount} ligne
              {order.itemCount > 1 ? "s" : ""}
            </p>
            <p className="text-muted-foreground">
              HT {formatEUR(order.totalHtCents)} · TVA{" "}
              {formatEUR(order.totalTaxCents)} · TTC{" "}
              {formatEUR(order.totalTtcCents)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {order.canOpen && order.currentStatus !== "deleted" ? (
              <Link href={`/dashboard/orders/${order.purchaseOrderId}`} className={buttonVariants({ variant: "outline" })}>
                {order.currentStatus === "draft"
                  ? "Ouvrir le brouillon"
                  : "Ouvrir la commande"}
              </Link>
            ) : null}
            {order.canOpen && order.currentStatus === "draft" ? (
              <Link href={`/dashboard/orders/${order.purchaseOrderId}/edit`} className={buttonVariants({ variant: "ghost" })}>
                Ajuster si besoin
              </Link>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}
