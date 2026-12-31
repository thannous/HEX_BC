"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { SaveIcon } from "lucide-react";

import type { DeliverySiteCreateResult } from "@/components/DeliverySiteCreateModal";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { PurchaseOrderDocument } from "@/components/PurchaseOrderDocument";
import { userErrorMessage } from "@/lib/http/user-error-message";
import {
  deliveryModeOf,
  storedLineDocumentFields,
  storedOrderAffaire,
  type StoredOrderLineFields,
} from "@/lib/purchase-orders/order-lines";
import { PURCHASE_ORDER_DEFAULT_TAX_RATE_BP } from "@/lib/purchase-orders/line-kinds";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useUserContext } from "@/lib/auth/user-context";
import { euroInputFromCents } from "@/lib/money";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { assertCompletePurchaseOrderSnapshot } from "@/lib/purchase-orders/access";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

import { newDraftItem, type DraftItem } from "../../_components/draft-lines";
import { OrderDocumentViewport } from "../../_components/OrderDocumentViewport";
import { OrderFormActions } from "../../_components/OrderFormActions";
import type { ManualDelivery } from "@/lib/purchase-orders/delivery";
import { OrderDeliveryFields } from "../../_components/OrderDeliveryFields";
import { useDeliveryDateState } from "../../_components/use-delivery-date-state";
import { useDraftLines } from "../../_components/use-draft-lines";
import { useOrderPickers } from "../../_components/use-order-pickers";
import { useOrderSubmission } from "../../_components/use-order-submission";

type ExistingOrder = {
  document_template: unknown;
  id: string;
  /** The order's company: its pickers offer that company's suppliers and sites (#620). */
  tenant_id: string;
  reference: string;
  order_date: string;
  expected_delivery_date: string | null;
  notes: string | null;
  supplier_id: string;
  /** Null for an order made from a material request: its delivery mode says where it goes (TI-691). */
  delivery_site_id: string | null;
  manual_delivery: ManualDelivery | null;
  status: string;
  source_estimate_version_id: string | null;
  edit_revision: number;
  project_id: string | null;
  delivery_mode: string | null;
  delivery_sites: (DeliverySiteCreateResult & { is_active: boolean }) | null;
  estimate_projects: { name: string; site_address: string | null } | null;
  purchase_order_items: ExistingItem[];
};

type ExistingItem = StoredOrderLineFields & {
  checkout_group_id: string | null;
  id: string;
  product_id: string | null;
  reference: string | null;
  source_estimate_item_id: string | null;
  source_selected_supplier_price_id: string | null;
  is_source_linked: boolean;
  unit: string | null;
  price_unit: string | null;
  position: number;
  designation: string;
  quantity: number;
  unit_price_ht_cents: number;
  tax_rate_bp: number;
};

function existingItemToDraft(item: ExistingItem, fromRequestOrder: boolean): DraftItem {
  const shown = storedLineDocumentFields(item, { fromRequest: fromRequestOrder, onScreen: true });
  return {
    key: item.id,
    designation: item.designation,
    id: item.id,
    productId: item.product_id,
    reference: item.reference,
    sourceLinked: item.is_source_linked,
    checkoutCharge: Boolean(item.checkout_group_id),
    originalQuantity: item.quantity,
    originalUnitPriceCents: item.unit_price_ht_cents,
    originalUnit: item.unit,
    originalPriceUnit: item.price_unit,
    quantityInput: String(item.quantity),
    unitInput: item.unit ?? "",
    unitPriceEuros: euroInputFromCents(item.unit_price_ht_cents),
    taxRateInput: formatDecimalInput(item.tax_rate_bp / 100),
    lineKind: shown.lineKind,
    pricePer: shown.pricePer,
    fromRequest: Boolean(item.material_request_line_id),
    origin: shown.origin,
    imputation: shown.imputation,
  };
}

