import Link from "next/link";
import { Fragment } from "react";
import { ChevronRightIcon } from "lucide-react";

import { PurchaseOrderStatusBadge } from "@/components/purchase-orders/PurchaseOrderStatusBadge";
import { RegisterTableScroll } from "@/components/ui/register-card";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

import { OrderFact } from "./OrderFact";
import {
  formatOrderDate,
  relatedName,
  orderDestination,
  type PurchaseOrderListRow,
} from "./orders-model";

const COLUMN_COUNT = 9;

type OrdersTableProps = {
  orders: PurchaseOrderListRow[];
  expandedOrderIds: ReadonlySet<string>;
  onToggleExpand: (orderId: string) => void;
  renderActions: (order: PurchaseOrderListRow) => React.ReactNode;
  renderExpanded: (order: PurchaseOrderListRow) => React.ReactNode;
  empty: React.ReactNode;
};

/** The order list from the tablet up: expandable rows with lines and attached quotes. */
export function OrdersTable({
  orders,
  expandedOrderIds,
  onToggleExpand,
  renderActions,
  renderExpanded,
  empty,
}: OrdersTableProps) {
  return (
    <div className="register-table-frame hidden md:block">
      <RegisterTableScroll label="Tableau des bons de commande">
        <table className="register-table" data-register="synthese">
          <thead>
            <tr>
              <th scope="col" className="w-12">
                <span className="sr-only">Détails</span>
              </th>
              <th scope="col">Référence</th>
              <th scope="col" data-fold-below="60">Création</th>
              <th scope="col">Fournisseur</th>
              <th scope="col" data-fold-below="60">Destination</th>
              <th scope="col" data-fold-below="48">Livraison prévue</th>
              <th scope="col">Statut</th>
              <th scope="col" data-figure>Total HT</th>
              <th scope="col">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {orders.length === 0 ? (
              <tr>
                <td colSpan={COLUMN_COUNT} className="whitespace-normal">
                  {empty}
                </td>
              </tr>
            ) : (
              orders.map((order) => {
                const isExpanded = expandedOrderIds.has(order.id);
                const detailsId = `order-details-${order.id}`;
                const delivery = formatOrderDate(order.expected_delivery_date);
                return (
                  <Fragment key={order.id}>
                    <tr>
                      <td>
                        <button
                          type="button"
                          className={cn("expand-button pointer-coarse:size-11", isExpanded && "expanded")}
                          onClick={() => onToggleExpand(order.id)}
                          aria-expanded={isExpanded}
                          aria-controls={isExpanded ? detailsId : undefined}
                          aria-label={`${isExpanded ? "Replier" : "Afficher"} le détail du bon ${order.reference}`}
                        >
                          <ChevronRightIcon aria-hidden="true" size={16} />
                        </button>
                      </td>
                      <td>
                        <Link
                          href={`/dashboard/orders/${order.id}`}
                          className="typo-data font-semibold text-foreground underline-offset-4 hover:underline"
                        >
                          {order.reference}
                        </Link>
                        <p data-unfold-below="60" className="text-xs text-muted-foreground">
                          {formatOrderDate(order.created_at)}
                        </p>
                      </td>
                      <td data-fold-below="60" className="typo-data">{formatOrderDate(order.created_at)}</td>
                      <td className="whitespace-normal font-medium text-foreground">
                        <OrderFact>{relatedName(order.suppliers)}</OrderFact>
                        <p data-unfold-below="60" className="text-xs font-normal text-muted-foreground">
                          <OrderFact>{orderDestination(order)}</OrderFact>
                        </p>
                        <p data-unfold-below="48" className="text-xs font-normal text-muted-foreground">
                          Livraison : <OrderFact>{delivery}</OrderFact>
                        </p>
                      </td>
                      <td data-fold-below="60" className="whitespace-normal">
                        <OrderFact>{orderDestination(order)}</OrderFact>
                      </td>
                      <td data-fold-below="48"><OrderFact>{delivery}</OrderFact></td>
                      <td>
                        <PurchaseOrderStatusBadge status={order.status} validated={Boolean(order.internal_validation_revision)} size="sm" />
                      </td>
                      <td data-figure>{formatEUR(order.total_ht_cents)}</td>
                      <td className="text-right">{renderActions(order)}</td>
                    </tr>

                    {isExpanded ? (
                      <tr className="expanded-content-row" id={detailsId}>
                        <td colSpan={COLUMN_COUNT} className="whitespace-normal">
                          <div className="expanded-content animate-expand-down">{renderExpanded(order)}</div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </RegisterTableScroll>
    </div>
  );
}
