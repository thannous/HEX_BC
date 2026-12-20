"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { CatalogueStart } from "@/components/catalogue/CatalogueStart";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { PlusIcon, RefreshCwIcon, TagsIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import { nextSortDirection } from "@/components/data-table/SortableHeader";
import { TableDensityControl } from "@/components/data-table/TableDensityControl";
import { useTableDensity } from "@/components/data-table/table-density";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";
import { ServerTableFilterBar } from "@/components/TableFilterBar";
import type {
  FilterConfig,
  FilterState,
  FilterValue,
  SortDirection,
  SortOption,
} from "@/components/TableFilterBar";
import { ProductCatalogueMenu } from "@/components/products/ProductCatalogueMenu";
import { mergeOneExportUrl } from "@/lib/catalogue/mergeone-workbook-urls";
import { ProductColumnsMenu } from "@/components/products/ProductColumnsMenu";
import { PRODUCTS_TABLE_ID } from "@/components/products/product-columns";
import { ProductsPagination } from "@/components/products/ProductsPagination";
import { ProductsQuickFilters } from "@/components/products/ProductsQuickFilters";
import { ProductsTable } from "@/components/products/ProductsTable";
import type { ProductCatalogueCounters, ProductView } from "@/components/products/product-view";
import { useProductColumns } from "@/components/products/useProductColumns";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { NativeSelect } from "@/components/ui/native-select";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";
import { bulkValidationSummary, CATALOGUE_BULK_INCOMPLETE } from "@/lib/catalogue/import-review-feedback";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import type { fetchEstimateAssemblyOptions } from "@/lib/estimates/assemblies-client";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { assignProductsSupplyType, validateDraftProducts } from "@/lib/catalogue/import-review-client";
import type { LatestTemplateImport } from "@/lib/catalogue/import-review-contract";
import { PRODUCT_VALIDATION_INCOMPLETE } from "@/lib/catalogue/product-validation";
import { cn } from "@/lib/utils";

import type {
  ProductPayload,
  ProductRecord,
  ProductSupplyType,
} from "@/components/products/ProductFormModal";
import type { AssemblyEditorInput } from "@/components/estimates/AssemblyEditorDialog";

const ProductFormModal = dynamic(
  () => import("@/components/products/ProductFormModal").then((module) => module.ProductFormModal),
  { ssr: false }
);
const ProductReferencePricePanel = dynamic(
  () => import("@/components/products/ProductReferencePricePanel").then((module) => module.ProductReferencePricePanel),
  { loading: () => <LoadingState /> }
);
const ProductCsvImport = dynamic(
  () => import("@/components/products/ProductCsvImport").then((module) => module.ProductCsvImport),
  { ssr: false }
);
const SupplyTypeSuppliersDialog = dynamic(
  () => import("@/components/products/SupplyTypeSuppliersDialog").then((module) => module.SupplyTypeSuppliersDialog),
  { ssr: false }
);
const ImportHistoryDialog = dynamic(
  () => import("@/components/products/ImportHistoryDialog").then((module) => module.ImportHistoryDialog),
  { ssr: false }
);
const AssemblyEditorDialog = dynamic(
  () => import("@/components/estimates/AssemblyEditorDialog").then((module) => module.AssemblyEditorDialog),
  { ssr: false }
);
// Shown once the member's latest template import is read: loaded then, out of the page's bundle.
const TemplateImportBanner = dynamic(
  () => import("@/components/products/TemplateImportBanner").then((module) => module.TemplateImportBanner),
  { ssr: false }
);
const ProductPriceTemplateImport = dynamic(
  () => import("@/components/products/ProductPriceTemplateImport").then((module) => module.ProductPriceTemplateImport),
  { ssr: false }
);

type ProductPageResponse = {
  items: ProductView[];
  pagination: {
    page: number;
    size: 25 | 50 | 100;
    totalItems: number;
    totalPages: number;
  };
  counters: ProductCatalogueCounters;
  facets: {
    materials: string[];
    units: string[];
  };
  supplyTypes: ProductSupplyType[];
};

const PRODUCT_SORT_OPTIONS: SortOption[] = [
  { key: "designation", label: "Désignation", defaultDirection: "asc" },
  { key: "reference", label: "Référence", defaultDirection: "asc" },
  { key: "supply_type_name", label: "Famille", defaultDirection: "asc" },
  { key: "material", label: "Matière", defaultDirection: "asc" },
  { key: "unit_price_cents", label: "Prix de référence" },
  {
    key: "updated_at",
    label: "Dernière modification",
    defaultDirection: "desc",
  },
  // Imported note of a draft: best-rated first, unrated last. Offered, never applied on its own.
  { key: "reliability_score", label: "Fiabilité", defaultDirection: "desc" },
];

