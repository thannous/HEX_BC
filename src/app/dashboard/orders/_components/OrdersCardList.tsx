import Link from "next/link";

import { PurchaseOrderStatusBadge } from "@/components/purchase-orders/PurchaseOrderStatusBadge";
import { buttonVariants } from "@/components/ui/button";
import { formatEUR } from "@/lib/money";

import { OrderFact } from "./OrderFact";
import {
  formatOrderDate,
  relatedName,
  orderDestination,
  type PurchaseOrderListRow,
} from "./orders-model";

type OrdersCardListProps = {
  orders: PurchaseOrderListRow[];
  /** Row menu rendered next to the "Ouvrir" link. */
  renderActions: (order: PurchaseOrderListRow) => React.ReactNode;
  empty: React.ReactNode;
};

/** Phone layout of the order list (the table takes over from `md`). */
export function OrdersCardList({ orders, renderActions, empty }: OrdersCardListProps) {
  if (orders.length === 0) {
    return <div className="md:hidden">{empty}</div>;
  }

  return (
    <ul className="divide-y divide-border md:hidden" aria-label="Bons de commande">
      {orders.map((order) => (
        <li key={order.id} className="p-4 sm:p-6">
          <div className="flex min-w-0 items-start justify-between gap-4">
            <Link
              href={`/dashboard/orders/${order.id}`}
              className="typo-data min-w-0 whitespace-nowrap font-semibold text-foreground underline-offset-4 hover:underline"
            >
              {order.reference}
            </Link>
            <PurchaseOrderStatusBadge status={order.status} validated={Boolean(order.internal_validation_revision)} size="sm" />
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 text-sm">
            <div className="col-span-2 min-w-0">
              <dt className="text-xs text-muted-foreground">Fournisseur</dt>
              <dd className="mt-1 truncate font-medium text-foreground"><OrderFact>{relatedName(order.suppliers)}</OrderFact></dd>
            </div>
            <div className="min-w-0">
              <dt className="text-xs text-muted-foreground">Destination</dt>
              <dd className="mt-1 truncate text-foreground-secondary"><OrderFact>{orderDestination(order)}</OrderFact></dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Création</dt>
              <dd className="mt-1 text-foreground-secondary">{formatOrderDate(order.created_at)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">Livraison prévue</dt>
              <dd className="mt-1 text-foreground-secondary"><OrderFact>{formatOrderDate(order.expected_delivery_date)}</OrderFact></dd>
            </div>
            {order.devis_count > 0 ? (
              <div>
                <dt className="text-xs text-muted-foreground">Documents</dt>
                <dd className="mt-1 text-foreground-secondary">{order.devis_count}</dd>
              </div>
            ) : null}
          </dl>

          <div className="mt-4 flex items-end justify-between gap-4 border-t border-border-subtle pt-4">
            <div className="min-w-0">
              <p className="text-xs text-muted-foreground">Total HT</p>
              <p className="mt-1 font-mono text-base font-semibold tabular-nums text-foreground">
                {formatEUR(order.total_ht_cents)}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {renderActions(order)}
              <Link
                href={`/dashboard/orders/${order.id}`}
                className={buttonVariants({ variant: "outline", size: "md" })}
                aria-label={`Ouvrir le bon ${order.reference}`}
              >
                Ouvrir
              </Link>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
