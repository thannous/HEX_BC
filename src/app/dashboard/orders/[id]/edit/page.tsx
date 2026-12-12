"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { SaveIcon } from "lucide-react";

import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import {
  PURCHASE_ORDER_TAX_RATE_ERROR,
  PurchaseOrderDocument,
  type OrderItemData,
  type SupplierData,
  type DeliverySiteData,
} from "@/components/PurchaseOrderDocument";
import {
  deliveryModeOf,
  orderLineTotals,
  orderTotalsOf,
  storedLineDocumentFields,
  storedOrderAffaire,
  type StoredOrderLineFields,
} from "@/lib/purchase-orders/order-lines";
import {
  PURCHASE_ORDER_AMOUNT_LINE_UNIT,
  PURCHASE_ORDER_DEFAULT_TAX_RATE_BP,
  type PurchaseOrderAmountKind,
  type PurchaseOrderLineKind,
} from "@/lib/purchase-orders/line-kinds";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { useUserContext } from "@/lib/auth/user-context";
import { euroInputFromCents, parseEuroToCents } from "@/lib/money";
import { formatDecimalInput, parseRateBp } from "@/lib/numeric-input/parsers";
import { parseOrderQuantityInput } from "@/lib/purchase-orders/quantities";
import { assertCompletePurchaseOrderSnapshot } from "@/lib/purchase-orders/access";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

import { OrderDocumentViewport } from "../../_components/OrderDocumentViewport";
import { OrderFormActions } from "../../_components/OrderFormActions";
import type { ManualDelivery } from "@/lib/purchase-orders/delivery";
import { OrderDeliveryFields } from "../../_components/OrderDeliveryFields";
import { useDeliveryDateState } from "../../_components/use-delivery-date-state";
import { orderSitesKey, orderSuppliersKey, readOrderSites, readOrderSuppliers } from "../../_components/order-pickers";

type SupplierOption = SupplierData & { id: string };

type SiteOption = {
  id: string;
  name: string;
  project_code: string | null;
  address: string | null;
  postal_code: string | null;
  city: string | null;
  contact_name: string | null;
  contact_phone: string | null;
};

type DraftItem = {
  key: string;
  id: string | null;
  productId: string | null;
  reference: string | null;
  sourceLinked: boolean;
  checkoutCharge: boolean;
  originalQuantity: number | null;
  originalUnitPriceCents: number | null;
  originalUnit: string | null;
  originalPriceUnit: string | null;
  designation: string;
  quantityInput: string;
  unitInput: string;
  unitPriceEuros: string;
  taxRateInput: string;
  /** TI-691: an article, the supplier's shipping, or a global discount (an amount, without quantity or unit). */
  lineKind: PurchaseOrderLineKind;
  /** TI-691: the price is for this many units. */
  pricePer: number;
  /** TI-691: a line of a material request; its price is the retained quote's and its unit the request's. */
  fromRequest: boolean;
  origin: { href: string; label: string } | null;
  imputation: string | null;
};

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

function newDraftItem(taxRateBp = PURCHASE_ORDER_DEFAULT_TAX_RATE_BP): DraftItem {
  return {
    key: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    id: null,
    productId: null,
    reference: null,
    sourceLinked: false,
    checkoutCharge: false,
    originalQuantity: null,
    originalUnitPriceCents: null,
    originalUnit: null,
    originalPriceUnit: null,
    designation: "",
    quantityInput: "1",
    unitInput: "",
    unitPriceEuros: "",
    taxRateInput: formatDecimalInput(taxRateBp / 100),
    lineKind: "article",
    pricePer: 1,
    fromRequest: false,
    origin: null,
    imputation: null,
  };
}

const AMOUNT_LINE_DESIGNATIONS: Record<PurchaseOrderAmountKind, string> = {
  shipping: "Frais de port",
  discount: "Remise",
};