/** The article's reference price, as the « État du prix » column shows it. Supplier tariffs: the tarifs page. */
const REFERENCE_PRICE_OPTIONS = [
  { value: "set", label: "Prix retenu" },
  { value: "missing", label: "Sans prix" },
];

const STATUS_OPTIONS = [
  { value: "active", label: "Actifs" },
  { value: "archived", label: "Archivés" },
];

const CATALOGUE_STATUS_OPTIONS = [
  { value: "draft", label: "Brouillons" },
  { value: "validated", label: "Validés" },
];

const PRODUCT_PAGE_SIZES = [25, 50, 100] as const;
type ProductPageSize = (typeof PRODUCT_PAGE_SIZES)[number];

const EMPTY_COUNTERS: ProductCatalogueCounters = {
  active: 0,
  covered: 0,
  withoutSupplierPrice: 0,
  stale: 0,
  draft: 0,
  archived: 0,
  withReferencePrice: 0,
  withoutReferencePrice: 0,
};

function toOptions(values: string[]) {
  return values.map((value) => ({ value, label: value }));
}

/** The ouvrage client and its contracts (zod), loaded when a kit or an article's role needs them: kept out of the page's bundle. */
function loadAssembliesClient() {
  return import("@/lib/estimates/assemblies-client");
}

async function loadEstimateAssemblyOptions() {
  return (await loadAssembliesClient()).fetchEstimateAssemblyOptions();
}

/** « Créer un kit »: the editor's lines are limited to 50, as an ouvrage's. */
const KIT_MAX_ARTICLES = 50;

/** The articles a kit starts from and the member's editor options, read when « Créer un kit » is chosen. */
type KitEditorState = {
  articles: ProductView[];
  options: Awaited<ReturnType<typeof fetchEstimateAssemblyOptions>>;
};

/** The refusal of a draft that lacks a field required for validation (HTTP 422). */
function isIncompleteValidationRefusal(error: unknown) {
  return (
    error instanceof Error &&
    (error as Error & { code?: unknown }).code === PRODUCT_VALIDATION_INCOMPLETE
  );
}

