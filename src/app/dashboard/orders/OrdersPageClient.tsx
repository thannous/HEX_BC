"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR, { SWRConfig } from "swr";
import { PlusIcon, RotateCwIcon } from "lucide-react";

import { ApiRequestError, fetchApi } from "@/components/catalogue/api";
import { ListPagination } from "@/components/catalogue/ListPagination";
import { DevisPreviewModal } from "@/components/DevisPreviewModal";
import { ExportDropdown } from "@/components/ExportDropdown";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { PageHeader } from "@/components/layout/page-header";
import { ServerTableFilterBar } from "@/components/TableFilterBar";
import type { DateRangeValue, FilterConfig, FilterState, FilterValue, SortOption, SortState } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { useToast } from "@/components/feedback/toast-provider";

import { OrderExpandedDetails } from "./_components/OrderExpandedDetails";
import { OrderRowMenu } from "./_components/OrderRowMenu";
import { OrdersCardList } from "./_components/OrdersCardList";
import { OrdersListEmpty } from "./_components/OrdersListEmpty";
import { OrderStatusDialog } from "./_components/OrderStatusDialog";
import { OrdersTable } from "./_components/OrdersTable";
import { exportOrdersToCsv, exportOrdersToExcel } from "./_components/orders-export";
import {
  ORDER_STATUS_OPTIONS,
  isAffaireOrder,
  type DevisCache,
  type DevisItemRow,
  type ItemsCache,
  type OrderItemRow,
  type PurchaseOrderListRow,
} from "./_components/orders-model";
import { userErrorMessage } from "@/lib/http/user-error-message";

type OrdersPageResponse = {
  items: PurchaseOrderListRow[];
  pagination: { page: number; size: number; totalItems: number; totalPages: number };
};
type OrdersLookupsResponse = {
  suppliers: { id: string; name: string }[];
  delivery_sites: { id: string; name: string }[];
  totalOrders: number;
};

type OrderRef = Pick<PurchaseOrderListRow, "id" | "reference" | "status"> & { affaire?: boolean; requiresValidation?: boolean };

const EMPTY_ORDER_LOOKUPS: { id: string; name: string }[] = [];

const DEVIS_OPTIONS = [
  { value: "with", label: "Avec devis" },
  { value: "without", label: "Sans devis" },
];

const SORT_OPTIONS: SortOption[] = [
  { key: "created_at", label: "Création", defaultDirection: "desc" },
  { key: "expected_delivery_date", label: "Livraison" },
  { key: "total_ht_cents", label: "Total HT" },
  { key: "reference", label: "Référence" },
];

function hasChangedDirectory(error: unknown): error is ApiRequestError {
  return error instanceof ApiRequestError && error.code === "ORDER_DIRECTORY_CHANGED";
}

const directoryCache = { provider: () => new Map(), shouldRetryOnError: (error: unknown) => !hasChangedDirectory(error) };
// The App Router can restore the same server payload from its browser history cache.
const visitedPages = new WeakSet<OrdersPageResponse>();

type OrdersBootstrap = { directoryScope?: string; namingEnabled?: boolean; initialPage: OrdersPageResponse | null; readId: string };

export default function OrdersPageClient(props: OrdersBootstrap) {
  return (
    <SWRConfig value={directoryCache}>
      <OrdersDirectory {...props} />
    </SWRConfig>
  );
}