/** The supplier's shipping, or a global discount: an amount imputed to the order's affaire, typed by the office. */
function newAmountItem(kind: PurchaseOrderAmountKind, taxRateBp: number): DraftItem {
  return {
    ...newDraftItem(taxRateBp),
    designation: AMOUNT_LINE_DESIGNATIONS[kind],
    lineKind: kind,
    imputation: "Affaire",
  };
}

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
  const router = useRouter();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const { profile: userProfile } = useUserContext();

  const [supplierId, setSupplierId] = useState<string>("");
  const [delivery, setDelivery] = useState<ManualDelivery | null>(null);
  const [deliverySiteId, setDeliverySiteId] = useState<string>("");
  const deliveryDate = useDeliveryDateState();
  const resetDeliveryDate = deliveryDate.reset;
  const [notes, setNotes] = useState<string>("");
  const [items, setItems] = useState<DraftItem[]>([]);
  const [newLineTaxRateBp, setNewLineTaxRateBp] = useState(PURCHASE_ORDER_DEFAULT_TAX_RATE_BP);
  const [orderDate, setOrderDate] = useState<string>("");
  const [reference, setReference] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [initializedId, setInitializedId] = useState<string | null>(null);
  const initialized = initializedId === id;
  const [expectedRevision, setExpectedRevision] = useState<number | null>(null);
  const [revisionConflict, setRevisionConflict] = useState(false);

  const fetchOrder = useCallback(async () => {
    if (!id) throw new Error("Identifiant du bon de commande manquant.");
    const { data, error } = await supabase
      .from("purchase_orders")
      // Kept in step with the critical campaign's read guard (e2e/army/critical/owned-purchase-reads.ts).
      .select("id, tenant_id, document_template, reference, order_date, expected_delivery_date, notes, supplier_id, delivery_site_id, manual_delivery, status, source_estimate_version_id, edit_revision, project_id, delivery_mode, estimate_projects!purchase_orders_project_id_fkey(name, site_address), purchase_order_items!purchase_order_items_purchase_order_id_fkey(id, product_id, reference, source_estimate_item_id, source_selected_supplier_price_id, is_source_linked, designation, quantity, unit, price_unit, unit_price_ht_cents, tax_rate_bp, position, line_kind, price_per, checkout_group_id, imputation, overhead_category, material_request_line_id, material_request_lines!purchase_order_items_material_request_line_id_fkey(position, request_id, material_requests(project_id, requested_on)))")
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
      setNewLineTaxRateBp(commonTaxRateBp ?? PURCHASE_ORDER_DEFAULT_TAX_RATE_BP);
      setItems(
        orderItems.length > 0
          ? orderItems.map((item) => existingItemToDraft(item, order.project_id !== null && !order.manual_delivery))
          : [newDraftItem()]
      );
      setExpectedRevision(order.edit_revision);
      setRevisionConflict(false);
      setFormError(null);
      setInitializedId(id);
    });
    return () => { canceled = true; };
  }, [id, order, initialized, isOrderValidating, orderError, resetDeliveryDate]);

  const isDraft = order?.status === "draft";
  // TI-691: an order made from a material request is for its affaire and keeps the retained quote's supplier.
  const fromRequestOrder = Boolean(order?.project_id && !order.manual_delivery);
  const deliveryMode = order && !order.delivery_site_id ? deliveryModeOf(order.delivery_mode) : null;
  const supplierReadOnly = Boolean(
    order?.source_estimate_version_id || order?.purchase_order_items.some((item) => item.is_source_linked) || fromRequestOrder
  );

  const fetchSuppliers = useCallback(
    ([, company]: readonly [string, string]) => readOrderSuppliers(supabase, company),
    [supabase],
  );

  const fetchSites = useCallback(
    ([, company]: readonly [string, string]) => readOrderSites(supabase, company),
    [supabase],
  );

  const {
    data: suppliers = [],
    error: suppliersError,
    isLoading: isSuppliersLoading,
  } = useSWR<SupplierOption[]>(orderSuppliersKey(order?.tenant_id), fetchSuppliers, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const {
    data: sites = [],
    error: sitesError,
    isLoading: isSitesLoading,
  } = useSWR<SiteOption[]>(orderSitesKey(order?.tenant_id), fetchSites, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const loadError = orderError ?? suppliersError ?? sitesError;
  const isLoading = isSuppliersLoading || isSitesLoading || isOrderLoading || isOrderValidating;

  const selectedSupplier = suppliers.find(s => s.id === supplierId) ?? null;

  const selectedSite: DeliverySiteData | null = useMemo(() => {
    if (!deliverySiteId) return null;
    const s = sites.find((x) => x.id === deliverySiteId);
    if (!s) return null;
    return {
      id: s.id,
      name: s.name,
      project_code: s.project_code,
      address: s.address,
      postal_code: s.postal_code,
      city: s.city,
      contact_name: s.contact_name,
      contact_phone: s.contact_phone,
    };
  }, [deliverySiteId, sites]);

  function handleItemChange(key: string, field: string, value: string | number) {
    setItems((prev) =>
      prev.map((item) => {
        if (item.key !== key || item.checkoutCharge) return item;
        const amount = item.lineKind !== "article";
        if (field === "designation") return { ...item, designation: String(value) };
        if (field === "quantity" && !amount) return { ...item, quantityInput: String(value) };
        if (field === "unit" && !amount && !item.fromRequest && !(item.sourceLinked && item.originalUnit !== null)) return { ...item, unitInput: String(value) };
        // A request line costs the retained quote's price: it is not typed again here.
        if (field === "unitPriceEuros" && !item.fromRequest) return { ...item, unitPriceEuros: String(value) };
        if (field === "taxRateInput") return { ...item, taxRateInput: String(value) };
        return item;
      })
    );
  }

  function removeItem(itemKey: string) {
    setItems((prev) => {
      const next = prev.filter((i) => i.key !== itemKey || i.checkoutCharge);
      return next.length === 0 ? [newDraftItem(newLineTaxRateBp)] : next;
    });
  }

  function addItem() {
    setItems((prev) => [...prev, newDraftItem(newLineTaxRateBp)]);
  }

  function addAmountItem(kind: PurchaseOrderAmountKind) {
    setItems((prev) => [...prev, newAmountItem(kind, newLineTaxRateBp)]);
  }

  function applyTaxRate(taxRateBp: number) {
    const taxRateInput = formatDecimalInput(taxRateBp / 100);
    setNewLineTaxRateBp(taxRateBp);
    setItems((prev) => prev.map((item) => item.checkoutCharge ? item : { ...item, taxRateInput }));
  }

  // Keep every row, including invalid input, until the user corrects or removes it.
  const computed = items.map((item) => {
    // Shipping and discount are one amount each: no quantity to count, no unit.
    const amount = item.lineKind !== "article";
    const quantity = amount ? 1 : parseOrderQuantityInput(item.quantityInput);
    const unitPriceCents = parseEuroToCents(item.unitPriceEuros);
    const taxRateBp = parseRateBp(item.taxRateInput);
    const needsUnitConfirmation = item.originalQuantity !== null &&
      (quantity !== item.originalQuantity || unitPriceCents !== item.originalUnitPriceCents);
    const unitRequired = !amount && (item.id === null || item.originalUnit !== null || needsUnitConfirmation);
    let error: string | null = taxRateBp === null
      ? PURCHASE_ORDER_TAX_RATE_ERROR
      : !item.designation.trim()
      ? "renseignez la désignation."
      : quantity === null
        ? "saisissez une quantité de 0,001 à 2 147 483 647, avec au maximum trois décimales."
        : unitRequired && !item.unitInput.trim()
          ? "confirmez l’unité avant de créer la ligne ou de modifier sa quantité ou son prix."
          : amount && (unitPriceCents === null || unitPriceCents <= 0)
            ? "renseignez le montant HT."
            : unitPriceCents === null || unitPriceCents < 0
              ? "renseignez un prix unitaire HT valide."
              : null;
    let totals = { lineTotalHtCents: 0, lineTaxCents: 0, lineTotalTtcCents: 0 };
    if (!error && quantity !== null && unitPriceCents !== null && taxRateBp !== null) {
      try {
        totals = orderLineTotals({
          quantity,
          unitPriceHtCents: unitPriceCents,
          taxRateBp,
          pricePer: item.pricePer,
          kind: item.lineKind,
        });
      } catch {
        error = "le montant dépasse la limite autorisée. Réduisez la quantité ou le prix.";
      }
    }
    return { quantity, unitPriceCents, taxRateBp, error, ...totals };
  });

  const invalidLineIndex = computed.findIndex((line) => line.error);
  let totalsError = invalidLineIndex >= 0
    ? `Ligne ${invalidLineIndex + 1} : ${computed[invalidLineIndex].error}`
    : null;
  let orderTotals = { totalHtCents: 0, totalTaxCents: 0, totalTtcCents: 0 };
  if (!totalsError) {
    try {
      orderTotals = orderTotalsOf(computed);
    } catch (error) {
      totalsError = error instanceof RangeError && error.message.startsWith("La remise")
        ? error.message
        : "Le total de la commande dépasse la limite autorisée.";
    }
  }

  const documentItems: OrderItemData[] = items.map((item, index) => ({
    key: item.key,
    designation: item.designation,
    reference: item.reference,
    unitReadOnly: (item.sourceLinked && item.originalUnit !== null) || item.fromRequest,
    priceReadOnly: item.fromRequest,
    checkoutCharge: item.checkoutCharge,
    pricePer: item.pricePer,
    lineKind: item.lineKind,
    origin: item.origin,
    imputation: item.imputation,
    quantity: computed[index].quantity ?? 0,
    quantityInput: item.quantityInput,
    unit: item.unitInput || null,
    priceUnit: item.unitInput === item.originalUnit ? item.originalPriceUnit : item.unitInput.trim() || null,
    unitPriceInput: item.unitPriceEuros,
    unitPriceHtCents: computed[index].unitPriceCents ?? 0,
    taxRateInput: item.taxRateInput,
    taxRateBp: computed[index].taxRateBp ?? undefined,
    lineTotalHtCents: computed[index].lineTotalHtCents,
    validationError: computed[index].error,
  }));

  async function onSaveOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    if (saving || revisionConflict) return;

    if (!Number.isSafeInteger(expectedRevision) || expectedRevision === null || expectedRevision < 0) {
      setFormError("Rechargez la commande pour vérifier sa version avant d’enregistrer.");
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
    const invalidIndex = computed.findIndex((line) => line.error);
    if (invalidIndex >= 0 || totalsError) {
      setFormError(invalidIndex >= 0 ? `Ligne ${invalidIndex + 1} : ${computed[invalidIndex].error}` : totalsError);
      return;
    }

    // A request line goes back with its id, as quoted: the server keeps its request link, imputation and lot.
    const cleanedItems = items.map((item, index) => ({
      ...(item.id ? { id: item.id } : {}),
      productId: item.productId,
      reference: item.reference,
      designation: item.designation.trim(),
      quantity: computed[index].quantity!,
      // Every stored line has a unit: shipping and discount are one lump sum.
      unit: item.lineKind !== "article"
        ? item.originalUnit ?? PURCHASE_ORDER_AMOUNT_LINE_UNIT
        : item.unitInput === item.originalUnit ? item.originalUnit : item.unitInput.trim() || null,
      taxRateBp: computed[index].taxRateBp!,
      unitPriceCents: computed[index].unitPriceCents!,
      ...(item.lineKind !== "article" ? { lineKind: item.lineKind } : {}),
    }));

    if (cleanedItems.length === 0) {
      setFormError("Ajoutez au moins une ligne de commande.");
      return;
    }

    setSaving(true);

    let response: Response;
    try {
      response = await fetch(`/api/purchase-orders/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedRevision,
          supplierId,
          // Without a site, the order keeps its delivery mode: no site is sent.
          ...(deliverySiteId ? { deliverySiteId } : {}),
          ...(delivery ? { manualDelivery: delivery } : {}),
          expectedDeliveryDate: deliveryDate.payloadValue,
          notes: notes.trim() || null,
          items: cleanedItems,
        }),
      });
    } catch {
      setSaving(false);
      setFormError("Impossible d’enregistrer le bon de commande : vérifiez votre connexion.");
      return;
    }

    setSaving(false);

    let result: { success?: boolean; error?: string } | null = null;
    try {
      result = (await response.json()) as { success?: boolean; error?: string };
    } catch {
      result = null;
    }

    if (response.status === 409) {
      setRevisionConflict(true);
      setFormError("Cette commande a changé depuis votre ouverture. Rechargez-la et relisez les lignes avant de réappliquer vos modifications.");
      return;
    }

    if (!response.ok || !result?.success) {
      setFormError(result?.error ?? "Impossible de modifier le bon.");
      return;
    }

    router.push(`/dashboard/orders/${id}`);
    router.refresh();
  }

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
      <div className="mx-auto max-w-5xl animate-fade-in">
        <PageHeader
          breadcrumbs={breadcrumbs}
          eyebrow="Modification"
          title={<span className="font-mono">{order.reference}</span>}
        />
        <Alert variant="warning">
          <AlertTitle>Ce bon de commande n’est plus modifiable.</AlertTitle>
          <AlertDescription>
            Seuls les bons de commande en brouillon peuvent être modifiés.{" "}
            <Link href={detailHref} className="font-medium text-primary underline underline-offset-4">
              Retour au bon de commande
            </Link>
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl animate-fade-in">
      <PageHeader
        breadcrumbs={breadcrumbs}
        eyebrow="Modification"
        title={
          displayReference ? <span className="font-mono">{displayReference}</span> : "Modifier le bon de commande"
        }
        description="Modifiez le fournisseur, le chantier ou les lignes, puis enregistrez le brouillon."
      />

      {loadError ? (
        <Alert variant="danger" className="mb-4">
          {(loadError as Error).message}
        </Alert>
      ) : null}

      {isLoading ? <LoadingState label="Chargement du bon de commande…" className="py-4" /> : null}

      {initialized && !orderError && !isOrderValidating ? (
        <form noValidate id="order-form" onSubmit={onSaveOrder} aria-label={`Modifier le bon de commande ${reference}`}>
          {items.some((item) => item.sourceLinked) ? (
            <p className="mb-4 text-sm text-muted-foreground">
              Les lignes issues du devis gardent leur origine et leur unité connue. Les corrections de quantité ou de prix sont historisées ; retirer une ligne ne rend pas le besoin disponible pour un nouvel achat.
            </p>
          ) : null}
          {items.some((item) => item.fromRequest) ? (
            <p className="mb-4 text-sm text-muted-foreground">
              Les lignes de la demande gardent le prix du devis retenu, leur unité, leur imputation et leur lien avec la demande. Ajoutez ici le port du fournisseur ou une remise globale.
            </p>
          ) : null}
          <OrderDocumentViewport label={`Bon de commande ${reference} en cours de modification`}>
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
              supplierOptions={suppliers.map((s) => ({ id: s.id, name: s.name }))}
              deliveryEditor={delivery && <>
                {!order?.project_id && <p className="mb-2 text-sm font-semibold">Frais généraux</p>}
                <OrderDeliveryFields value={delivery} change={setDelivery} sites={sites} />
              </>}
              deliverySite={selectedSite}
              deliverySiteId={deliverySiteId}
              affaire={storedOrderAffaire(order?.estimate_projects)}
              deliveryMode={deliveryMode}
              onAmountLineAdd={order?.project_id ? addAmountItem : undefined}
              onDeliverySiteChange={setDeliverySiteId}
              siteOptions={sites.map((s) => ({
                id: s.id,
                name: s.name,
                project_code: s.project_code,
              }))}
              expectedDeliveryDate={deliveryDate.documentValue}
              onExpectedDeliveryDateChange={deliveryDate.onDocumentChange}
              notes={notes}
              onNotesChange={setNotes}
              items={documentItems}
              onItemChange={handleItemChange}
              onItemRemove={removeItem}
              onItemAdd={addItem}
              onApplyTaxRate={applyTaxRate}
              totalHtCents={orderTotals.totalHtCents}
              totalTaxCents={orderTotals.totalTaxCents}
              totalTtcCents={orderTotals.totalTtcCents}
              totalsPending={totalsError !== null}
            />
          </OrderDocumentViewport>

          {revisionConflict ? (
            <Alert variant="warning" className="mb-4">
              <AlertTitle>Relecture nécessaire</AlertTitle>
              <AlertDescription>
                Votre saisie reste affichée. Le rechargement remplacera cette saisie par la dernière version enregistrée.{" "}
                <button type="button" className="font-medium underline" onClick={() => window.location.reload()}>
                  Recharger la commande
                </button>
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
