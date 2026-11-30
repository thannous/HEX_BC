/**
 * #620: what an order names outside its own company, as the member's read of the order sees it.
 *
 * The composite foreign keys of purchase_orders (20261130122750) make such an order impossible; this check keeps a
 * send from mailing an order to another company's supplier, or printing another company's site or affaire on it, if
 * one were ever read. A supplier or a site is visible to every member of its company: named but not readable, it is
 * another company's. An affaire is read by its owner, the admins and the directors only, so only an affaire read in
 * another company counts.
 */
export type OrderCompanyRead = {
  tenant_id: string;
  supplier_id: string | null;
  delivery_site_id: string | null;
  suppliers: { tenant_id: string } | null;
  delivery_sites: { tenant_id: string } | null;
  estimate_projects: { tenant_id: string } | null;
};

export type OrderParty = "supplier" | "delivery_site" | "affaire";

export function orderPartiesOutsideCompany(order: OrderCompanyRead): OrderParty[] {
  const outside: OrderParty[] = [];
  if (order.supplier_id && order.suppliers?.tenant_id !== order.tenant_id) outside.push("supplier");
  if (order.delivery_site_id && order.delivery_sites?.tenant_id !== order.tenant_id) outside.push("delivery_site");
  if (order.estimate_projects && order.estimate_projects.tenant_id !== order.tenant_id) outside.push("affaire");
  return outside;
}
