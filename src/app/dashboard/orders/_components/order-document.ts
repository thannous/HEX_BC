import type { DeliverySiteData, PurchaseOrderDocumentProps, SupplierData } from "@/components/PurchaseOrderDocument";
import { manualDeliverySite, type ManualDelivery } from "@/lib/purchase-orders/delivery";
import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";
import {
  deliveryModeOf,
  storedLineDocumentFields,
  storedOrderAffaire,
  type StoredOrderLineFields,
} from "@/lib/purchase-orders/order-lines";

type Supplier = {
  name: string;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  country: string | null;
  email: string | null;
  phone: string | null;
  contact_name: string | null;
  siret: string | null;
  vat_number: string | null;
  payment_terms: string | null;
};

type DeliverySite = {
  name: string;
  project_code: string | null;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  contact_name: string | null;
  contact_phone: string | null;
};

type UserProfile = {
  full_name: string;
  job_title: string | null;
  phone: string | null;
  work_email: string | null;
};

export type StoredOrder<Line = StoredOrderItem> = {
  document_template: unknown;
  id: string;
  edit_revision: number;
  internal_validation_revision: number | null;
  document_filename: string | null;
  reference: string;
  order_number: number;
  status: OrderStatus;
  order_date: string;
  expected_delivery_date: string | null;
  notes: string | null;
  total_ht_cents: number;
  total_tax_cents: number;
  total_ttc_cents: number;
  currency: string;
  suppliers: Supplier | null;
  delivery_sites: DeliverySite | null;
  profiles: UserProfile | null;
  /** TI-691: the affaire of an order made from a material request, and how it is delivered without a site. */
  project_id: string | null;
  manual_delivery: ManualDelivery | null;
  delivery_mode: string | null;
  estimate_projects: { name: string; site_address: string | null } | null;
  purchase_order_items: Line[];
};

export type StoredOrderItem = StoredOrderLineFields & {
  id: string;
  designation: string;
  reference: string | null;
  quantity: number;
  unit: string | null;
  price_unit: string | null;
  unit_price_ht_cents: number;
  tax_rate_bp: number;
  line_total_ht_cents: number;
  position: number;
};

/** Only documentProps go to the document. The supplier's copy omits internal request links and imputations. */
export function orderDocument<Line extends StoredOrderItem>(
  order: StoredOrder<Line>,
  { onScreen }: { onScreen: boolean },
) {
  const fromRequest = order.project_id !== null && !order.manual_delivery;
  const items = [...order.purchase_order_items].sort((left, right) => left.position - right.position);
  const supplierDb = order.suppliers;
  const deliverySiteDb = order.manual_delivery ? manualDeliverySite(order.manual_delivery) : order.delivery_sites;
  const userProfile = order.profiles;

  const supplier: SupplierData | null = supplierDb
    ? {
        name: supplierDb.name,
        address: supplierDb.address,
        postal_code: supplierDb.postal_code,
        city: supplierDb.city,
        contact_name: supplierDb.contact_name,
        phone: supplierDb.phone,
        email: supplierDb.email,
      }
    : null;

  const deliverySite: DeliverySiteData | null = deliverySiteDb
    ? {
        name: deliverySiteDb.name,
        project_code: deliverySiteDb.project_code,
        address: deliverySiteDb.address,
        postal_code: deliverySiteDb.postal_code,
        city: deliverySiteDb.city,
        contact_name: deliverySiteDb.contact_name,
        contact_phone: deliverySiteDb.contact_phone,
      }
    : null;

  const orderItems = items.map((item) => ({
    key: item.id,
    designation: item.designation,
    reference: item.reference,
    quantity: item.quantity,
    unit: item.unit,
    priceUnit: item.price_unit,
    unitPriceHtCents: item.unit_price_ht_cents,
    taxRateBp: item.tax_rate_bp,
    lineTotalHtCents: item.line_total_ht_cents,
    ...storedLineDocumentFields(item, { fromRequest, onScreen }),
  }));

  const documentProps = {
    editable: false,
    issuerName: userProfile?.full_name ?? "Utilisateur",
    issuerRole: userProfile?.job_title ?? "",
    issuerPhone: userProfile?.phone ?? undefined,
    issuerEmail: userProfile?.work_email ?? undefined,
    orderDate: order.order_date,
    supplier,
    deliverySite,
    affaire: storedOrderAffaire(order.estimate_projects),
    deliveryMode: deliveryModeOf(order.delivery_mode),
    expectedDeliveryDate: order.expected_delivery_date,
    notes: order.notes,
    items: orderItems,
    totalHtCents: order.total_ht_cents,
    totalTaxCents: order.total_tax_cents,
    totalTtcCents: order.total_ttc_cents,
  } satisfies PurchaseOrderDocumentProps;

  return { documentProps, items, fromRequest };
}
