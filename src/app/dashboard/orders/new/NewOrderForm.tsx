"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import useSWR from "swr";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { PlusIcon } from "lucide-react";

import {
  PurchaseOrderDocument,
  type OrderItemData,
} from "@/components/PurchaseOrderDocument";
import {
  DeliverySiteCreateModal,
  type DeliverySiteCreateResult,
} from "@/components/DeliverySiteCreateModal";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { SupplierCreateModal, type SupplierCreateResult } from "@/components/SupplierCreateModal";
import { Alert } from "@/components/ui/alert";
import { useUserContext } from "@/lib/auth/user-context";
import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import { PURCHASE_ORDER_DEFAULT_TAX_RATE_BP } from "@/lib/purchase-orders/line-kinds";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

import type { CompanyBank } from "@/lib/purchase-orders/templates";
import { useOrderTemplate } from "../templates/TemplatePicker";
import { computeDraftOrder, isBlankDraftItem, newDraftItem, type DraftItem } from "../_components/draft-lines";
import { OrderDocumentViewport } from "../_components/OrderDocumentViewport";
import { OrderFormActions } from "../_components/OrderFormActions";
import { readOrderProjects } from "../_components/order-pickers";
import { useOrderPickers } from "../_components/use-order-pickers";
import { OrderDeliveryFields, siteDelivery } from "../_components/OrderDeliveryFields";
import { emptyDelivery } from "@/lib/purchase-orders/delivery";
import { useDeliveryDateState } from "../_components/use-delivery-date-state";

export default function NewOrderForm({ library }: { library: CompanyBank | null }) {
  const { tenantId } = useUserContext();
  return <CompanyOrderForm key={tenantId} library={library} />;
}

