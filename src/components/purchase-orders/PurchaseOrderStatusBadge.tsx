import { Badge, type BadgeProps } from "@/components/ui/badge";
import { PURCHASE_ORDER_STATUS_LABELS, PURCHASE_ORDER_STATUS_VARIANTS, type OrderStatus } from "@/lib/purchase-orders/lifecycle";

/**
 * The status of a purchase order as a tag, on the orders and on a material request: `size="sm"` in a table, the default
 * size beside a title. `validated` says a draft approved in the company, « Validée en interne ». A status this version
 * of the app does not know is shown as the server wrote it.
 */
export function PurchaseOrderStatusBadge({ status, validated = false, ...props }: Readonly<{
  status: string;
  validated?: boolean;
}> & Omit<BadgeProps, "variant" | "children">) {
  if (status === "draft" && validated) return <Badge variant="success" {...props}>Validée en interne</Badge>;
  if (!Object.hasOwn(PURCHASE_ORDER_STATUS_LABELS, status)) return <Badge variant="neutral" {...props}>{status}</Badge>;
  const known = status as OrderStatus;
  return <Badge variant={PURCHASE_ORDER_STATUS_VARIANTS[known]} {...props}>{PURCHASE_ORDER_STATUS_LABELS[known]}</Badge>;
}
