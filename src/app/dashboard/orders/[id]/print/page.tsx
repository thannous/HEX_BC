import { notFound } from "next/navigation";

import { idParamsSchema } from "@/lib/http/request";
import Link from "next/link";

import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/PrintButton";
import { PrintTitle } from "@/components/PrintTitle";
import { PurchaseOrderDocument } from "@/components/PurchaseOrderDocument";
import { Badge } from "@/components/ui/badge";
import { Alert } from "@/components/ui/alert";
import { assertCompletePurchaseOrderSnapshot } from "@/lib/purchase-orders/access";
import { createSupabaseServerClient } from "@/lib/supabase/server";

import { readOrderTemplate } from "@/lib/purchase-orders/templates";
import { OrderDocumentViewport } from "../../_components/OrderDocumentViewport";
import { formatFilenameDate, sanitizeDownloadFilename } from "@/lib/download-filename";
import { orderDocument, type StoredOrder } from "../../_components/order-document";

export default async function OrderPrintPage({
  params,
  searchParams,
}: Readonly<{
  params: Promise<{ id: string }>;
  searchParams?: Promise<{ print?: string }>;
}>) {
  const { id } = await params;
  if (!idParamsSchema.safeParse({ id }).success) notFound();
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const autoPrint =
    resolvedSearchParams?.print === "1" ||
    resolvedSearchParams?.print === "true";
  const supabase = await createSupabaseServerClient();

  const { data: orderData, error: orderError } = await supabase
    .from("purchase_orders")
    .select(
      "id, document_template, edit_revision, internal_validation_revision, document_filename, reference, order_number, status, order_date, expected_delivery_date, notes, total_ht_cents, total_tax_cents, total_ttc_cents, currency, project_id, manual_delivery, delivery_mode, estimate_projects!purchase_orders_project_id_fkey ( name, site_address ), suppliers!purchase_orders_supplier_id_fkey ( name, address, city, postal_code, country, email, phone, contact_name, siret, vat_number, payment_terms ), delivery_sites!purchase_orders_delivery_site_id_fkey ( name, project_code, address, city, postal_code, contact_name, contact_phone ), profiles ( full_name, job_title, phone, work_email ), purchase_order_items!purchase_order_items_purchase_order_id_fkey(id, designation, reference, quantity, unit, price_unit, unit_price_ht_cents, tax_rate_bp, line_total_ht_cents, position, line_kind, price_per)"
    )
    .eq("id", id)
    .single();

  if (orderError || !orderData) {
    notFound();
  }

  const order = orderData as unknown as StoredOrder;
  const template = readOrderTemplate(order.document_template);
  try {
    await assertCompletePurchaseOrderSnapshot(supabase, id, order.edit_revision, order.purchase_order_items.length);
  } catch (error) {
    return (
      <div className="mx-auto max-w-5xl">
        <PageHeader title="Lecture du bon de commande interrompue" />
        <Alert variant="danger">
          {error instanceof Error ? error.message : "Lecture incomplète ou modifiée. Rechargez la commande."}
        </Alert>
        <Link href="/dashboard/orders" className="mt-4 inline-block text-sm font-medium text-primary underline">
          Retour à la liste des commandes
        </Link>
      </div>
    );
  }

  const { documentProps } = orderDocument(order, { onScreen: false });
  const supplierName = documentProps.supplier?.name ?? "fournisseur";
  const orderNumberLabel = order.reference || String(order.order_number);
  const projectCode = documentProps.deliverySite?.project_code ?? "";
  const orderDate = formatFilenameDate(order.order_date);
  const rawTitle = [supplierName, orderNumberLabel, projectCode, orderDate]
    .filter(Boolean)
    .join("_");
  const draft = order.status === "draft" && order.internal_validation_revision !== order.edit_revision
    && (await supabase.rpc("document_naming_enabled")).data !== false;
  const printTitle = draft ? "BROUILLON_" + sanitizeDownloadFilename(orderNumberLabel) : order.document_filename?.replace(/\.pdf$/i, "") ?? sanitizeDownloadFilename(rawTitle);

  return (
    <div className="mx-auto max-w-5xl print:max-w-none">
      <PrintTitle title={printTitle} />
      <PageHeader
        className="no-print"
        breadcrumbs={[
          { label: "Bons de commande", href: "/dashboard/orders" },
          { label: order.reference, href: `/dashboard/orders/${order.id}` },
          { label: "Impression" },
        ]}
        title="Aperçu avant impression"
        meta={
          <Badge variant="outline" className="font-mono">
            {order.reference}
          </Badge>
        }
        actions={<PrintButton autoPrint={autoPrint} />}
      />

      <OrderDocumentViewport label={`Bon de commande ${order.reference}, aperçu avant impression`}>
        <PurchaseOrderDocument
          {...documentProps}
          template={template}
          reference={draft ? `BROUILLON · ${order.reference}` : order.reference}
        />
      </OrderDocumentViewport>
    </div>
  );
}