function CompanyOrderForm({ library }: { library: CompanyBank | null }) {
  const router = useRouter();
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  // A new order is made in the active company (create_purchase_order_draft): its pickers offer that company's rows.
  const { profile: userProfile, tenantId } = useUserContext();
  const { picker, template, choice } = useOrderTemplate(library?.tenantId === tenantId ? library : null);

  const [supplierId, setSupplierId] = useState<string>("");
  const [assignment, setAssignment] = useState("");
  const [delivery, setDelivery] = useState(emptyDelivery);
  const deliveryDate = useDeliveryDateState();
  const [notes, setNotes] = useState<string>("");
  const [items, setItems] = useState<DraftItem[]>(() => [newDraftItem()]);
  const [newLineTaxRateBp, setNewLineTaxRateBp] = useState(PURCHASE_ORDER_DEFAULT_TAX_RATE_BP);
  const [creating, setCreating] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
  const [isDeliverySiteModalOpen, setIsDeliverySiteModalOpen] = useState(false);

  const { suppliers, sites, mutateSuppliers, mutateSites, error: pickersError, isLoading: isPickersLoading } =
    useOrderPickers(supabase, tenantId);

  const owner = userProfile?.tenant_role === "admin" ? null : userProfile?.id;
  const { data: projects = [], error: projectsError, isLoading: isProjectsLoading } = useSWR(
    tenantId && owner !== undefined ? ["po-projects", tenantId, owner] as const : null,
    ([, company, user]) => readOrderProjects(supabase, company, user),
    // The site editor opens in another tab. Refresh the choices on return, never the order's own fields.
    { revalidateOnFocus: true, focusThrottleInterval: 0, dedupingInterval: 0 }
  );

  const loadError = pickersError ?? projectsError;
  const isLoading = isPickersLoading || isProjectsLoading;

  const selectedSupplier = suppliers.find(s => s.id === supplierId) ?? null;

  const handleSupplierCreated = useCallback(
    (supplier: SupplierCreateResult) => {
      setSupplierId(supplier.id);
      mutateSuppliers(
        (current = []) => {
          const exists = current.some((item) => item.id === supplier.id);
          if (exists) return current;
          return [...current, supplier].sort((a, b) => a.name.localeCompare(b.name));
        },
        { revalidate: true }
      );
    },
    [mutateSuppliers]
  );

  const handleDeliverySiteCreated = useCallback(
    (site: DeliverySiteCreateResult) => {
      setDelivery(siteDelivery(site));
      mutateSites(
        (current = []) => {
          const exists = current.some((item) => item.id === site.id);
          if (exists) return current;
          return [...current, site].sort((a, b) => a.name.localeCompare(b.name));
        },
        { revalidate: true }
      );
    },
    [mutateSites]
  );

  function handleItemChange(key: string, field: string, value: string | number) {
    setItems((prev) =>
      prev.map((item) => {
        if (item.key !== key) return item;
        if (field === "designation") return { ...item, designation: String(value) };
        if (field === "quantity") return { ...item, quantityInput: String(value) };
        if (field === "unit") return { ...item, unitInput: String(value) };
        if (field === "unitPriceEuros") return { ...item, unitPriceEuros: String(value) };
        if (field === "taxRateInput") return { ...item, taxRateInput: String(value) };
        return item;
      })
    );
  }

  function removeItem(itemKey: string) {
    setItems((prev) => {
      const next = prev.filter((i) => i.key !== itemKey);
      return next.length === 0 ? [newDraftItem(newLineTaxRateBp)] : next;
    });
  }

  function addItem() {
    setItems((prev) => [...prev, newDraftItem(newLineTaxRateBp)]);
  }

  function applyTaxRate(taxRateBp: number) {
    const taxRateInput = formatDecimalInput(taxRateBp / 100);
    setNewLineTaxRateBp(taxRateBp);
    setItems((prev) => prev.map((item) => ({ ...item, taxRateInput })));
  }

  // Keep every row, including invalid input, until the user corrects or removes it.
  const { computed, orderTotals, totalsError } = computeDraftOrder(items);
  // The first thing missing, in the order of the form.
  const missing = !selectedSupplier ? "Sélectionnez un fournisseur."
    : !assignment || (assignment !== "overhead" && !projects.some(p => p.id === assignment)) ? "Choisissez une affaire ou les frais généraux."
    : !delivery.address.trim() || delivery.address.length > 1000 ? "Précisez le lieu de livraison ou de retrait en 1 000 caractères maximum."
    : totalsError;

  const documentItems: OrderItemData[] = items.map((item, index) => ({
    key: item.key,
    designation: item.designation,
    quantity: computed[index].quantity ?? 0,
    quantityInput: item.quantityInput,
    unit: item.unitInput || null,
    priceUnit: item.unitInput.trim() || null,
    unitPriceInput: item.unitPriceEuros,
    unitPriceHtCents: computed[index].unitPriceCents ?? 0,
    taxRateInput: item.taxRateInput,
    taxRateBp: computed[index].taxRateBp ?? undefined,
    lineTotalHtCents: computed[index].lineTotalHtCents,
    validationError: isBlankDraftItem(item) && computed[index].taxRateBp !== null ? null : computed[index].error,
  }));

  async function onCreateOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    if (missing) {
      setFormError(missing);
      return;
    }

    const cleanedItems = items.map((item, index) => ({
      productId: null,
      reference: null,
      designation: item.designation.trim(),
      quantity: computed[index].quantity!,
      unit: item.unitInput.trim() || null,
      taxRateBp: computed[index].taxRateBp!,
      unitPriceCents: computed[index].unitPriceCents!,
    }));

    if (cleanedItems.length === 0) {
      setFormError("Ajoutez au moins une ligne de commande.");
      return;
    }

    if (!choice) {
      setFormError("Actualisez les modèles avant de créer le bon.");
      return;
    }
    setCreating(true);

    let response: Response;
    try {
      response = await fetch("/api/purchase-orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          supplierId,
          projectId: assignment === "overhead" ? null : assignment,
          manualDelivery: delivery,
          expectedDeliveryDate: deliveryDate.payloadValue,
          notes: notes.trim() || null,
          items: cleanedItems,
          template: choice,
        }),
      });
    } catch {
      setCreating(false);
      setFormError("Impossible de créer le bon de commande : vérifiez votre connexion.");
      return;
    }

    setCreating(false);

    let result: { id?: string; error?: string } | null = null;
    try {
      result = (await response.json()) as { id?: string; error?: string };
    } catch {
      result = null;
    }

    if (!response.ok || !result?.id) {
      setFormError(result?.error ?? "Impossible de créer le bon de commande.");
      return;
    }

    router.push(`/dashboard/orders/${result.id}`);
    router.refresh();
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Bons de commande", href: "/dashboard/orders" },
          { label: "Nouveau bon de commande" },
        ]}
        title="Nouveau bon de commande"
      />

      {loadError ? (
        <Alert variant="danger" className="mb-4">
          {loadError.message}
        </Alert>
      ) : null}

      {isLoading ? (
        <LoadingState label="Chargement des fournisseurs, des affaires et des chantiers…" className="py-4" />
      ) : null}

      <form noValidate id="order-form" onSubmit={onCreateOrder} aria-label="Nouveau bon de commande">
        <div className="no-print mb-4 max-w-[210mm]">{picker}</div>
        <OrderDocumentViewport className="max-w-[210mm]" label="Bon de commande à compléter">
          <PurchaseOrderDocument
            template={template}
            editable={true}
            issuerName={userProfile?.full_name ?? "Chargement…"}
            issuerRole={userProfile?.job_title ?? ""}
            issuerPhone={userProfile?.phone ?? undefined}
            issuerEmail={userProfile?.work_email ?? undefined}
            orderDate={new Date().toISOString()}
            supplier={selectedSupplier}
            supplierId={supplierId}
            onSupplierChange={(id) => { setSupplierId(id); setFormError(null); }}
            supplierOptions={suppliers.map((s) => ({ id: s.id, name: s.name }))}
            onSupplierCreate={() => setIsSupplierModalOpen(true)}
            isSupplierCreateDisabled={creating || isLoading}
            deliverySite={null}
            deliveryEditor={<OrderDeliveryFields
              assignment={{ value: assignment, change: (id) => { setAssignment(id); setFormError(null); }, projects,
                canEditProject: canWriteEstimateWorkflows(userProfile?.tenant_role) }}
              value={delivery} change={setDelivery} sites={sites}
              addSite={() => setIsDeliverySiteModalOpen(true)}
            />}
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

        <OrderFormActions
          cancelHref="/dashboard/orders"
          submitLabel="Créer le bon de commande"
          submitIcon={<PlusIcon aria-hidden="true" />}
          loading={creating}
          disabled={isLoading || !choice || missing !== null}
          validationMessage={isLoading ? null : missing}
          error={formError}
        />
      </form>

      <SupplierCreateModal
        open={isSupplierModalOpen}
        onClose={() => setIsSupplierModalOpen(false)}
        onCreated={handleSupplierCreated}
      />
      <DeliverySiteCreateModal
        open={isDeliverySiteModalOpen}
        onClose={() => setIsDeliverySiteModalOpen(false)}
        onCreated={handleDeliverySiteCreated}
      />
    </div>
  );
}