export default function EditOrderPage() {
  const params = useParams();
  const rawId = params?.["id"];
  const id = Array.isArray(rawId) ? rawId[0] : rawId;
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const { profile: userProfile } = useUserContext();

  const [supplierId, setSupplierId] = useState<string>("");
  const [delivery, setDelivery] = useState<ManualDelivery | null>(null);
  const [deliverySiteId, setDeliverySiteId] = useState<string>("");
  const deliveryDate = useDeliveryDateState();
  const resetDeliveryDate = deliveryDate.reset;
  const [notes, setNotes] = useState<string>("");
  const { items, orderTotals, totalsError, documentItems, orderLines, resetLines, ...lineActions } = useDraftLines();
  const [orderDate, setOrderDate] = useState<string>("");
  const [reference, setReference] = useState<string>("");
  const { pending: saving, receipt, submitOrder, formError, setFormError } = useOrderSubmission();
  const [initializedId, setInitializedId] = useState<string | null>(null);
  const initialized = initializedId === id;
  const [expectedRevision, setExpectedRevision] = useState<number | null>(null);
  const [revisionConflict, setRevisionConflict] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!id) throw new Error("Identifiant du bon de commande manquant.");
    const { data, error } = await supabase
      .from("purchase_orders")
      // Kept in step with the critical campaign's read guard (e2e/army/critical/owned-purchase-reads.ts).
      .select("id, tenant_id, document_template, reference, order_date, expected_delivery_date, notes, supplier_id, delivery_site_id, manual_delivery, status, source_estimate_version_id, edit_revision, project_id, delivery_mode, delivery_sites!purchase_orders_delivery_site_id_fkey(id, name, project_code, address, postal_code, city, contact_name, contact_phone, is_active), estimate_projects!purchase_orders_project_id_fkey(name, site_address), purchase_order_items!purchase_order_items_purchase_order_id_fkey(id, product_id, reference, source_estimate_item_id, source_selected_supplier_price_id, is_source_linked, designation, quantity, unit, price_unit, unit_price_ht_cents, tax_rate_bp, position, line_kind, price_per, checkout_group_id, imputation, overhead_category, material_request_line_id, material_request_lines!purchase_order_items_material_request_line_id_fkey(position, request_id, material_requests(project_id, requested_on)))")
      .eq("id", id)
      .single();

    if (error) throw error;
    const stored = data as unknown as ExistingOrder;
    await assertCompletePurchaseOrderSnapshot(supabase, id, stored.edit_revision, stored.purchase_order_items.length);
    const { readOrderTemplate } = await import("@/lib/purchase-orders/templates");
    return { ...stored, template: readOrderTemplate(stored.document_template) };
  }, [supabase, id]);

  const { data: order, error: orderError, isLoading: isOrderLoading, isValidating: isOrderValidating } = useSWR(
    id ? `edit-order-${id}` : null,
    fetchOrder,
    { revalidateOnFocus: false, revalidateOnReconnect: false }
  );

  useEffect(() => {
    if (!id || !order || order.id !== id || initialized || isOrderValidating || orderError) return;
    let canceled = false;
    const orderItems = [...order.purchase_order_items].sort((left, right) => left.position - right.position);
    const editableItems = orderItems.filter((item) => !item.checkout_group_id);
    const firstTaxRateBp = editableItems[0]?.tax_rate_bp;
    const commonTaxRateBp = editableItems.every((item) => item.tax_rate_bp === firstTaxRateBp)
      ? firstTaxRateBp
      : undefined;

    queueMicrotask(() => {
      if (canceled) return;
      setSupplierId(order.supplier_id);
      setDeliverySiteId(order.delivery_site_id ?? "");
      setDelivery(order.manual_delivery ?? null);
      resetDeliveryDate(order.expected_delivery_date);
      setNotes(order.notes ?? "");
      setOrderDate(order.order_date);
      setReference(order.reference);
      resetLines(
        orderItems.length > 0
          ? orderItems.map((item) => existingItemToDraft(item, order.project_id !== null && !order.manual_delivery))
          : [newDraftItem()],
        commonTaxRateBp ?? PURCHASE_ORDER_DEFAULT_TAX_RATE_BP
      );
      setExpectedRevision(order.edit_revision);
      setRevisionConflict(false);
      setFormError(null);
      setInitializedId(id);
    });
    return () => { canceled = true; };
  }, [id, order, initialized, isOrderValidating, orderError, resetDeliveryDate, resetLines, setFormError]);

  const isDraft = order?.status === "draft";
  // TI-691: an order made from a material request is for its affaire and keeps the retained quote's supplier.
  const fromRequestOrder = Boolean(order?.project_id && !order.manual_delivery);
  const deliveryMode = order && !order.delivery_site_id ? deliveryModeOf(order.delivery_mode) : null;
  const supplierReadOnly = Boolean(
    order?.source_estimate_version_id || order?.purchase_order_items.some((item) => item.is_source_linked) || fromRequestOrder
  );

  const { suppliers, sites: activeSites, error: pickersError, isLoading: isPickersLoading } = useOrderPickers(supabase, order?.tenant_id);

  const loadError = orderError ?? pickersError;
  const isLoading = isPickersLoading || isOrderLoading || isOrderValidating;

  // The pickers offer active sites only. The order's own site, archived since, stays shown and kept.
  const storedSite = order?.delivery_sites;
  const sites = useMemo(
    () => storedSite && !activeSites.some((site) => site.id === storedSite.id)
      ? [{ ...storedSite, name: storedSite.is_active ? storedSite.name : `${storedSite.name} (archivé)` }, ...activeSites]
      : activeSites,
    [activeSites, storedSite],
  );

  const selectedSupplier = suppliers.find(s => s.id === supplierId) ?? null;

  const selectedSite = sites.find((site) => site.id === deliverySiteId) ?? null;

  async function onSaveOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    if (saving || revisionConflict) return;

    if (!Number.isSafeInteger(expectedRevision) || expectedRevision === null || expectedRevision < 0) {
      setFormError("Rechargez la commande pour vérifier sa version avant d'enregistrer.");
      return;
    }

    if (!id) {
      setFormError("Identifiant du bon de commande manquant.");
      return;
    }

    if (!isDraft) {
      setFormError("Seuls les bons de commande en brouillon peuvent être modifiés.");
      return;
    }

    // An order made from a request belongs to its affaire: it needs no site, even when the request named no place.
    if (!supplierId || (!delivery && !deliverySiteId && !deliveryMode && !fromRequestOrder)) {
      setFormError("Sélectionnez un fournisseur et un chantier.");
      return;
    }

    if (delivery && (!delivery.address.trim() || delivery.address.length > 1000)) {
      setFormError("Précisez le lieu de livraison ou de retrait en 1 000 caractères maximum.");
      return;
    }
    if (totalsError) {
      setFormError(totalsError);
      return;
    }

    const cleanedItems = orderLines();

    if (cleanedItems.length === 0) {
      setFormError("Ajoutez au moins une ligne de commande.");
      return;
    }

    await submitOrder({
      method: "PUT",
      id,
      onConflict: () => setRevisionConflict(true),
      body: {
        expectedRevision,
        supplierId,
        // Without a site, the order keeps its delivery mode: no site is sent.
        ...(deliverySiteId ? { deliverySiteId } : {}),
        ...(delivery ? { manualDelivery: delivery } : {}),
        expectedDeliveryDate: deliveryDate.payloadValue,
        notes: notes.trim() || null,
        items: cleanedItems,
      },
    });
  }

  if (receipt) return receipt;

  const detailHref = id ? `/dashboard/orders/${id}` : "/dashboard/orders";
  const displayReference = reference || order?.reference || "";
  const breadcrumbs = [
    { label: "Bons de commande", href: "/dashboard/orders" },
    ...(displayReference ? [{ label: displayReference, href: detailHref }] : []),
    { label: "Modifier" },
  ];

  // Only draft orders can be edited.
  if (order && !isDraft) {
    return (
      <div className="animate-fade-in">
        <PageHeader
          breadcrumbs={breadcrumbs}
          title="Modifier"
        />
        <Alert variant="warning">
          <AlertTitle>Ce bon n&apos;est plus modifiable.</AlertTitle>
          <AlertDescription>
            <Link href={detailHref} className="font-medium text-primary underline underline-offset-4">
              Retour au bon de commande
            </Link>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={breadcrumbs}
        title={displayReference ? "Modifier" : "Modifier le bon de commande"}
      />

      {loadError ? (
        <Alert variant="danger" className="mb-4">
          {userErrorMessage(loadError, "Impossible de charger le bon de commande.")}
        </Alert>
      ) : null}

      {isLoading ? <LoadingState label="Chargement du bon de commande…" className="py-4" /> : null}

      {initialized && !orderError && !isOrderValidating ? (
        <form noValidate id="order-form" onSubmit={onSaveOrder} aria-label={`Modifier le bon de commande ${reference}`}>
          {items.some((item) => item.sourceLinked) ? (
            <p className="mb-4 text-sm text-muted-foreground">
              Retirer une ligne ne remet pas le besoin à commander.
            </p>
          ) : null}
          {items.some((item) => item.fromRequest) ? (
            <p className="mb-4 text-sm text-muted-foreground">
              Les prix viennent du devis retenu.
            </p>
          ) : null}
          <fieldset className="min-w-0" disabled={saving}>
            <OrderDocumentViewport className="max-w-[210mm]" label={`Bon de commande ${reference} en cours de modification`}>
              <PurchaseOrderDocument
                template={order?.template}
                editable={true}
                issuerName={userProfile?.full_name ?? "Chargement…"}
                issuerRole={userProfile?.job_title ?? ""}
                issuerPhone={userProfile?.phone ?? undefined}
                issuerEmail={userProfile?.work_email ?? undefined}
                orderDate={orderDate || new Date().toISOString()}
                reference={reference}
                supplier={selectedSupplier}
                supplierId={supplierId}
                supplierReadOnly={supplierReadOnly}
                supplierReadOnlyNote={fromRequestOrder ? "Fournisseur du devis retenu pour la demande" : undefined}
                onSupplierChange={setSupplierId}
                supplierOptions={suppliers}
                deliveryEditor={delivery && <>
                  {!order?.project_id && <p className="mb-2 text-sm font-semibold">Frais généraux</p>}
                  <OrderDeliveryFields value={delivery} change={setDelivery} sites={sites} />
                </>}
                deliverySite={selectedSite}
                deliverySiteId={deliverySiteId}
                affaire={storedOrderAffaire(order?.estimate_projects)}
                deliveryMode={deliveryMode}
                onAmountLineAdd={order?.project_id ? lineActions.addAmountItem : undefined}
                onDeliverySiteChange={setDeliverySiteId}
                siteOptions={sites}
                expectedDeliveryDate={deliveryDate.documentValue}
                onExpectedDeliveryDateChange={deliveryDate.onDocumentChange}
                notes={notes}
                onNotesChange={setNotes}
                items={documentItems}
                onItemChange={lineActions.handleItemChange}
                onItemRemove={lineActions.removeItem}
                onItemAdd={lineActions.addItem}
                onApplyTaxRate={lineActions.applyTaxRate}
                totalHtCents={orderTotals.totalHtCents}
                totalTaxCents={orderTotals.totalTaxCents}
                totalTtcCents={orderTotals.totalTtcCents}
                totalsPending={totalsError !== null}
              />
            </OrderDocumentViewport>
          </fieldset>

          {revisionConflict ? (
            <Alert variant="warning" className="mb-4" action={(
              <Button type="button" size="sm" variant="outline" onClick={() => window.location.reload()}>Recharger la commande</Button>
            )}>
              <AlertTitle>Cette commande a changé depuis votre ouverture.</AlertTitle>
              <AlertDescription>
                Recharger remplacera votre saisie par la dernière version enregistrée.
              </AlertDescription>
            </Alert>
          ) : null}

          <OrderFormActions
            cancelHref={detailHref}
            submitLabel="Enregistrer"
            submitIcon={<SaveIcon aria-hidden="true" />}
            loading={saving}
            disabled={isLoading || revisionConflict || totalsError !== null}
            validationMessage={totalsError}
            error={formError}
          />
        </form>
      ) : null}
    </div>
  );
}
