"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BracesIcon,
  FileSpreadsheetIcon,
  HistoryIcon,
  PackageIcon,
  PlusIcon,
  RefreshCwIcon,
  UploadIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";

import { CatalogueStart } from "@/components/catalogue/CatalogueStart";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { ServerTableFilterBar } from "@/components/TableFilterBar";
import type {
  FilterConfig,
  FilterState,
  FilterValue,
  SortDirection,
  SortOption,
} from "@/components/TableFilterBar";
import { ListPagination } from "@/components/catalogue/ListPagination";
import { PricesTable } from "@/components/catalogue/prices-manager/PricesTable";
import { PRICE_COLUMNS, PRICE_COLUMNS_CONFIG, PRICES_TABLE_ID } from "@/components/catalogue/prices-manager/price-columns";
import type { EnrichedPrice, SupplierPricesCounters } from "@/components/catalogue/prices-manager/types";
import { usePriceLookups } from "@/components/catalogue/prices-manager/usePriceLookups";
import { useSupplierPricesList } from "@/components/catalogue/prices-manager/useSupplierPricesList";
import { MergeOneWorkbookMenuItems } from "@/components/catalogue/MergeOneWorkbookMenuItems";
import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { QuickFilterChips, isQuickFilterValueActive, type QuickFilterChip } from "@/components/data-table/QuickFilterChips";
import { nextSortDirection } from "@/components/data-table/SortableHeader";
import { TableColumnsMenu } from "@/components/data-table/TableColumnsMenu";
import { TableDensityControl } from "@/components/data-table/TableDensityControl";
import { useTableDensity } from "@/components/data-table/table-density";
import { useTableColumns } from "@/components/data-table/useTableColumns";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { mergeOneExportUrl } from "@/lib/catalogue/mergeone-workbook-urls";
import {
  SUPPLIER_OFFER_VALIDITY_LABELS,
  SUPPLIER_OFFER_VALIDITY_STATES,
  type SupplierOfferValidityState,
} from "@/lib/catalogue/supplier-offer-validity";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { TARIFS_TABS, TARIFS_TABS_LABEL } from "@/lib/navigation/section-tabs";
import { cn } from "@/lib/utils";

const PriceBookCsvImport = dynamic(
  () => import("@/components/catalogue/PriceBookCsvImport").then((module) => module.PriceBookCsvImport),
  { ssr: false }
);
const BulkJsonPanel = dynamic(
  () => import("@/components/catalogue/prices-manager/BulkJsonPanel").then((module) => module.BulkJsonPanel),
  { ssr: false }
);
const DeletePriceModal = dynamic(
  () => import("@/components/catalogue/prices-manager/DeletePriceModal").then((module) => module.DeletePriceModal),
  { ssr: false }
);
const SupplierOfferFormModal = dynamic(
  () => import("@/components/catalogue/prices-manager/SupplierOfferFormModal").then((module) => module.SupplierOfferFormModal),
  { ssr: false }
);
const ProductPriceTemplateImport = dynamic(
  () => import("@/components/products/ProductPriceTemplateImport").then((module) => module.ProductPriceTemplateImport),
  { ssr: false }
);
const ProductReferencePricePanel = dynamic(
  () => import("@/components/products/ProductReferencePricePanel").then((module) => module.ProductReferencePricePanel),
  { ssr: false }
);
const ImportHistoryDialog = dynamic(
  () => import("@/components/products/ImportHistoryDialog").then((module) => module.ImportHistoryDialog),
  { ssr: false }
);

const STATE_OPTIONS = SUPPLIER_OFFER_VALIDITY_STATES.map((state) => ({
  value: state,
  label: SUPPLIER_OFFER_VALIDITY_LABELS[state],
}));

const PRICES_SORT_OPTIONS: SortOption[] = [
  { key: "supplier", label: "Fournisseur", defaultDirection: "asc" },
  { key: "product", label: "Article", defaultDirection: "asc" },
  { key: "unit_price_cents", label: "Prix HT", defaultDirection: "asc" },
  { key: "validity", label: "Validité", defaultDirection: "asc" },
  { key: "updated_at", label: "Dernière mise à jour", defaultDirection: "desc" },
];

