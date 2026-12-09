"use client";

import Link from "next/link";
import {
  ArchiveIcon,
  CircleCheckIcon,
  DownloadIcon,
  EllipsisIcon,
  FileSpreadsheetIcon,
  PackageIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  TagsIcon,
} from "lucide-react";

import type { ProductRecord } from "@/components/products/ProductFormModal";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import {
  PRODUCT_COLUMNS,
  defaultProductColumns,
  isDefaultProductColumns,
  type ProductColumnId,
} from "@/components/products/product-columns";
import type { ProductView } from "@/components/products/product-view";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TEMPLATE_FILE_URL } from "@/lib/catalogue/product-price-template-client";
import { PARIS_DAY_FORMAT } from "@/lib/format/fr";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

const DEFAULT_COLUMNS: ReadonlySet<ProductColumnId> = defaultProductColumns();

/**
 * Header classes of the default columns, as the table was before the chooser: on a narrow screen the reference
 * moves under the designation and the characteristics are left out.
 */
const COMPACT_HEADER_CLASS: Partial<Record<ProductColumnId, string>> = {
  reference: "hidden w-36 lg:table-cell",
  designation: "w-[38%] sm:w-auto",
  characteristics: "hidden min-[700px]:table-cell",
  price: "w-[26%] text-right sm:w-auto",
  freshness: "w-[20%] sm:w-auto",
};

/** Columns read as amounts, aligned on the right. */
const RIGHT_ALIGNED = new Set<ProductColumnId>(["referencePrice", "price", "supplierPrices"]);

/** A day in Paris from a timestamp; null when there is none or it cannot be read. */
function formatParisDay(value: string | null | undefined) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : PARIS_DAY_FORMAT.format(date);
}

function NotFilled() {
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">—</span>
      <span className="sr-only">Non renseigné</span>
    </>
  );
}

function TextValue({ value }: { value: string | null | undefined }) {
  return value ? <span className="text-foreground">{value}</span> : <NotFilled />;
}

function supplierPriceCountLabel(count: number) {
  return `${count.toLocaleString("fr-FR")} ${count === 1 ? "tarif" : "tarifs"}`;
}

