export type OwnedPurchaseOrder = {
  orderId: string;
  projectId: string;
  versionId: string;
  /** Recorded in the evidence when the journey knows it; the guard does not read it. */
  tenantId?: string;
};

// The purchase editor's own read (src/app/dashboard/orders/[id]/edit/page.tsx), as supabase-js sends it: since
// TI-691 it also reads the affaire, the delivery mode and, per line, its kind, lot, imputation and request line; since
// #620 its company, whose suppliers and sites alone its pickers read (src/app/dashboard/orders/_components/order-pickers.ts);
// and its own site, which the pickers leave out once archived.
const ORDER_COLUMNS = "id,tenant_id,document_template,reference,order_date,expected_delivery_date,notes,supplier_id,delivery_site_id,manual_delivery,status,source_estimate_version_id,edit_revision,project_id,delivery_mode,delivery_sites!purchase_orders_delivery_site_id_fkey(id,name,project_code,address,postal_code,city,contact_name,contact_phone,is_active),estimate_projects!purchase_orders_project_id_fkey(name,site_address),purchase_order_items!purchase_order_items_purchase_order_id_fkey(id,product_id,reference,source_estimate_item_id,source_selected_supplier_price_id,is_source_linked,designation,quantity,unit,price_unit,unit_price_ht_cents,tax_rate_bp,position,line_kind,price_per,checkout_group_id,imputation,overhead_category,material_request_line_id,material_request_lines!purchase_order_items_material_request_line_id_fkey(position,request_id,material_requests(project_id,requested_on)))";

// The pickers' company filter: one company, whichever (it only narrows what row policies already show).
const COMPANY_FILTER = /^eq\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function exactQuery(url: URL, expected: Record<string, string>) {
  const entries = [...url.searchParams];
  return entries.length === Object.keys(expected).length && entries.every(([key, value]) =>
    url.searchParams.getAll(key).length === 1 && value === expected[key]);
}

// Used only behind the common guard's allowlisted loopback-origin check.
// The register is filled after the returned draft ID is verified through RLS.
export function allowsOwnedPurchaseRead(
  url: URL,
  method: string,
  estimates: Array<{ projectId: string; versionId: string }>,
  orders: OwnedPurchaseOrder[],
) {
  const company = url.searchParams.get("tenant_id") ?? "";
  // The hub needs this exact lookup before creating the order. Keep its older
  // exception bounded too, so it cannot admit another purchase-editor query.
  // Since #620 it reads the active company's sites only (src/components/affaires/AffaireOrderDraftsPanel.tsx).
  if (method === "GET" && url.pathname === "/rest/v1/delivery_sites" && estimates.length > 0 &&
      COMPANY_FILTER.test(company) &&
      exactQuery(url, { select: "id,name,project_code,address,postal_code,city,contact_name,contact_phone,updated_at",
        tenant_id: company, is_active: "eq.true", order: "name.asc" })) return true;
  const owned = orders.filter(order => estimates.some(estimate =>
    estimate.projectId === order.projectId && estimate.versionId === order.versionId));
  if (!owned.length) return false;
  if (method === "HEAD" && url.pathname === "/rest/v1/purchase_order_items") {
    return owned.some(order => exactQuery(url, { select: "id", purchase_order_id: `eq.${order.orderId}` }));
  }
  if (method !== "GET") return false;
  if (url.pathname === "/rest/v1/purchase_orders") {
    return owned.some(order => [ORDER_COLUMNS, "edit_revision"].some(select =>
      exactQuery(url, { select, id: `eq.${order.orderId}` })));
  }
  if (!COMPANY_FILTER.test(company)) return false;
  if (url.pathname === "/rest/v1/suppliers") {
    return exactQuery(url, { select: "id,name,address,postal_code,city,contact_name,phone,email,siret,vat_number,payment_terms",
      tenant_id: company, is_active: "eq.true", order: "name.asc" });
  }
  if (url.pathname === "/rest/v1/delivery_sites") {
    return exactQuery(url, { select: "id,name,project_code,address,postal_code,city,contact_name,contact_phone",
      tenant_id: company, is_active: "eq.true", order: "name.asc" });
  }
  return false;
}