function OrdersDirectory({ initialPage, readId, namingEnabled, directoryScope }: OrdersBootstrap) {
  const scopeRequest = useMemo(() => directoryScope
    ? { headers: { "x-order-directory-scope": directoryScope } }
    : undefined, [directoryScope]);
  // A later network error must not uncover the stale SWR cache again.
  const [directoryConflict, setDirectoryConflict] = useState<ApiRequestError | null>(null);
  const scopePolicy = useMemo(() => ({
    onError: (error: unknown) => {
      if (hasChangedDirectory(error)) setDirectoryConflict(error);
    },
    isPaused: () => directoryConflict !== null,
  }), [directoryConflict]);
  const fresh = useMemo(() => initialPage !== null && !visitedPages.has(initialPage), [initialPage]);
  useEffect(() => {
    if (initialPage) visitedPages.add(initialPage);
  }, [initialPage]);
  const confirm = useConfirm();
  const toast = useToast();

  const [searchValue, setSearchValue] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [filterState, setFilterState] = useState<FilterState>({});
  const [sortState, setSortState] = useState<NonNullable<SortState>>({ key: "created_at", direction: "desc" });
  const [page, setPage] = useState(1);
  const [size, setSize] = useState<50 | 100>(50);
  useEffect(() => {
    if (searchValue === debouncedSearch) return;
    const timer = setTimeout(() => { setDebouncedSearch(searchValue); setPage(1); }, 250);
    return () => clearTimeout(timer);
  }, [searchValue, debouncedSearch]);
  const { listQuery, filtered } = useMemo(() => {
    const parameters = new URLSearchParams({ view: "page", page: String(page), size: String(size),
      sort: sortState.key, direction: sortState.direction });
    const unfilteredSize = parameters.size;
    if (debouncedSearch.trim()) parameters.set("q", debouncedSearch.trim());
    for (const status of (filterState.status as string[] | undefined) ?? []) parameters.append("status", status);
    for (const key of ["supplier_id", "delivery_site_id", "has_devis"]) {
      const value = filterState[key];
      if (typeof value === "string" && value) parameters.set(key, value);
    }
    const dates = filterState.created_at as DateRangeValue | undefined;
    if (dates?.from) parameters.set("date_from", dates.from);
    if (dates?.to) parameters.set("date_to", dates.to);
    return { listQuery: parameters.toString(), filtered: parameters.size > unfilteredSize };
  }, [debouncedSearch, filterState, sortState, page, size]);
  const setFilter = useCallback((key: string, value: FilterValue) => {
    setFilterState(previous => ({ ...previous, [key]: value }));
    setPage(1);
  }, []);
  const [isExporting, setIsExporting] = useState(false);

  // Accordion state - several rows can be expanded at once.
  const [expandedOrderIds, setExpandedOrderIds] = useState<Set<string>>(new Set());
  const [initialListQuery] = useState(listQuery);
  const [itemsCache, setItemsCache] = useState<ItemsCache>({});
  const [devisCache, setDevisCache] = useState<DevisCache>({});
  const [previewDevis, setPreviewDevis] = useState<DevisItemRow | null>(null);
  const [uploaderOrderId, setUploaderOrderId] = useState<string | null>(null);
  const [downloadingOrderId, setDownloadingOrderId] = useState<string | null>(null);
  const [statusOrder, setStatusOrder] = useState<OrderRef | null>(null);

  const {
    data,
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<OrdersPageResponse>(
    // Only the default list gets a fresh server snapshot. Client filter state and its cache survive router.refresh().
    listQuery === initialListQuery ? [`/api/orders?${listQuery}`, readId] : `/api/orders?${listQuery}`,
    () => fetchApi(`/api/orders?${listQuery}`, scopeRequest),
    {
      ...scopePolicy,
      ...(initialPage && listQuery === initialListQuery
        ? { fallbackData: initialPage, revalidateOnMount: !fresh }
        : {}),
      keepPreviousData: listQuery !== initialListQuery,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
    }
  );
  const orders = data?.items ?? [];
  // A fresh server page already has the exact total. Keep the recovery read on a history restore
  // or failed bootstrap, and wait for an actual filter request before loading both directories.
  const {
    data: lookups, error: lookupsError, isValidating: loadingLookups, mutate: refreshLookups,
  } = useSWR<OrdersLookupsResponse>(
    "/api/orders?view=lookups", (url: string) => fetchApi(url, scopeRequest),
    { ...scopePolicy, revalidateOnMount: !fresh, revalidateOnFocus: false, revalidateOnReconnect: false }
  );
  const openDirectory = useCallback(() => {
    if ((!lookups || lookupsError) && !loadingLookups) void refreshLookups();
  }, [lookups, lookupsError, loadingLookups, refreshLookups]);
  const suppliers = lookups?.suppliers ?? EMPTY_ORDER_LOOKUPS;
  const sites = lookups?.delivery_sites ?? EMPTY_ORDER_LOOKUPS;
  const totalItems = data?.pagination.totalItems ?? 0;
  const totalPages = data?.pagination.totalPages ?? 1;
  const totalOrders = filtered || isLoading
    ? lookups?.totalOrders ?? initialPage?.pagination.totalItems ?? totalItems
    : totalItems;
  const isPending = isValidating || searchValue !== debouncedSearch;
  useEffect(() => {
    if (!isValidating && data?.pagination.page === page && page > totalPages) setPage(totalPages);
  }, [data?.pagination.page, isValidating, page, totalPages]);

  const fetchOrderItems = useCallback(async (orderId: string) => {
    setItemsCache((prev) => ({ ...prev, [orderId]: "loading" }));
    try {
      const result = await fetchApi<{ items: OrderItemRow[] }>(
        `/api/orders?view=items&order_id=${encodeURIComponent(orderId)}`
      );
      setItemsCache((prev) => ({ ...prev, [orderId]: result.items }));
    } catch {
      setItemsCache((prev) => ({ ...prev, [orderId]: "error" }));
    }
  }, []);

  const fetchOrderDevis = useCallback(async (orderId: string) => {
    setDevisCache((prev) => ({ ...prev, [orderId]: "loading" }));
    try {
      const response = await fetch(`/api/purchase-orders/${orderId}/devis`);
      if (!response.ok) throw new Error("Failed to fetch devis");
      const payload = (await response.json()) as { items?: DevisItemRow[] };
      setDevisCache((prev) => ({ ...prev, [orderId]: payload.items ?? [] }));
    } catch {
      setDevisCache((prev) => ({ ...prev, [orderId]: "error" }));
    }
  }, []);

  const handleToggleExpand = useCallback(
    (orderId: string) => {
      const isOpening = !expandedOrderIds.has(orderId);
      setExpandedOrderIds((prev) => {
        const next = new Set(prev);
        if (next.has(orderId)) next.delete(orderId);
        else next.add(orderId);
        return next;
      });
      if (!isOpening) return;
      if (!itemsCache[orderId] || itemsCache[orderId] === "error") void fetchOrderItems(orderId);
      if (!devisCache[orderId] || devisCache[orderId] === "error") void fetchOrderDevis(orderId);
    },
    [expandedOrderIds, itemsCache, devisCache, fetchOrderItems, fetchOrderDevis]
  );

  const runExport = useCallback(
    async (format: "excel" | "csv") => {
      if (totalItems === 0 || isExporting || isPending) return;
      setIsExporting(true);
      try {
        if (format === "excel") await exportOrdersToExcel(new URLSearchParams(listQuery), scopeRequest);
        else await exportOrdersToCsv(new URLSearchParams(listQuery), scopeRequest);
      } catch (error) {
        if (hasChangedDirectory(error)) {
          setDirectoryConflict(error);
          return;
        }
        console.error(`Erreur lors de l'export ${format}.`, error);
        toast.error({ title: "L'export a échoué.", description: userErrorMessage(error, "Réessayez dans quelques instants.") });
      } finally {
        setIsExporting(false);
      }
    },
    [totalItems, isExporting, isPending, listQuery, toast, scopeRequest]
  );

  const handleDownloadZip = useCallback(
    async (order: OrderRef) => {
      if (downloadingOrderId) return;
      setDownloadingOrderId(order.id);
      try {
        const response = await fetch(`/api/purchase-orders/${order.id}/zip`);
        if (!response.ok) throw new Error("Erreur lors du téléchargement.");

        const blob = await response.blob();
        const filenameBase = order.reference?.trim() ? order.reference.trim() : "bon_de_commande";
        const safeName = filenameBase.replace(/[\\/:*?"<>|]+/g, "-");
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `${safeName}.zip`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
      } catch (error) {
        console.error(error);
        toast.error({ title: "Téléchargement impossible.", description: `Le ZIP du bon ${order.reference} n'a pas pu être généré.` });
      } finally {
        setDownloadingOrderId(null);
      }
    },
    [downloadingOrderId, toast]
  );

  const handleDeleteOrder = useCallback(
    async (order: OrderRef) => {
      const confirmed = await confirm({
        title: "Supprimer le bon de commande ?",
        description: `Le bon « ${order.reference} » sera supprimé définitivement.`,
        confirmLabel: "Supprimer",
        tone: "danger",
      });
      if (!confirmed) return;

      try {
        const res = await fetch(`/api/purchase-orders/${order.id}`, { method: "DELETE" });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error ?? "Échec de la suppression.");
        }
        toast.success({ title: `Bon ${order.reference} supprimé.` });
        void mutate();
        void refreshLookups();
      } catch (error) {
        toast.error({
          title: "Suppression impossible.",
          description: userErrorMessage(error, "Réessayez dans un instant."),
        });
      }
    },
    [confirm, mutate, refreshLookups, toast]
  );

  const refreshOrderDevis = useCallback(
    (orderId: string) => {
      void fetchOrderDevis(orderId);
      // The list carries the document count.
      void mutate();
    },
    [fetchOrderDevis, mutate]
  );

  const filterConfig: FilterConfig[] = useMemo(
    () => [
      {
        type: "multi-select",
        key: "status",
        label: "Statut",
        placeholder: "Tous les statuts",
        options: ORDER_STATUS_OPTIONS,
      },
      {
        type: "select",
        key: "supplier_id",
        label: "Fournisseur",
        placeholder: "Tous les fournisseurs",
        onOpen: openDirectory,
        emptyMessage: lookups ? "Aucun fournisseur" : lookupsError
          ? "Fournisseurs indisponibles. Rouvrez ce filtre pour réessayer."
          : "Chargement des fournisseurs…",
        options: suppliers.map((s) => ({ value: s.id, label: s.name })),
      },
      {
        type: "select",
        key: "delivery_site_id",
        label: "Chantier",
        placeholder: "Tous les chantiers",
        onOpen: openDirectory,
        emptyMessage: lookups ? "Aucun chantier" : lookupsError
          ? "Chantiers indisponibles. Rouvrez ce filtre pour réessayer."
          : "Chargement des chantiers…",
        options: sites.map((s) => ({ value: s.id, label: s.name })),
      },
      {
        type: "select",
        key: "has_devis",
        label: "Devis",
        placeholder: "Tous",
        options: DEVIS_OPTIONS,
      },
      {
        type: "date-range",
        key: "created_at",
        label: "Date",
        placeholderFrom: "Du",
        placeholderTo: "Au",
      },
    ],
    [suppliers, sites, openDirectory, lookups, lookupsError]
  );

  const renderActions = (order: PurchaseOrderListRow, triggerClassName?: string) => (
    <OrderRowMenu
      order={order}
      isDownloading={downloadingOrderId === order.id}
      onDownloadZip={() => void handleDownloadZip(order)}
      onChangeStatus={() => setStatusOrder({ id: order.id, reference: order.reference, status: order.status, affaire: isAffaireOrder(order),
        requiresValidation: namingEnabled && (order.status === "canceled" || (order.status === "draft" && !order.internal_validation_revision)) })}
      onDelete={() => void handleDeleteOrder(order)}
      triggerClassName={triggerClassName}
    />
  );

  // SWR keeps the last successful response after an error. Never offer stale rows or
  // an export if another tab has switched accounts or active companies.
  const changed = directoryConflict ?? [loadError, lookupsError].find(hasChangedDirectory);
  if (changed) {
    return (
      <Alert variant="danger">
        <p>{changed.message}</p>
        <Button type="button" onClick={() => window.location.reload()}>Recharger</Button>
      </Alert>
    );
  }
  const empty = <OrdersListEmpty isLoading={isLoading} hasOrders={totalOrders > 0} />;

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Bons de commande"
                actions={
          <>
            <Button
              variant="outline"
              size="md"
              disabled={isValidating}
              onClick={() => { void mutate(); void refreshLookups(); }}
              leftIcon={<RotateCwIcon aria-hidden="true" className={isValidating ? "animate-spin motion-reduce:animate-none" : undefined} />}
            >
              {isValidating ? "Chargement…" : "Actualiser"}
            </Button>
            <ExportDropdown
              onExportExcel={() => void runExport("excel")}
              onExportCSV={() => void runExport("csv")}
              disabled={totalItems === 0 || isPending}
              loading={isExporting}
            />
            <Link href="/dashboard/orders/templates" className={buttonVariants({ variant: "outline", size: "md" })}>
              Modèles
            </Link>
            <Link
              href="/dashboard/orders/new"
              className={buttonVariants({ variant: "primary", size: "lg", className: "w-full sm:w-auto" })}
            >
              <PlusIcon aria-hidden="true" />
              Nouveau bon de commande
            </Link>
          </>
        }
      />

      {loadError || lookupsError ? (
        <Alert variant="danger" className="mb-6">
          {(loadError ?? lookupsError).message}
        </Alert>
      ) : null}

      <ServerTableFilterBar
        searchValue={searchValue}
        searchPlaceholder="Rechercher par référence…"
        onSearchChange={setSearchValue}
        filterState={filterState}
        onFilterChange={setFilter}
        sortState={sortState}
        onSortChange={(key, direction = "asc") => { setSortState({ key, direction }); setPage(1); }}
        onClearAll={() => { setSearchValue(""); setDebouncedSearch(""); setFilterState({}); setPage(1); }}
        filteredCount={totalItems}
        totalCount={totalOrders}
        isPending={isPending}
        filters={filterConfig}
        sortOptions={SORT_OPTIONS}
        resultCountLabel="commandes"
      />

      <section aria-label="Bons de commande" aria-busy={isPending}>
        <Card className="overflow-hidden">
        <h2 className="sr-only">Résultats</h2>
        <OrdersCardList
          orders={orders}
          renderActions={(order) => renderActions(order, "size-11")}
          empty={empty}
        />

        <OrdersTable
          orders={orders}
          expandedOrderIds={expandedOrderIds}
          onToggleExpand={handleToggleExpand}
          renderActions={(order) => renderActions(order)}
          renderExpanded={(order) => (
            <OrderExpandedDetails
              order={order}
              items={itemsCache[order.id]}
              devis={devisCache[order.id]}
              isUploaderOpen={uploaderOrderId === order.id}
              onOpenUploader={() => setUploaderOrderId(order.id)}
              onCloseUploader={() => {
                setUploaderOrderId(null);
                refreshOrderDevis(order.id);
              }}
              onUploadComplete={() => refreshOrderDevis(order.id)}
              onPreview={setPreviewDevis}
            />
          )}
          empty={empty}
        />
        <ListPagination
          label="Pagination des commandes"
          itemsLabel="Commandes"
          page={page}
          totalPages={totalPages}
          pageSize={size}
          pageSizes={[50, 100] as const}
          onPageChange={setPage}
          onPageSizeChange={nextSize => { setSize(nextSize); setPage(1); }}
        />
        </Card>
      </section>

      <DevisPreviewModal
        key={previewDevis?.id ?? "devis-preview-closed"}
        open={previewDevis !== null}
        onClose={() => setPreviewDevis(null)}
        devis={previewDevis}
      />

      <OrderStatusDialog
        order={statusOrder}
        onClose={() => setStatusOrder(null)}
        onSaved={() => {
          setStatusOrder((current) => current === statusOrder ? null : current);
          void mutate();
        }}
      />
    </div>
  );
}