const PRICE_PAGE_SIZES = [25, 50, 100] as const;

/** Query flag set by « Ajouter un tarif » in the Produits row menu. */
const NEW_TARIFF_PARAM = "new_tariff";
/** « Sans référence fournisseur »: `1` keeps the tariffs the reference price never retains. */
const MISSING_REFERENCE_PARAM = "missing_supplier_reference";

/** The counters above the table, each a toggle of the filter it counts (as Produits' quick filters). */
type PriceQuickFilter =
  | { id: string; kind: "state"; state: SupplierOfferValidityState; label: string }
  | { id: string; kind: "missing-reference"; label: string };

const QUICK_FILTERS: PriceQuickFilter[] = [
  { id: "state:current", kind: "state", state: "current", label: "À jour" },
  { id: "state:watch", kind: "state", state: "watch", label: "À surveiller" },
  { id: "state:expired", kind: "state", state: "expired", label: "Expirés" },
  { id: "state:upcoming", kind: "state", state: "upcoming", label: "À venir" },
  { id: "missing-reference", kind: "missing-reference", label: "Sans référence fournisseur" },
];

function quickFilterCount(filter: PriceQuickFilter, counters: SupplierPricesCounters) {
  return filter.kind === "missing-reference" ? counters.missingSupplierReference : counters[filter.state];
}

function plural(count: number, one: string, many: string) {
  return `${count.toLocaleString("fr-FR")} ${count === 1 ? one : many}`;
}

