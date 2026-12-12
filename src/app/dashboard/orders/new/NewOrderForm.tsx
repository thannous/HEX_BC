"use client";

import { useRouter } from "next/navigation";
import { useCallback, useMemo, useState } from "react";
import useSWR from "swr";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { PlusIcon } from "lucide-react";

import {
  PURCHASE_ORDER_TAX_RATE_ERROR,
  PurchaseOrderDocument,
  type OrderItemData,
  type SupplierData,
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
import {
  computeLineTotals,
  computeOrderTotals,
} from "@/lib/order-calculations";
import { parseEuroToCents } from "@/lib/money";
import { formatDecimalInput, parseRateBp } from "@/lib/numeric-input/parsers";
import { PURCHASE_ORDER_DEFAULT_TAX_RATE_BP } from "@/lib/purchase-orders/line-kinds";
import { parseOrderQuantityInput } from "@/lib/purchase-orders/quantities";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

import type { CompanyBank } from "@/lib/purchase-orders/templates";
import { useOrderTemplate } from "../templates/TemplatePicker";
import { OrderDocumentViewport } from "../_components/OrderDocumentViewport";
import { OrderFormActions } from "../_components/OrderFormActions";
import { orderSitesKey, orderSuppliersKey, readOrderProjects, readOrderSites, readOrderSuppliers } from "../_components/order-pickers";
import { OrderDeliveryFields, siteDelivery } from "../_components/OrderDeliveryFields";
import { emptyDelivery } from "@/lib/purchase-orders/delivery";
import { useDeliveryDateState } from "../_components/use-delivery-date-state";

type SupplierOption = SupplierData & { id: string };

type SiteOption = DeliverySiteCreateResult;

type DraftItem = {
  key: string;
  designation: string;
  quantityInput: string;
  unitInput: string;
  unitPriceEuros: string;
  taxRateInput: string;
};

function newDraftItem(taxRateBp = PURCHASE_ORDER_DEFAULT_TAX_RATE_BP): DraftItem {
  return {
    key: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    designation: "",
    quantityInput: "1",
    unitInput: "",
    unitPriceEuros: "",
    taxRateInput: formatDecimalInput(taxRateBp / 100),
  };
}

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
    mutate: mutateSuppliers,
  } = useSWR<SupplierOption[]>(orderSuppliersKey(tenantId), fetchSuppliers, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const {
    data: sites = [],
    error: sitesError,
    isLoading: isSitesLoading,
    mutate: mutateSites,
  } = useSWR<SiteOption[]>(orderSitesKey(tenantId), fetchSites, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const owner = userProfile?.tenant_role === "admin" ? null : userProfile?.id;
  const { data: projects = [], error: projectsError, isLoading: isProjectsLoading } = useSWR(
    tenantId && owner !== undefined ? ["po-projects", tenantId, owner] as const : null,
    ([, company, user]) => readOrderProjects(supabase, company, user),
    // The site editor opens in another tab. Refresh the choices on return, never the order's own fields.
    { revalidateOnFocus: true, focusThrottleInterval: 0, dedupingInterval: 0 }
  );

  const loadError = suppliersError ?? sitesError ?? projectsError;
  const isLoading = isSuppliersLoading || isSitesLoading || isProjectsLoading;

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
  const computed = items.map((item) => {
    const quantity = parseOrderQuantityInput(item.quantityInput);
    const unitPriceCents = parseEuroToCents(item.unitPriceEuros);
    const taxRateBp = parseRateBp(item.taxRateInput);
    let error: string | null = taxRateBp === null
      ? PURCHASE_ORDER_TAX_RATE_ERROR
      : !item.designation.trim()
      ? "renseignez la désignation."
      : quantity === null
        ? "saisissez une quantité de 0,001 à 2 147 483 647, avec au maximum trois décimales."
        : !item.unitInput.trim()
          ? "confirmez l’unité avant de créer la ligne ou de modifier sa quantité ou son prix."
          : unitPriceCents === null || unitPriceCents < 0
            ? "renseignez un prix unitaire HT valide."
            : null;
    let totals = { lineTotalHtCents: 0, lineTaxCents: 0, lineTotalTtcCents: 0 };
    if (!error && quantity !== null && unitPriceCents !== null && taxRateBp !== null) {
      try {
        totals = computeLineTotals({ quantity, unitPriceHtCents: unitPriceCents, taxRateBp });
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
      orderTotals = computeOrderTotals(computed);
    } catch {
      totalsError = "Le total de la commande dépasse la limite autorisée.";
    }
  }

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
    validationError: computed[index].error,
  }));

  async function onCreateOrder(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);

    if (!selectedSupplier || !assignment || (assignment !== "overhead" && !projects.some(p => p.id === assignment))) {
      setFormError(!selectedSupplier ? "Sélectionnez un fournisseur." : "Choisissez une affaire ou les frais généraux.");
      return;
    }
    if (!delivery.address.trim() || delivery.address.length > 1000) {
      setFormError("Précisez le lieu de livraison ou de retrait en 1 000 caractères maximum.");
      return;
    }

    const invalidIndex = computed.findIndex((line) => line.error);
    if (invalidIndex >= 0 || totalsError) {
      setFormError(invalidIndex >= 0 ? `Ligne ${invalidIndex + 1} : ${computed[invalidIndex].error}` : totalsError);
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
    <div className="mx-auto max-w-5xl animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Bons de commande", href: "/dashboard/orders" },
          { label: "Nouveau" },
        ]}
        title="Nouveau bon de commande"
        description="Choisissez le fournisseur, rattachez le bon à une affaire ou aux frais généraux et précisez la livraison."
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
        <div className="no-print mx-auto mb-4 max-w-[210mm]">{picker}</div>
        <OrderDocumentViewport label="Bon de commande à compléter">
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
          disabled={isLoading || !choice || totalsError !== null}
          validationMessage={totalsError}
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
