import { createFakeSupabase, fakeMembership, type FakeRow, type FakeRpcHandler, type FakeSupabaseOptions } from "@/lib/material-requests/server.test-utils";

export const TENANT = "10000000-0000-4000-8000-000000000001";
const ADMIN = "20000000-0000-4000-8000-000000000001";
const PROJECT = "30000000-0000-4000-8000-000000000001";
export const VERSION = "50000000-0000-4000-8000-000000000001";
const KEPT_SUPPLIER = "40000000-0000-4000-8000-000000000001";
const WITHDRAWN_SUPPLIER = "40000000-0000-4000-8000-000000000002";
export const ELBOW = "90000000-0000-4000-8000-000000000001";
export const ELBOW_REFERENCE_ONLY = "90000000-0000-4000-8000-000000000002";
/** The FO family these articles declare. */
export const ELBOW_FAMILY = "e0000000-0000-4000-8000-000000000001";
const KEPT_ITEM = "b0000000-0000-4000-8000-000000000001";
const WITHDRAWN_ITEM = "b0000000-0000-4000-8000-000000000002";
export const KEPT_PRICE = "c0000000-0000-4000-8000-000000000001";
export const WITHDRAWN_PRICE = "c0000000-0000-4000-8000-000000000002";
export const LINE = "d0000000-0000-4000-8000-000000000001";

export const revision = "2026-11-10T08:00:00Z";
export const savedLine = {
  id: LINE, tenant_id: TENANT, version_id: VERSION, item_type: "line", title: "Coude 90° inox DN 50", quantity: 4,
  description: "u", unit_code: null, selected_supplier_price_id: WITHDRAWN_PRICE, unit_price_ht_cents: 2000, fo_price_origin: null,
};

function product(id: string, designation: string, unitPriceCents: number): FakeRow {
  return {
    id, tenant_id: TENANT, designation, reference: null, product_type: "Coude", material: "Inox 304L",
    // The article's family, embedded as the reads ask for it: read in the company of the article.
    supply_types: { id: ELBOW_FAMILY, tenant_id: TENANT, name: "Raccord" },
    grade: null, dimensions: "DN 50", standard: null, unit: "u", unit_price_cents: unitPriceCents,
    updated_at: "2026-11-01T08:00:00.000Z", reference_transport_mode: null, catalogue_status: "validated", is_active: true,
  };
}

function price(id: string, supplierId: string, itemId: string, cents: number, itemActive: boolean): FakeRow {
  return {
    id, tenant_id: TENANT, supplier_id: supplierId, product_id: ELBOW, supplier_catalog_item_id: itemId,
    supplier_sku: `SKU-${cents}`, unit: "u", unit_price_cents: cents, zero_price_kind: null, transport_mode: null,
    estimate_unit_code: null, estimate_units_per_purchase_unit: null, purchase_rounding: null, currency: "EUR",
    min_quantity: 1, valid_from: null, valid_to: null, notes: null,
    updated_at: "2026-11-10T08:00:00.000Z", created_at: "2026-11-10T08:00:00.000Z",
    // The price row stays active when its supplier is withdrawn from the article: only the item says it.
    is_active: true,
    supplier_catalog_items: { supplier_sku: `SKU-${cents}`, product_url: null, is_active: itemActive },
    products: { catalogue_status: "validated", is_active: true },
  };
}

// What read_catalogue_titles returns, from the same rows as the tables: supabase/tests/database/catalogue-titles-read-once.test.sql
// compares the function with the tables themselves.
const readCatalogueTitles: FakeRpcHandler = (_args, tables) => ({ data: {
  products: tables.products.map((row) => ({ ...row, family: (row.supply_types as { name: string } | null)?.name ?? null })),
  suppliers: tables.suppliers,
  offers: tables.supplier_pricebook.map((row) => ({ row, item: row.supplier_catalog_items as { supplier_sku: string; is_active: boolean } }))
    .filter(({ item }) => item.is_active).map(({ row, item }) => ({ ...row, item_sku: item.supplier_sku })),
} });

export function supplierComparisonDatabase(withdrawn: boolean, beforeRead?: FakeSupabaseOptions["beforeRead"]) {
  return createFakeSupabase({
    beforeRead,
    userId: ADMIN,
    rpc: { read_catalogue_titles: readCatalogueTitles },
    tables: {
      tenant_memberships: [fakeMembership(ADMIN, TENANT, "admin")],
      estimate_versions: [{
        id: VERSION, tenant_id: TENANT, updated_at: revision, project_id: PROJECT, status: "draft", currency: "EUR", max_section_depth: 2,
        estimate_projects: { id: PROJECT, tenant_id: TENANT, user_id: ADMIN, name: "Affaire fictive", is_archived: false },
      }],
      estimate_items: [{ ...savedLine }],
      products: [
        product(ELBOW, "Coude 90° inox DN 50", 1200),
        // No supplier item at all: suggested by its reference price only.
        product(ELBOW_REFERENCE_ONLY, "Coude 90° inox DN 50 soudé", 2000),
      ],
      suppliers: [
        { id: KEPT_SUPPLIER, tenant_id: TENANT, name: "Fournisseur Gardé", is_active: true },
        { id: WITHDRAWN_SUPPLIER, tenant_id: TENANT, name: "Fournisseur Retiré", is_active: true },
      ],
      supplier_catalog_items: [
        { id: KEPT_ITEM, tenant_id: TENANT, product_id: ELBOW, supplier_id: KEPT_SUPPLIER, is_active: true },
        { id: WITHDRAWN_ITEM, tenant_id: TENANT, product_id: ELBOW, supplier_id: WITHDRAWN_SUPPLIER, is_active: !withdrawn },
      ],
      supplier_pricebook: [
        price(KEPT_PRICE, KEPT_SUPPLIER, KEPT_ITEM, 1500, true),
        // The cheapest offer: the one a suggestion would take first.
        price(WITHDRAWN_PRICE, WITHDRAWN_SUPPLIER, WITHDRAWN_ITEM, 900, !withdrawn),
      ],
      dpgf_catalogue_links: [],
    },
  });
}