export default function ProductsPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const confirm = useConfirm();
  // The dashboard layout reads the member of the active tenant on the server. Only its administrators create a
  // supply type (`createSupplyType` checks it again): no « Nouvelle famille » the server would refuse.
  const tenantRole = useOptionalUserContext()?.profile?.tenant_role;
  const canCreateSupplyType = tenantRole === "admin";
  const productColumns = useProductColumns();
  /** Articles of the page chosen for an action on several at once (TI-711), and the supply type to give them. */
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());
  const [bulkSupplyTypeId, setBulkSupplyTypeId] = useState("");
  const [density, setDensity] = useTableDensity(PRODUCTS_TABLE_ID);
  const [bulkAction, setBulkAction] = useState<"validate" | "assign" | "kit" | null>(null);
  const [kitEditor, setKitEditor] = useState<KitEditorState | null>(null);
  const [isKitSaving, setIsKitSaving] = useState(false);
  const [editingProduct, setEditingProduct] = useState<ProductRecord | null>(
    null,
  );
  const [isFormOpen, setIsFormOpen] = useState(() => Boolean(tenantRole && canAddToCatalogue(tenantRole) &&
    searchParams.get("new") === "article" && !searchParams.has("product_id")));
  useEffect(() => {
    if (searchParams.get("new") !== "article" || searchParams.has("product_id")) return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete("new");
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  }, [pathname, router, searchParams]);
  const [referenceProduct, setReferenceProduct] = useState<ProductRecord | null>(null);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isTemplateImportOpen, setIsTemplateImportOpen] = useState(false);
  const [isSupplyTypesOpen, setIsSupplyTypesOpen] = useState(false);
  const [isImportHistoryOpen, setIsImportHistoryOpen] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const requestedProductId = searchParams.get("product_id");
  const productReturnQuery = searchParams.toString();
  const [isOpeningProduct, setIsOpeningProduct] = useState(false);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [updatingStatusId, setUpdatingStatusId] = useState<string | null>(null);
  const querySearch = searchParams.get("q") ?? "";
  const [searchInput, setSearchInput] = useState(querySearch);
  const page = Math.max(
    1,
    Number.parseInt(searchParams.get("page") ?? "1", 10) || 1,
  );
  const sizeParam = Number.parseInt(searchParams.get("size") ?? "25", 10);
  const pageSize: ProductPageSize = PRODUCT_PAGE_SIZES.includes(sizeParam as ProductPageSize)
    ? (sizeParam as ProductPageSize)
    : 25;
  const sort = PRODUCT_SORT_OPTIONS.some(
    (option) => option.key === searchParams.get("sort"),
  )
    ? searchParams.get("sort")!
    : "designation";
  const direction: SortDirection =
    searchParams.get("dir") === "desc" ? "desc" : "asc";
  const materialFilters = searchParams.getAll("material");
  const supplyTypeFilters = searchParams.getAll("supply_type");
  const unitFilters = searchParams.getAll("unit");
  /** The article's reference price: « Prix retenu » (set) or « Sans prix » (missing). */
  const referencePriceFilters = searchParams.getAll("reference_price");
  const statusFilters = searchParams.getAll("status");
  const catalogueStatusFilters = searchParams.getAll("catalogue_status");
  /** One import of the company: « voir ces articles » of the banner, or of the history. */
  const importBatchFilter = searchParams.get("import_batch");

  const updateUrl = useCallback(
    (
      updates: Record<string, string | string[] | null>,
      options: { replace?: boolean; resetPage?: boolean } = {},
    ) => {
      const next = new URLSearchParams(searchParams.toString());
      for (const [key, value] of Object.entries(updates)) {
        next.delete(key);
        if (Array.isArray(value)) {
          value.forEach((entry) => next.append(key, entry));
        } else if (value) {
          next.set(key, value);
        }
      }
      if (options.resetPage !== false) next.delete("page");
      const href = next.size > 0 ? `${pathname}?${next.toString()}` : pathname;
      if (options.replace) window.history.replaceState(null, "", href);
      else window.history.pushState(null, "", href);
    },
    [pathname, searchParams],
  );

  useEffect(() => {
    if (!requestedProductId) return;
    let cancelled = false;
    setIsOpeningProduct(true);
    setFormError(null);
    void fetchApi<{ items: ProductRecord[] }>(
      `/api/catalogue?id=${encodeURIComponent(requestedProductId)}&include_inactive=true&limit=1`,
    ).then((response) => {
      if (cancelled) return;
      const product = response.items.find((item) => item.id === requestedProductId);
      if (!product) throw new Error("Ce produit est introuvable ou n’est plus accessible.");
      setEditingProduct(product);
      setIsFormOpen(true);
      const next = new URLSearchParams(productReturnQuery);
      next.delete("product_id");
      router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
    }).catch((error: unknown) => {
      if (!cancelled) {
        setFormError(error instanceof Error ? error.message : "Impossible d’ouvrir la fiche produit.");
      }
    }).finally(() => {
      if (!cancelled) setIsOpeningProduct(false);
    });
    return () => { cancelled = true; };
  }, [pathname, productReturnQuery, requestedProductId, router]);

  useEffect(() => {
    setSearchInput(querySearch);
  }, [querySearch]);

  useEffect(() => {
    if (searchInput === querySearch) return;
    const timeout = window.setTimeout(() => {
      updateUrl({ q: searchInput || null }, { replace: true });
    }, 300);
    return () => window.clearTimeout(timeout);
  }, [querySearch, searchInput, updateUrl]);

  const apiUrl = useMemo(() => {
    const query = new URLSearchParams({
      view: "page",
      page: String(page),
      size: String(pageSize),
      sort,
      dir: direction,
    });
    if (querySearch) query.set("q", querySearch);
    materialFilters.forEach((value) => query.append("material", value));
    supplyTypeFilters.forEach((value) => query.append("supply_type", value));
    unitFilters.forEach((value) => query.append("unit", value));
    referencePriceFilters.forEach((value) => query.append("reference_price", value));
    statusFilters.forEach((value) => query.append("status", value));
    catalogueStatusFilters.forEach((value) => query.append("catalogue_status", value));
    if (importBatchFilter) query.set("import_batch", importBatchFilter);
    return `/api/catalogue?${query.toString()}`;
  }, [
    catalogueStatusFilters,
    importBatchFilter,
    supplyTypeFilters,
    direction,
    materialFilters,
    page,
    pageSize,
    querySearch,
    referencePriceFilters,
    sort,
    statusFilters,
    unitFilters,
  ]);

  const {
    data,
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<ProductPageResponse>(apiUrl, fetchApi, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
    keepPreviousData: true,
  });

  // The member's latest template import, for the banner and the name of the import filter.
  const { data: latestImport, mutate: mutateLatestImport } = useSWR<LatestTemplateImport>(
    "/api/catalogue/import-batches/latest-template", fetchApi, { revalidateOnFocus: false },
  );
  const latestTemplateImport = latestImport?.item ?? null;

  // The member's labour roles, as the ouvrage editor lists them: offered as an article's role (kits, lot 0).
  const { data: assemblyOptions } = useSWR(
    isFormOpen ? "estimate-assembly-options" : null, loadEstimateAssemblyOptions, { revalidateOnFocus: false },
  );

  const products = data?.items ?? [];
  // A selection names the rows on screen: another page or another filter starts an empty one.
  useEffect(() => {
    setSelectedIds(new Set());
  }, [apiUrl]);
  const selectedProducts = products.filter((product) => selectedIds.has(product.id));
  const selectedDrafts = selectedProducts.filter((product) => product.catalogue_status === "draft");
  // Kits, lot B: the validated, active articles of the selection, as the ouvrage editor's catalogue search offers them.
  const kitArticles = selectedProducts.filter((product) => product.catalogue_status !== "draft" && product.is_active);
  const kitLeftOut = selectedProducts.length - kitArticles.length;

  async function openKitEditor() {
    setBulkAction("kit");
    setFormError(null);
    setSuccessMessage(null);
    try {
      // The member's labour roles and supply types, read before the lines copy an article's role.
      const options = await loadEstimateAssemblyOptions();
      setKitEditor({ articles: kitArticles, options });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Impossible d’ouvrir l’éditeur d’ouvrage.");
    } finally {
      setBulkAction(null);
    }
  }

  async function createKit(input: AssemblyEditorInput) {
    setIsKitSaving(true);
    setFormError(null);
    try {
      const { createEstimateAssembly } = await loadAssembliesClient();
      const assembly = await createEstimateAssembly(input);
      setKitEditor(null);
      setSelectedIds(new Set());
      setSuccessMessage(`Ouvrage « ${assembly.name} » créé dans la bibliothèque d’ouvrages. Brouillon à valider avant utilisation en devis.`);
    } catch (error) {
      // The editor stays open with its lines; the page says why.
      setFormError(error instanceof Error ? error.message : "Impossible de créer l’ouvrage.");
    } finally {
      setIsKitSaving(false);
    }
  }

  async function runBulk(action: "validate" | "assign") {
    setBulkAction(action);
    setFormError(null);
    setSuccessMessage(null);
    const plural = (count: number, one: string, many: string) => `${count.toLocaleString("fr-FR")} ${count === 1 ? one : many}`;
    try {
      if (action === "validate") {
        const result = await validateDraftProducts({ ids: selectedDrafts.map((product) => product.id) });
        setSuccessMessage(bulkValidationSummary(result));
      } else {
        const { updated } = await assignProductsSupplyType(selectedProducts.map((product) => product.id), bulkSupplyTypeId);
        const left = selectedProducts.length - updated;
        setSuccessMessage(
          `Famille donnée à ${plural(updated, "article", "articles")}.`
          + (left > 0 ? ` ${plural(left, "article inchangé", "articles inchangés")} : il la portait déjà, ou vous ne pouvez pas le modifier.` : ""),
        );
      }
      setSelectedIds(new Set());
      await mutate();
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "L’action n’a pas pu être appliquée aux articles sélectionnés.");
      if (isEstimateApiError(error) && error.code === CATALOGUE_BULK_INCOMPLETE) {
        setSelectedIds(new Set());
        await mutate().catch(() => undefined);
      }
    } finally {
      setBulkAction(null);
    }
  }
  const totalItems = data?.pagination.totalItems ?? 0;
  const totalPages = Math.max(data?.pagination.totalPages ?? 0, 1);
  const globalTotal =
    (data?.counters.withReferencePrice ?? 0) + (data?.counters.withoutReferencePrice ?? 0);

  const productFilters = useMemo<FilterConfig[]>(
    () => [
      {
        type: "multi-select",
        key: "supply_type",
        label: "Famille",
        placeholder: "Toutes les familles",
        options: (data?.supplyTypes ?? []).map((supplyType) => ({ value: supplyType.id, label: supplyType.name })),
      },
      {
        type: "multi-select",
        key: "material",
        label: "Matière",
        placeholder: "Toutes les matières",
        options: toOptions(data?.facets.materials ?? []),
      },
      {
        type: "multi-select",
        key: "unit",
        label: "Unité",
        placeholder: "Toutes les unités",
        options: toOptions(data?.facets.units ?? []),
      },
      {
        type: "multi-select",
        key: "reference_price",
        label: "État du prix",
        placeholder: "Tous les prix",
        options: REFERENCE_PRICE_OPTIONS,
      },
      {
        type: "multi-select",
        key: "status",
        label: "Statut",
        placeholder: "Tous les statuts",
        options: STATUS_OPTIONS,
      },
      {
        type: "multi-select",
        key: "catalogue_status",
        label: "Validation",
        placeholder: "Brouillons et validés",
        options: CATALOGUE_STATUS_OPTIONS,
      },
    ],
    [data?.facets.materials, data?.facets.units, data?.supplyTypes],
  );

  const stats = data?.counters ?? EMPTY_COUNTERS;
  const pageStart = totalItems === 0 ? 0 : (page - 1) * pageSize + 1;
  const pageEnd = Math.min(page * pageSize, totalItems);
  const filterState: FilterState = {
    supply_type: supplyTypeFilters,
    material: materialFilters,
    unit: unitFilters,
    reference_price: referencePriceFilters,
    status: statusFilters,
    catalogue_status: catalogueStatusFilters,
  };

  const handleFilterChange = useCallback(
    (key: string, value: FilterValue) => {
      if (Array.isArray(value)) updateUrl({ [key]: value });
      else if (typeof value === "string") updateUrl({ [key]: value || null });
    },
    [updateUrl],
  );

  function openCreateForm() {
    setEditingProduct(null);
    setFormError(null);
    setSuccessMessage(null);
    setIsFormOpen(true);
  }

  function openEditForm(product: ProductRecord) {
    setEditingProduct(product);
    setFormError(null);
    setSuccessMessage(null);
    setIsFormOpen(true);
  }

  function openCsvImport() {
    setSuccessMessage(null);
    setFormError(null);
    setIsImportOpen(true);
  }

  function openTemplateImport() {
    setSuccessMessage(null);
    setFormError(null);
    setIsTemplateImportOpen(true);
  }

  function handleFormOpenChange(open: boolean) {
    if (isSaving) return;
    setIsFormOpen(open);
    if (!open) {
      setEditingProduct(null);
      setFormError(null);
    }
  }

  async function saveProduct(payload: ProductPayload) {
    setIsSaving(true);
    setFormError(null);
    setSuccessMessage(null);

    try {
      const saved = await fetchApi<{ item: { reference?: string | null } }>("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingProduct
            ? { action: "update", id: editingProduct.id, item: payload }
            : { action: "create", item: payload },
        ),
      });
      await mutate();
      setIsFormOpen(false);
      setEditingProduct(null);
      if (payload.catalogue_status === "validated") {
        setSuccessMessage("Article validé.");
      } else {
        setSuccessMessage(
          editingProduct
            ? "Produit mis à jour."
            : `Produit ajouté à la base.${saved.item.reference ? ` Référence : ${saved.item.reference}.` : ""}`,
        );
      }
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Enregistrement impossible.",
      );
    } finally {
      setIsSaving(false);
    }
  }

  async function toggleArchive(product: ProductRecord) {
    const nextIsActive = !product.is_active;
    if (!nextIsActive) {
      const confirmed = await confirm({
        title: `Archiver « ${product.designation} » ?`,
        description:
          "Il ne sera plus proposé dans les nouveaux chiffrages, mais son historique sera conservé. Vous pourrez le restaurer à tout moment.",
        confirmLabel: "Archiver",
        tone: "danger",
      });
      if (!confirmed) return;
    }

    setUpdatingStatusId(product.id);
    setSuccessMessage(null);
    try {
      await fetchApi("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          id: product.id,
          item: { is_active: nextIsActive },
        }),
      });
      await mutate();
      setSuccessMessage(
        nextIsActive ? "Produit restauré." : "Produit archivé.",
      );
    } catch (error) {
      setFormError(
        error instanceof Error ? error.message : "Mise à jour impossible.",
      );
    } finally {
      setUpdatingStatusId(null);
    }
  }

  async function validateProduct(product: ProductRecord) {
    setUpdatingStatusId(product.id);
    setSuccessMessage(null);
    setFormError(null);
    try {
      await fetchApi("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update",
          id: product.id,
          item: { catalogue_status: "validated" },
        }),
      });
      await mutate();
      setSuccessMessage("Article validé.");
    } catch (error) {
      // An incomplete draft opens on its form, where the missing fields are marked and the
      // server's sentence is shown; any other failure is reported like an archive failure.
      if (isIncompleteValidationRefusal(error)) {
        setEditingProduct(product);
        setIsFormOpen(true);
      }
      setFormError(
        error instanceof Error ? error.message : "Validation impossible.",
      );
    } finally {
      setUpdatingStatusId(null);
    }
  }

  return (
    <PageLayout className="animate-fade-in" tabs={<PageTabs label={REFERENTIEL_TABS_LABEL} tabs={REFERENTIEL_TABS} section="referentiel" />} header={
      <PageHeader
        title="Produits & prix de référence"
        meta={
          <Badge variant="outline" className="font-mono">
            {data ? `${stats.active.toLocaleString("fr-FR")} produits actifs` : "Chargement…"}
          </Badge>
        }
        actions={
          <div className="flex w-full gap-2 sm:w-auto">
            <Button
              size="lg"
              className="min-h-11 flex-1 sm:flex-none"
              leftIcon={<PlusIcon aria-hidden="true" />}
              onClick={openCreateForm}
            >
              Ajouter
            </Button>
            <ProductCatalogueMenu
              stats={stats}
              onTemplateImport={openTemplateImport}
              onCsvImport={openCsvImport}
              workbookImportHref={`/dashboard/products/import-workbook${productReturnQuery ? `?${productReturnQuery}` : ""}`}
              // The same rule as the preview page: who may add to the catalogue.
              supplierBasePreviewHref={tenantRole && canAddToCatalogue(tenantRole) ? "/dashboard/products/import-supplier-base" : undefined}
              onSupplyTypes={() => setIsSupplyTypesOpen(true)}
              onImportHistory={() => setIsImportHistoryOpen(true)}
              exportUrl={mergeOneExportUrl("articles", apiUrl.split("?")[1] ?? "")}
            />
          </div>
        }
      />
    }>

      <div className="mb-6 space-y-4 empty:hidden">
        {isOpeningProduct ? (
          <LoadingState label="Ouverture de la fiche produit…" className="justify-start py-0" />
        ) : null}
        {latestTemplateImport ? (
          <TemplateImportBanner
            latest={latestTemplateImport}
            onUndone={async (summary) => {
              setFormError(null);
              setSuccessMessage(summary);
              if (importBatchFilter === latestTemplateImport.id) updateUrl({ import_batch: null });
              await Promise.all([mutate(), mutateLatestImport()]);
            }}
            onUndoFailed={(message) => {
              setSuccessMessage(null);
              setFormError(message);
            }}
          />
        ) : null}
        {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}
        {!isFormOpen && !kitEditor && formError ? <Alert variant="danger">{formError}</Alert> : null}
      </div>

      {importBatchFilter ? (
        <div
          role="status"
          aria-label="Filtre d’import"
          className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-control border border-border bg-surface-subtle px-4 py-2 text-sm"
        >
          <span className="min-w-0 wrap-anywhere">
            {latestTemplateImport?.id === importBatchFilter && latestTemplateImport.source_name
              ? `Articles de l’import « ${latestTemplateImport.source_name} »`
              : "Articles d’un import"}
          </span>
          <Button variant="ghost" size="sm" onClick={() => updateUrl({ import_batch: null })}>
            Retirer ce filtre
          </Button>
        </div>
      ) : null}

      {data && !loadError && globalTotal === 0 && totalItems === 0 && tenantRole && canAddToCatalogue(tenantRole) &&
        !querySearch && !searchInput && !importBatchFilter && Object.values(filterState).every((values) => Array.isArray(values) && values.length === 0)
        ? <CatalogueStart onTemplate={openTemplateImport} onCreate={openCreateForm}
            workbookHref="/dashboard/products/import-workbook" />
        : <>
      <ServerTableFilterBar
        compact
        searchValue={searchInput}
        searchPlaceholder="Rechercher une référence, une matière, une nuance ou une dimension…"
        filterState={filterState}
        filters={productFilters}
        sortOptions={PRODUCT_SORT_OPTIONS}
        sortState={{ key: sort, direction }}
        filteredCount={totalItems}
        totalCount={globalTotal}
        totalInHeader={Boolean(data) && stats.active === globalTotal}
        resultCountLabel="produits"
        isPending={isValidating || searchInput !== querySearch}
        onSearchChange={setSearchInput}
        onFilterChange={handleFilterChange}
        onSortChange={(key, nextDirection) =>
          updateUrl({ sort: key, dir: nextDirection ?? "asc" })
        }
        onClearAll={() => {
          setSearchInput("");
          updateUrl({
            q: null,
            supply_type: null,
            material: null,
            unit: null,
            reference_price: null,
            status: null,
            catalogue_status: null,
            import_batch: null,
          });
        }}
      />

      <section
        aria-label="Base produits"
        data-slot="card" className={cn(
          "min-w-0 overflow-hidden rounded-card border border-border bg-surface shadow-card transition-opacity",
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
            <Link
              className={buttonVariants({
                variant: "ghost",
                size: "sm",
                className: "hidden min-h-10 text-primary sm:inline-flex",
              })}
              href="/dashboard/prices"
            >
              <TagsIcon aria-hidden="true" />
              Tarifs fournisseurs
            </Link>
            <ProductColumnsMenu columns={productColumns} />
            <IconButton
              variant="outline"
              size="icon-lg"
              label={isValidating ? "Actualisation en cours" : "Actualiser les produits"}
              disabled={isValidating}
              onClick={() => void mutate()}
              icon={
                <RefreshCwIcon
                  aria-hidden="true"
                  className={cn(isValidating && "animate-spin motion-reduce:animate-none")}
                />
              }
            />
          </div>
        </div>

        <ProductsQuickFilters
          counters={data?.counters}
          filterValues={{
            reference_price: referencePriceFilters,
            catalogue_status: catalogueStatusFilters,
            status: statusFilters,
          }}
          onToggle={(filter, active) => updateUrl({ [filter.key]: active ? null : [filter.value] })}
        />

        {selectedProducts.length > 0 ? (
          <div
            role="group"
            aria-label="Actions sur les articles sélectionnés"
            className="flex flex-wrap items-center gap-2 border-b border-border bg-surface-subtle px-card py-2"
          >
            <span className="text-sm font-medium">
              {`${selectedProducts.length.toLocaleString("fr-FR")} ${selectedProducts.length === 1 ? "article sélectionné" : "articles sélectionnés"}`}
            </span>
            {tenantRole === "admin" && selectedDrafts.length > 0 ? (
              <Button size="sm" loading={bulkAction === "validate"} disabled={bulkAction !== null} onClick={() => void runBulk("validate")}>
                {`Valider ${selectedDrafts.length.toLocaleString("fr-FR")} ${selectedDrafts.length === 1 ? "brouillon" : "brouillons"}`}
              </Button>
            ) : null}
            {(data?.supplyTypes ?? []).length > 0 ? (
              <>
                <NativeSelect
                  size="sm"
                  wrapperClassName="w-56"
                  aria-label="Famille à donner aux articles sélectionnés"
                  value={bulkSupplyTypeId}
                  disabled={bulkAction !== null}
                  onChange={(event) => setBulkSupplyTypeId(event.currentTarget.value)}
                >
                  <option value="">Famille…</option>
                  {(data?.supplyTypes ?? []).map((type) => <option key={type.id} value={type.id}>{type.name}</option>)}
                </NativeSelect>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={bulkAction === "assign"}
                  disabled={bulkAction !== null || !bulkSupplyTypeId}
                  onClick={() => void runBulk("assign")}
                >
                  Donner cette famille
                </Button>
              </>
            ) : null}
            {canWriteEstimateWorkflows(tenantRole) && kitArticles.length > 0 ? (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  loading={bulkAction === "kit"}
                  disabled={bulkAction !== null || kitArticles.length > KIT_MAX_ARTICLES}
                  onClick={() => void openKitEditor()}
                >
                  {`Créer un kit avec ${kitArticles.length.toLocaleString("fr-FR")} ${kitArticles.length === 1 ? "article" : "articles"}`}
                </Button>
                {kitArticles.length > KIT_MAX_ARTICLES ? (
                  <span className="text-xs text-warning">{`${KIT_MAX_ARTICLES} articles au plus par kit`}</span>
                ) : null}
                {kitLeftOut > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {kitLeftOut === 1
                      ? "1 brouillon ou article archivé non repris"
                      : `${kitLeftOut.toLocaleString("fr-FR")} brouillons ou articles archivés non repris`}
                  </span>
                ) : null}
              </>
            ) : null}
            <Button variant="ghost" size="sm" disabled={bulkAction !== null} onClick={() => setSelectedIds(new Set())}>
              Désélectionner
            </Button>
          </div>
        ) : null}

        {loadError ? (
          <div className="p-4">
            <Alert variant="danger">
              {loadError instanceof Error
                ? loadError.message
                : "Impossible de charger la base produits."}
            </Alert>
          </div>
        ) : null}

        <ProductsTable
          products={products}
          isInitialLoading={isLoading && !data}
          isCatalogueEmpty={globalTotal === 0}
          totalItems={totalItems}
          updatingStatusId={updatingStatusId}
          density={density}
          sort={{ key: sort, direction }}
          onSort={(key) => {
            // The sorted column reverses; another one starts in its own direction, as in the sort control.
            updateUrl({
              sort: key,
              dir: nextSortDirection({ key: sort, direction }, key, PRODUCT_SORT_OPTIONS.find((option) => option.key === key)?.defaultDirection),
            });
          }}
          onTemplateImport={openTemplateImport}
          workbookImportHref={`/dashboard/products/import-workbook${productReturnQuery ? `?${productReturnQuery}` : ""}`}
          onEdit={openEditForm}
          onReviewPrice={setReferenceProduct}
          onToggleArchive={(product) => void toggleArchive(product)}
          onValidate={(product) => void validateProduct(product)}
          selectedIds={selectedIds}
          onSelectionChange={tenantRole === "admin" || tenantRole === "engineer" ? setSelectedIds : undefined}
          visibleColumns={productColumns.visible}
        />

        {totalItems > 0 ? (
          <ProductsPagination
            page={page}
            totalPages={totalPages}
            pageSize={pageSize}
            pageSizes={PRODUCT_PAGE_SIZES}
            onPageChange={(nextPage) =>
              updateUrl({ page: String(nextPage) }, { resetPage: false })
            }
            onPageSizeChange={(size) => updateUrl({ size: String(size) })}
          />
        ) : null}
      </section>
      </>}

      <Dialog
        open={Boolean(referenceProduct)}
        onOpenChange={(open) => {
          if (!open) setReferenceProduct(null);
        }}
      >
        <DialogContent size="xl">
          <DialogHeader>
            <DialogTitle>{referenceProduct?.designation}</DialogTitle>
          </DialogHeader>
          {referenceProduct ? (
            <ProductReferencePricePanel
              key={referenceProduct.id}
              productId={referenceProduct.id}
              onValidated={() => {
                void mutate();
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      {isFormOpen ? (
        <ProductFormModal
          key={editingProduct?.id ?? "new"}
          open={isFormOpen}
          product={editingProduct}
          isSaving={isSaving}
          error={formError}
          materialSuggestions={data?.facets.materials}
          supplyTypes={data?.supplyTypes}
          laborRoles={assemblyOptions?.laborRoles}
          canCreateSupplyType={canCreateSupplyType}
          canChangeReference={tenantRole === "admin"}
          onSupplyTypeCreated={() => void mutate()}
          onSuppliersChanged={() => void mutate()}
          onOpenChange={handleFormOpenChange}
          onSubmit={saveProduct}
        />
      ) : null}
      {kitEditor ? (
        <AssemblyEditorDialog
          isSubmitting={isKitSaving}
          initialValue={null}
          initialArticles={kitEditor.articles}
          laborRoles={kitEditor.options.laborRoles}
          supplyTypes={kitEditor.options.supplyTypes}
          availableAssemblies={kitEditor.options.assemblies}
          error={formError}
          onClose={() => {
            setKitEditor(null);
            setFormError(null);
          }}
          onProductSaved={() => void mutate().catch(() => setFormError("Article enregistré. Actualisez le catalogue pour voir les changements."))}
          onSubmit={createKit}
        />
      ) : null}
      {isImportOpen ? (
        <ProductCsvImport
          open={isImportOpen}
          onClose={() => setIsImportOpen(false)}
          onImported={async () => {
            await mutate();
            setSuccessMessage("Base produits importée et actualisée.");
          }}
        />
      ) : null}
      {isImportHistoryOpen ? (
        <ImportHistoryDialog
          open={isImportHistoryOpen}
          onOpenChange={setIsImportHistoryOpen}
          onChanged={async () => {
            // An undo from the history also ends the banner of that import.
            await Promise.all([mutate(), mutateLatestImport()]);
          }}
        />
      ) : null}
      {isSupplyTypesOpen ? (
        <SupplyTypeSuppliersDialog open={isSupplyTypesOpen} onOpenChange={setIsSupplyTypesOpen} />
      ) : null}
      {isTemplateImportOpen ? (
        <ProductPriceTemplateImport
          open={isTemplateImportOpen}
          onClose={() => setIsTemplateImportOpen(false)}
          onImported={async () => {
            // The banner says what the import brought, and leads to its articles.
            setSuccessMessage(null);
            await Promise.all([mutate(), mutateLatestImport()]);
          }}
        />
      ) : null}
    </PageLayout>
  );
}