export function PricesManager({
  embedded = false,
  productId = null,
}: {
  embedded?: boolean;
  productId?: string | null;
}) {
  const role = useOptionalUserContext()?.profile?.tenant_role;
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // « Ajouter un tarif » from the Produits row menu lands here with this flag: the form opens on the product
  // at mount, and the flag leaves the address so a reload or « Précédent » does not reopen it.
  const [isFormOpen, setIsFormOpen] = useState(() => searchParams.get(NEW_TARIFF_PARAM) === "1");
  const [editingItem, setEditingItem] = useState<EnrichedPrice | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EnrichedPrice | null>(null);
  // The CSV wizard and the JSON mode open from the « … » menu, above the table; the affaire page opens the wizard.
  const [isCsvOpen, setIsCsvOpen] = useState(embedded);
  const [isBulkJsonOpen, setIsBulkJsonOpen] = useState(false);
  const [isTemplateImportOpen, setIsTemplateImportOpen] = useState(false);
  const [isImportHistoryOpen, setIsImportHistoryOpen] = useState(false);
  const [density, setDensity] = useTableDensity(PRICES_TABLE_ID);
  const priceColumns = useTableColumns(PRICE_COLUMNS_CONFIG);

  const querySearch = searchParams.get("q") ?? "";
  const [searchState, setSearchState] = useState(() => ({
    querySearch,
    value: querySearch,
  }));
  const searchInput =
    searchState.querySearch === querySearch ? searchState.value : querySearch;
  const setSearchInput = useCallback(
    (value: string) =>
      setSearchState((current) =>
        current.querySearch === querySearch && current.value === value
          ? current
          : { querySearch, value }
      ),
    [querySearch]
  );
  const page = Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const sizeParam = Number.parseInt(searchParams.get("size") ?? "25", 10);
  const pageSize = PRICE_PAGE_SIZES.includes(sizeParam as (typeof PRICE_PAGE_SIZES)[number])
    ? (sizeParam as (typeof PRICE_PAGE_SIZES)[number])
    : 25;
  const sort = PRICES_SORT_OPTIONS.some((option) => option.key === searchParams.get("sort"))
    ? searchParams.get("sort")!
    : "updated_at";
  const direction: SortDirection = searchParams.get("dir") === "asc" ? "asc" : "desc";
  const stateFilters = searchParams.getAll("state");
  const unitFilters = searchParams.getAll("unit");
  const missingReference = searchParams.get(MISSING_REFERENCE_PARAM) === "1";
  const supplierId = searchParams.get("supplier_id");

  const updateUrl = useCallback(
    (
      updates: Record<string, string | string[] | null>,
      options: { replace?: boolean; resetPage?: boolean } = {}
    ) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        next.delete(key);
        if (Array.isArray(value)) value.forEach((entry) => next.append(key, entry));
        else if (value) next.set(key, value);
      }
      if (options.resetPage !== false) next.delete("page");
      const href = next.size > 0 ? `${pathname}?${next.toString()}` : pathname;
      if (options.replace) router.replace(href, { scroll: false });
      else router.push(href, { scroll: false });
    },
    [pathname, router, searchParams]
  );

  const hasNewTariffFlag = searchParams.has(NEW_TARIFF_PARAM);
  const newTariffFlagDropped = useRef(false);
  useEffect(() => {
    if (!hasNewTariffFlag || newTariffFlagDropped.current) return;
    newTariffFlagDropped.current = true;
    updateUrl({ [NEW_TARIFF_PARAM]: null }, { replace: true, resetPage: false });
  }, [hasNewTariffFlag, updateUrl]);

  useEffect(() => {
    if (searchInput === querySearch) return;
    const timeout = window.setTimeout(
      () => updateUrl({ q: searchInput || null }, { replace: true }),
      300
    );
    return () => window.clearTimeout(timeout);
  }, [querySearch, searchInput, updateUrl]);

  const queryString = useMemo(() => {
    const query = new URLSearchParams({
      view: "page",
      page: String(page),
      size: String(pageSize),
      sort,
      dir: direction,
    });
    if (querySearch) query.set("q", querySearch);
    stateFilters.forEach((value) => query.append("state", value));
    unitFilters.forEach((value) => query.append("unit", value));
    if (missingReference) query.set(MISSING_REFERENCE_PARAM, "1");
    if (productId) query.set("product_id", productId);
    if (supplierId) query.set("supplier_id", supplierId);
    return query.toString();
  }, [direction, missingReference, page, pageSize, productId, querySearch, sort, stateFilters, supplierId, unitFilters]);

  const { data, items, pagination, stats, facets, loadError, isLoading, isValidating, refresh } =
    useSupplierPricesList({ queryString });
  const selectedSupplierId = editingItem?.supplier_id ?? null;
  const selectedProductId = editingItem?.product_id ?? productId;
  const {
    lookups,
    supplierOptions,
    productOptions,
    isSupplierLoading,
    isProductLoading,
    importLookupsStatus,
    searchSuppliers,
    searchProducts,
    reloadLookups,
    retryImportLookups,
  } = usePriceLookups({
    formOpen: (isFormOpen && editingItem === null) || (!isFormOpen && Boolean(productId)),
    importOpen: isCsvOpen,
    selectedSupplierId,
    selectedProductId,
  });
  const focusedProductName = productId
    ? items.find((item) => item.product_id === productId)?._productName ??
      productOptions.find((option) => option.value === productId)?.label ??
      null
    : null;
  const totalItems = pagination?.totalItems ?? 0;
  const totalPages = Math.max(pagination?.totalPages ?? 0, 1);
  const pageStart = totalItems === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = Math.min(page * pageSize, totalItems);
  const filterState: FilterState = {
    supplier_id: supplierId ?? "",
    unit: unitFilters,
    state: stateFilters,
  };

  const priceFilters = useMemo<FilterConfig[]>(() => {
    const filters: FilterConfig[] = [
      {
        type: "select",
        key: "supplier_id",
        label: "Fournisseur",
        placeholder: "Tous les fournisseurs",
        options: facets.suppliers.map((supplier) => ({ value: supplier.id, label: supplier.name })),
      },
    ];
    if (facets.units.length > 1 || unitFilters.length > 0) {
      filters.push({
        type: "multi-select",
        key: "unit",
        label: "Unité",
        placeholder: "Toutes les unités",
        options: facets.units.map((unit) => ({ value: unit, label: unit })),
      });
    }
    filters.push({
      type: "multi-select",
      key: "state",
      label: "État du tarif",
      placeholder: "Tous les états",
      options: STATE_OPTIONS,
    });
    return filters;
  }, [facets.suppliers, facets.units, unitFilters.length]);

  const quickFilterChips: QuickFilterChip[] = QUICK_FILTERS
    .filter((filter) => {
      // « À venir » shows when a tariff waits for its start, or while it filters the list.
      if (filter.kind !== "state" || filter.state !== "upcoming") return true;
      return stats.upcoming > 0 || isQuickFilterValueActive("upcoming", stateFilters);
    })
    .map((filter) => ({
      id: filter.id,
      label: filter.label,
      count: data ? quickFilterCount(filter, stats) : undefined,
      active: filter.kind === "state" ? isQuickFilterValueActive(filter.state, stateFilters) : missingReference,
    }));

  const handleFilterChange = useCallback(
    (key: string, value: FilterValue) => {
      if (Array.isArray(value)) updateUrl({ [key]: value });
      else if (typeof value === "string") updateUrl({ [key]: value || null });
    },
    [updateUrl]
  );

  function closeForm() {
    setIsFormOpen(false);
    setEditingItem(null);
  }

  function openCreateForm() {
    setEditingItem(null);
    setIsFormOpen(true);
  }

  function openEditForm(item: EnrichedPrice) {
    setEditingItem(item);
    setIsFormOpen(true);
  }

  // Bumped whenever this page creates, changes or removes offers: the reference price panel recomputes its
  // proposal on the basis already entered, instead of showing the offers as they were before.
  const [offersRevision, setOffersRevision] = useState(0);
  const handleOffersChanged = useCallback(async () => {
    setOffersRevision((current) => current + 1);
    await refresh();
  }, [refresh]);

  const handleImported = useCallback(() => {
    void handleOffersChanged().catch(() => undefined);
  }, [handleOffersChanged]);

  const counts = data
    ? `${plural(stats.total, "tarif", "tarifs")} · ${plural(stats.uniqueSuppliers, "fournisseur", "fournisseurs")}`
    : "Chargement…";

  const pageMenu = (
    <PageActionsMenu label="Ouvrir les actions des prix fournisseurs">
      <DropdownMenuGroup>
        <DropdownMenuLabel className="px-2 py-2 text-micro uppercase tracking-wide">Imports</DropdownMenuLabel>
        <DropdownMenuItem className="min-h-10 px-2" onSelect={() => setIsTemplateImportOpen(true)}>
          <UploadIcon aria-hidden="true" />
          Importer le modèle produits + tarifs
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-10 px-2" onSelect={() => setIsCsvOpen(true)}>
          <FileSpreadsheetIcon aria-hidden="true" />
          Importer un CSV de prix
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-10 px-2" onSelect={() => setIsBulkJsonOpen(true)}>
          <BracesIcon aria-hidden="true" />
          Mode avancé (JSON)
        </DropdownMenuItem>
        <DropdownMenuItem className="min-h-10 px-2" onSelect={() => setIsImportHistoryOpen(true)}>
          <HistoryIcon aria-hidden="true" />
          Historique des imports
        </DropdownMenuItem>
      </DropdownMenuGroup>
      <DropdownMenuSeparator />
      <MergeOneWorkbookMenuItems exportUrl={mergeOneExportUrl("tariffs", queryString)} exportFileName="mergeone-tarifs.xlsx" />
      <DropdownMenuSeparator />
      <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/suppliers" />}>
        <UsersIcon aria-hidden="true" />
        Gérer les fournisseurs
      </DropdownMenuItem>
      <DropdownMenuItem className="min-h-10 px-2" render={<Link href="/dashboard/products" />}>
        <PackageIcon aria-hidden="true" />
        Voir les produits
      </DropdownMenuItem>
    </PageActionsMenu>
  );

  const headerActions = (
    <div className="flex w-full gap-2 sm:w-auto">
      <Button
        size="lg"
        className="min-h-11 flex-1 sm:flex-none"
        leftIcon={<PlusIcon aria-hidden="true" />}
        onClick={openCreateForm}
      >
        Ajouter un tarif
      </Button>
      {pageMenu}
    </div>
  );

  const content = (
    <div className="space-y-4">
      {embedded ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">{counts}</p>
          {headerActions}
        </div>
      ) : null}

      {productId ? (
        <div role="status" aria-label="Filtre d’article" className="flex flex-wrap items-center gap-2">
          <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-full border border-border bg-surface-subtle py-1 pr-1 pl-2 text-sm">
            <span className="min-w-0 truncate">
              <span className="text-muted-foreground">Article :</span>{" "}
              <span className="font-medium text-foreground">{focusedProductName ?? "chargement de l’article…"}</span>
            </span>
            <IconButton
              variant="ghost"
              size="icon-sm"
              className="size-7 rounded-full"
              label="Retirer le filtre d’article"
              icon={<XIcon aria-hidden="true" />}
              onClick={() => updateUrl({ product_id: null, [NEW_TARIFF_PARAM]: null })}
            />
          </span>
          <Link
            className="text-sm text-primary underline-offset-4 hover:underline"
            href={`/dashboard/products?product_id=${encodeURIComponent(productId)}`}
          >
            Ouvrir la fiche article
          </Link>
        </div>
      ) : null}

      {productId ? <ProductReferencePricePanel key={productId} productId={productId} offersRevision={offersRevision} /> : null}

      {isCsvOpen ? (
        <section
          id="price-csv-import-panel"
          aria-labelledby="price-csv-import-title"
          data-slot="card"
          className="min-w-0 overflow-hidden rounded-card border border-border bg-surface"
        >
          <div className="flex items-start justify-between gap-4 border-b border-border px-card py-section-y">
            <div className="min-w-0">
              <h2 id="price-csv-import-title" className="text-base font-semibold text-foreground">
                Importer un CSV de prix
              </h2>
            </div>
            <Button variant="ghost" size="sm" leftIcon={<XIcon aria-hidden="true" />} onClick={() => setIsCsvOpen(false)}>
              Fermer
            </Button>
          </div>
          {/* Stays mounted while lookups (re)load or fail: unmounting would drop the chosen file and the import in progress. */}
          <PriceBookCsvImport
            onImported={handleImported}
            onLookupsUpdated={reloadLookups}
            lookups={lookups}
            lookupsStatus={importLookupsStatus}
            onRetryLookups={retryImportLookups}
          />
        </section>
      ) : null}

      {isBulkJsonOpen ? <BulkJsonPanel onCompleted={handleOffersChanged} onClose={() => setIsBulkJsonOpen(false)} /> : null}

      {data && !loadError && stats.total === 0 && totalItems === 0 && !embedded && role && canAddToCatalogue(role) &&
        !searchInput && !querySearch && !productId && !supplierId && !missingReference && !stateFilters.length && !unitFilters.length
        ? <CatalogueStart prices onTemplate={() => setIsTemplateImportOpen(true)} onCreate={openCreateForm}
            workbookHref="/dashboard/products/import-workbook" />
        : <>
      <ServerTableFilterBar
        searchValue={searchInput}
        searchPlaceholder="Rechercher un fournisseur, un article ou une référence fournisseur…"
        filterState={filterState}
        filters={priceFilters}
        sortOptions={PRICES_SORT_OPTIONS}
        sortState={{ key: sort, direction }}
        filteredCount={totalItems}
        totalCount={stats.total}
        totalInHeader
        resultCountLabel="tarifs"
        isPending={isValidating || searchInput !== querySearch}
        onSearchChange={setSearchInput}
        onFilterChange={handleFilterChange}
        onSortChange={(key, nextDirection) =>
          updateUrl({ sort: key, dir: nextDirection ?? "asc" })
        }
        onClearAll={() => {
          setSearchInput("");
          updateUrl({ q: null, supplier_id: null, unit: null, state: null, [MISSING_REFERENCE_PARAM]: null });
        }}
      />

      <section
        aria-label="Liste des prix fournisseurs"
        data-slot="card"
        className={cn(
          "@container min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card transition-opacity",
          isValidating && data && "opacity-70"
        )}
        aria-busy={isValidating}
      >
        <div className="flex items-center justify-end gap-4 border-b border-border px-card py-2">
          {totalPages > 1 ? (
            <p className="mr-auto min-w-0 text-xs text-muted-foreground">
              Lignes {pageStart}–{pageEnd}
            </p>
          ) : null}
          <div className="flex shrink-0 items-center gap-1">
            <TableDensityControl value={density} onChange={setDensity} />
            <TableColumnsMenu definitions={PRICE_COLUMNS} columns={priceColumns} />
            <IconButton
              variant="outline"
              size="icon-lg"
              label={isValidating ? "Actualisation en cours" : "Actualiser les prix fournisseurs"}
              disabled={isValidating}
              onClick={() => void refresh()}
              icon={
                <RefreshCwIcon
                  aria-hidden="true"
                  className={cn(isValidating && "animate-spin motion-reduce:animate-none")}
                />
              }
            />
          </div>
        </div>

        <QuickFilterChips
          chips={quickFilterChips}
          onToggle={(id, active) => {
            const filter = QUICK_FILTERS.find((candidate) => candidate.id === id);
            if (!filter) return;
            if (filter.kind === "state") updateUrl({ state: active ? null : [filter.state] });
            else updateUrl({ [MISSING_REFERENCE_PARAM]: active ? null : "1" });
          }}
        />

        {loadError ? (
          <div className="p-4">
            <Alert variant="danger">
              {userErrorMessage(loadError, "Impossible de charger les prix fournisseur.")}
            </Alert>
          </div>
        ) : null}

        <PricesTable
          items={items}
          isInitialLoading={isLoading && !data}
          isEmpty={Boolean(data) && stats.total === 0}
          totalItems={totalItems}
          density={density}
          sort={{ key: sort, direction }}
          onSort={(key) => updateUrl({
            sort: key,
            dir: nextSortDirection(
              { key: sort, direction },
              key,
              PRICES_SORT_OPTIONS.find((option) => option.key === key)?.defaultDirection,
            ),
          })}
          visibleColumns={priceColumns.visible}
          onEdit={openEditForm}
          onDelete={setDeleteTarget}
        />

        {totalItems > 0 ? (
          <ListPagination
            label="Pagination des prix fournisseurs"
            itemsLabel="Tarifs"
            page={page}
            totalPages={totalPages}
            pageSize={pageSize}
            pageSizes={PRICE_PAGE_SIZES}
            onPageChange={(nextPage) => updateUrl({ page: String(nextPage) }, { resetPage: false })}
            onPageSizeChange={(nextPageSize) => updateUrl({ size: String(nextPageSize) })}
          />
        ) : null}
      </section>
      </>}

      {isFormOpen ? (
        <SupplierOfferFormModal
          open={isFormOpen}
          item={editingItem}
          supplierOptions={editingItem ? [{ value: editingItem.supplier_id, label: editingItem._supplierName }] : supplierOptions}
          productOptions={editingItem ? [{ value: editingItem.product_id, label: editingItem._productName }] : productOptions}
          isSupplierLoading={isSupplierLoading}
          isProductLoading={isProductLoading}
          onSupplierQueryChange={searchSuppliers}
          onProductQueryChange={searchProducts}
          defaultProductId={productId}
          onClose={closeForm}
          onSaved={handleOffersChanged}
        />
      ) : null}

      {deleteTarget !== null ? (
        <DeletePriceModal
          open
          target={deleteTarget}
          onClose={() => setDeleteTarget(null)}
          onDeleted={handleOffersChanged}
        />
      ) : null}

      {isTemplateImportOpen ? (
        <ProductPriceTemplateImport
          open={isTemplateImportOpen}
          onClose={() => setIsTemplateImportOpen(false)}
          onImported={async () => {
            await Promise.all([handleOffersChanged(), reloadLookups()]);
          }}
        />
      ) : null}

      {isImportHistoryOpen ? (
        <ImportHistoryDialog
          open={isImportHistoryOpen}
          onOpenChange={setIsImportHistoryOpen}
          onChanged={handleOffersChanged}
        />
      ) : null}
    </div>
  );

  if (embedded) return content;
  return (
    <PageLayout
      tabs={<PageTabs label={TARIFS_TABS_LABEL} tabs={TARIFS_TABS} section="tarifs" />}
      header={<PageHeader title="Prix fournisseurs" description={counts} actions={headerActions} />}
    >
      {content}
    </PageLayout>
  );
}