function formatDateOnly(value: string | null) {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value ?? "";
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function referencePriceSourceLabel(product: ProductView) {
  if (product.reference_price_validation_id) {
    return `Référence validée · pour ${product.reference_quantity} ${product.unit || "u"}`;
  }
  if (product.unit_price_cents === 0) return "À définir à partir des offres";
  if (!product._referencePriceSourceOrderId) return "Saisie interne";

  const source = [
    product._referencePriceSourceSupplierName,
    product._referencePriceSourceOrderReference,
    formatDateOnly(product._referencePriceSourceDate),
  ].filter(Boolean);

  return `Dernier achat confirmé${source.length > 0 ? ` · ${source.join(" · ")}` : ""}`;
}

function freshnessLabel(status: ProductView["_priceStatus"]) {
  switch (status) {
    case "fresh":
      return "À jour";
    case "aging":
      return "À surveiller";
    case "stale":
      return "À revalider";
    default:
      return "Sans prix";
  }
}

function freshnessVariant(status: ProductView["_priceStatus"]): NonNullable<BadgeProps["variant"]> {
  switch (status) {
    case "fresh":
      return "success";
    case "aging":
      return "warning";
    case "stale":
      return "danger";
    default:
      return "neutral";
  }
}

type ProductsTableProps = {
  products: ProductView[];
  /** First load, nothing to show yet. */
  isInitialLoading: boolean;
  /** No product at all in the base (filters aside). */
  isCatalogueEmpty: boolean;
  /** Products matching the current filters. */
  totalItems: number;
  updatingStatusId: string | null;
  onCreate: () => void;
  onTemplateImport: () => void;
  /** The costing workbook import: offered on an empty base to an office that already keeps one. */
  workbookImportHref?: string;
  onEdit: (product: ProductRecord) => void;
  onReviewPrice: (product: ProductRecord) => void;
  onToggleArchive: (product: ProductRecord) => void;
  /** Draft -> validated; the server refuses a draft that lacks a required field. */
  onValidate: (product: ProductRecord) => void;
  /** Articles of this page chosen for an action on several at once (TI-711); the column shows when given. */
  selectedIds?: ReadonlySet<string>;
  onSelectionChange?: (ids: ReadonlySet<string>) => void;
  /** The optional columns shown (« Colonnes »); today's columns when not given. */
  visibleColumns?: ReadonlySet<ProductColumnId>;
};

export function ProductsTable({
  products,
  isInitialLoading,
  isCatalogueEmpty,
  totalItems,
  updatingStatusId,
  onCreate,
  onTemplateImport,
  workbookImportHref,
  onEdit,
  onReviewPrice,
  onToggleArchive,
  onValidate,
  selectedIds,
  onSelectionChange,
  visibleColumns = DEFAULT_COLUMNS,
}: ProductsTableProps) {
  const selectable = onSelectionChange !== undefined;
  const selection = selectedIds ?? new Set<string>();
  // The default columns keep their narrow-screen layout; a chosen set shows every column it holds and the table
  // scrolls sideways inside its region.
  const compact = isDefaultProductColumns(visibleColumns);
  const columns = PRODUCT_COLUMNS.filter((column) => column.fixed || visibleColumns.has(column.id));
  const COLUMN_COUNT = columns.length + 1 + (selectable ? 1 : 0);
  const allSelected = products.length > 0 && products.every((product) => selection.has(product.id));
  return (
    <div className="relative overflow-x-auto" role="region" aria-label="Produits" tabIndex={0}>
      <table className={cn("data-table product-catalogue-table", compact ? "table-fixed md:table-auto" : "table-auto")}>
        <thead>
          <tr>
            {selectable ? (
              <th className="w-10" scope="col">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  aria-label="Sélectionner les articles de cette page"
                  checked={allSelected}
                  disabled={products.length === 0}
                  onChange={(event) => onSelectionChange(event.currentTarget.checked ? new Set(products.map((product) => product.id)) : new Set())}
                />
              </th>
            ) : null}
            {columns.map((column) => (
              <th
                key={column.id}
                className={compact
                  ? COMPACT_HEADER_CLASS[column.id]
                  : cn("whitespace-nowrap", RIGHT_ALIGNED.has(column.id) && "text-right")}
                scope="col"
              >
                {column.label}
              </th>
            ))}
            <th className="w-12 text-right" scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {isInitialLoading ? (
            <tr>
              <td colSpan={COLUMN_COUNT} className="p-0">
                <LoadingState label="Chargement de la base produits…" />
              </td>
            </tr>
          ) : isCatalogueEmpty ? (
            <EmptyTableRow
              colSpan={COLUMN_COUNT}
              icon={<PackageIcon />}
              title="Construisez votre première base articles"
              description="Ajoutez un produit manuellement, partez du modèle officiel pour importer produits et tarifs, ou reprenez votre classeur de chiffrage."
              action={
                <>
                  <Button leftIcon={<PlusIcon aria-hidden="true" />} onClick={onCreate}>
                    Ajouter un produit
                  </Button>
                  <a
                    className={buttonVariants({ variant: "outline", size: "md" })}
                    href={TEMPLATE_FILE_URL}
                    download
                  >
                    <DownloadIcon aria-hidden="true" />
                    Télécharger le modèle
                  </a>
                  <Button
                    variant="outline"
                    leftIcon={<FileSpreadsheetIcon aria-hidden="true" />}
                    onClick={onTemplateImport}
                  >
                    Importer le modèle
                  </Button>
                  {workbookImportHref ? (
                    // Its own line under the actions that start from nothing: they stay first.
                    <p className="basis-full text-sm text-muted-foreground">
                      Vos articles sont déjà dans un classeur Excel ?{" "}
                      <Link className={buttonVariants({ variant: "link", size: "md" })} href={workbookImportHref}>
                        J’ai déjà un classeur de chiffrage
                      </Link>
                    </p>
                  ) : null}
                </>
              }
            />
          ) : totalItems === 0 ? (
            <EmptyTableRow
              colSpan={COLUMN_COUNT}
              variant="compact"
              icon={<SearchIcon />}
              title="Aucun produit ne correspond aux filtres"
              description="Modifiez la recherche ou les filtres pour voir plus de résultats."
            />
          ) : (
            products.map((product) => {
              const hasReferencePrice =
                product.unit_price_cents !== 0 || Boolean(product.reference_price_validation_id);
              const isUpdating = updatingStatusId === product.id;
              const isDraft = product.catalogue_status === "draft";

              return (
                <tr key={product.id}>
                  {selectable ? (
                    <td>
                      <input
                        type="checkbox"
                        className="size-4 accent-primary"
                        aria-label={`Sélectionner ${product.designation}`}
                        checked={selection.has(product.id)}
                        onChange={(event) => {
                          const next = new Set(selection);
                          if (event.currentTarget.checked) next.add(product.id);
                          else next.delete(product.id);
                          onSelectionChange(next);
                        }}
                      />
                    </td>
                  ) : null}
                  {columns.map((column) => {
                    switch (column.id) {
                      case "reference":
                        return (
                          <td key={column.id} className={compact ? "hidden lg:table-cell" : "whitespace-nowrap"}>
                            <span className={cn("font-mono text-xs text-foreground-secondary", compact && "break-all")}>
                              {product.reference || "Sans référence"}
                            </span>
                          </td>
                        );
                      case "designation":
                        return (
                          <td key={column.id}>
                            <div className={cn("break-words text-sm font-semibold leading-snug text-foreground", !compact && "min-w-56")}>
                              {product.designation}
                            </div>
                            {compact ? (
                              <div className="mt-1 break-all font-mono text-micro text-muted-foreground lg:hidden">
                                {product.reference || "Sans référence"}
                              </div>
                            ) : null}
                            {isDraft || !product.is_active ? (
                              <div className="mt-1 flex flex-wrap gap-1">
                                {isDraft ? (
                                  <Badge variant="warning" size="sm">
                                    Brouillon
                                  </Badge>
                                ) : null}
                                {isDraft && product.created_from_material_request ? (
                                  <Badge variant="info" size="sm" title="Créé depuis une demande de matériel">
                                    Nouveau
                                  </Badge>
                                ) : null}
                                {!product.is_active ? <Badge size="sm">Archivé</Badge> : null}
                              </div>
                            ) : null}
                          </td>
                        );
                      case "characteristics":
                        return (
                          <td key={column.id} className={compact ? "hidden min-[700px]:table-cell" : undefined}>
                            <div className={cn("font-medium text-foreground", !compact && "min-w-48")}>
                              {[product.material, product.grade].filter(Boolean).join(" ") || "Non renseigné"}
                            </div>
                            <div className="mt-1 text-xs text-muted-foreground">
                              {[product._supplyTypeName, product.product_type, product.dimensions, product.standard]
                                .filter(Boolean)
                                .join(" · ") || "Sans caractéristique"}
                            </div>
                          </td>
                        );
                      case "family":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product._supplyTypeName} /></td>;
                      case "type":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product.product_type} /></td>;
                      case "material":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product.material} /></td>;
                      case "grade":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product.grade} /></td>;
                      case "dimensions":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product.dimensions} /></td>;
                      case "standard":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product.standard} /></td>;
                      case "unit":
                        return <td key={column.id} className="whitespace-nowrap"><TextValue value={product.unit} /></td>;
                      case "referencePrice":
                        return (
                          <td key={column.id} className="whitespace-nowrap text-right">
                            {hasReferencePrice ? (
                              <span className="font-mono text-sm font-semibold text-foreground">
                                {formatEUR(product.unit_price_cents)}
                              </span>
                            ) : (
                              <span className="text-xs text-muted-foreground">Prix manquant</span>
                            )}
                          </td>
                        );
                      case "price":
                        return (
                          <td key={column.id} className="text-right">
                            <div className="whitespace-nowrap font-mono text-xs font-semibold text-foreground sm:text-sm">
                              {hasReferencePrice ? formatEUR(product.unit_price_cents) : "Prix manquant"}
                              {hasReferencePrice ? (
                                <span className="ml-1 text-micro font-normal text-muted-foreground sm:text-xs">
                                  /{product.unit || "u"}
                                </span>
                              ) : null}
                            </div>
                            <div className={cn("mt-1 hidden text-xs text-muted-foreground md:block", !compact && "min-w-44")}>
                              {referencePriceSourceLabel(product)}
                            </div>
                            <Button
                              variant="link"
                              size="xs"
                              className="mt-1 h-auto text-xs underline"
                              aria-label={`Examiner le prix de ${product.designation}`}
                              onClick={() => onReviewPrice(product)}
                            >
                              Examiner le prix
                            </Button>
                            {product._bestSupplierPriceCents !== null ? (
                              <div className="mt-1 text-micro text-success sm:text-xs">
                                Fournisseur {formatEUR(product._bestSupplierPriceCents)}
                                <span className="hidden lg:inline">
                                  {` · ${product._bestSupplierName || "Non renseigné"}`}
                                </span>
                              </div>
                            ) : (
                              <div className="mt-1 text-micro text-muted-foreground sm:text-xs">Aucun tarif</div>
                            )}
                          </td>
                        );
                      case "supplierPrices": {
                        const bestDay = formatParisDay(product._bestSupplierPriceUpdatedAt);
                        return (
                          <td key={column.id} className="whitespace-nowrap text-right">
                            {product._bestSupplierPriceCents !== null ? (
                              <>
                                <div className="font-mono text-sm font-semibold text-foreground">
                                  {formatEUR(product._bestSupplierPriceCents)}
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {[product._bestSupplierName || "Fournisseur non renseigné", bestDay].filter(Boolean).join(" · ")}
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">
                                  {supplierPriceCountLabel(product._supplierPriceCount)}
                                </div>
                              </>
                            ) : (
                              <div className="text-xs text-muted-foreground">
                                {product._supplierPriceCount > 0
                                  ? `${supplierPriceCountLabel(product._supplierPriceCount)}, aucun retenu`
                                  : "Aucun tarif"}
                              </div>
                            )}
                          </td>
                        );
                      }
                      case "freshness":
                        return (
                          <td key={column.id}>
                            <Badge
                              variant={freshnessVariant(product._priceStatus)}
                              className="h-auto max-w-full whitespace-normal rounded-control py-1 text-micro leading-tight sm:rounded-full sm:whitespace-nowrap sm:text-xs"
                            >
                              {freshnessLabel(product._priceStatus)}
                            </Badge>
                          </td>
                        );
                      case "validation":
                        return (
                          <td key={column.id} className="whitespace-nowrap">
                            <Badge variant={isDraft ? "warning" : "success"} size="sm">
                              {isDraft ? "Brouillon" : "Validé"}
                            </Badge>
                          </td>
                        );
                      case "status":
                        return (
                          <td key={column.id} className="whitespace-nowrap">
                            <Badge variant={product.is_active ? "neutral" : "outline"} size="sm">
                              {product.is_active ? "Actif" : "Archivé"}
                            </Badge>
                          </td>
                        );
                      case "updatedAt":
                        return (
                          <td key={column.id} className="whitespace-nowrap">
                            <TextValue value={formatParisDay(product.updated_at ?? product.created_at)} />
                          </td>
                        );
                    }
                  })}
                  <td className="text-right">
                    <DropdownMenu>
                      <DropdownMenuTrigger
                        aria-label={`Actions pour ${product.designation}`}
                        className={buttonVariants({ variant: "ghost", size: "icon", className: "size-11" })}
                      >
                        <EllipsisIcon aria-hidden="true" className="size-4" />
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-48! p-2" sideOffset={4}>
                        <DropdownMenuItem className="min-h-10 px-2" onSelect={() => onEdit(product)}>
                          <PencilIcon aria-hidden="true" />
                          Modifier
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          className="min-h-10 px-2"
                          render={
                            <Link
                              href={`/dashboard/prices?product_id=${encodeURIComponent(product.id)}`}
                            />
                          }
                        >
                          <TagsIcon aria-hidden="true" />
                          Voir les tarifs
                        </DropdownMenuItem>
                        {isDraft ? (
                          <DropdownMenuItem
                            className="min-h-10 px-2"
                            disabled={isUpdating}
                            onSelect={() => onValidate(product)}
                          >
                            <CircleCheckIcon aria-hidden="true" />
                            Valider
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          className="min-h-10 px-2"
                          disabled={isUpdating}
                          onSelect={() => onToggleArchive(product)}
                        >
                          {product.is_active ? (
                            <ArchiveIcon aria-hidden="true" />
                          ) : (
                            <RotateCcwIcon aria-hidden="true" />
                          )}
                          {isUpdating ? "Mise à jour…" : product.is_active ? "Archiver" : "Restaurer"}
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
