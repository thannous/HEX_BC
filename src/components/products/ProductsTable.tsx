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
import { ProductPriceCell } from "@/components/products/ProductPriceCell";
import { ProductsSortableHeader, type ProductsTableSort } from "@/components/products/ProductsSortableHeader";
import type { ProductsTableDensity } from "@/components/products/products-table-density";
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
const RIGHT_ALIGNED = new Set<ProductColumnId>(["price", "supplierPrices", "suppliers"]);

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

function characteristicsMain(product: ProductView) {
  return [product.material, product.grade].filter(Boolean).join(" ") || "Non renseigné";
}

function characteristicsDetails(product: ProductView) {
  return (
    [product._supplyTypeName, product.product_type, product.dimensions, product.standard].filter(Boolean).join(" · ") ||
    "Sans caractéristique"
  );
}

function characteristicsTitle(product: ProductView) {
  return `${characteristicsMain(product)} · ${characteristicsDetails(product)}`;
}

/**
 * The « État du prix » of an article: its reference price, retained or missing (0 €, never validated), the same
 * rule as the price cell and the « Sans prix de référence » filter. Supplier tariffs are on the tarifs page.
 */
function hasReferencePrice(product: ProductView) {
  return product.unit_price_cents !== 0 || Boolean(product.reference_price_validation_id);
}

function priceStateLabel(product: ProductView) {
  return hasReferencePrice(product) ? "Prix retenu" : "Sans prix";
}

function priceStateVariant(product: ProductView): NonNullable<BadgeProps["variant"]> {
  return hasReferencePrice(product) ? "success" : "neutral";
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
  /** Compact: one line per article; comfortable (default): the stacked cells. */
  density?: ProductsTableDensity;
  /** The list's sort; with `onSort`, the headers of the columns that have a sort key sort the list. */
  sort?: ProductsTableSort;
  onSort?: (key: string) => void;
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
  density = "comfortable",
  sort,
  onSort,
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
  const defaultLayout = isDefaultProductColumns(visibleColumns);
  // The row height, whatever the columns: compact rows hold every cell on one line.
  const dense = density === "compact";
  const columns = PRODUCT_COLUMNS.filter((column) => column.fixed || visibleColumns.has(column.id));
  const COLUMN_COUNT = columns.length + 1 + (selectable ? 1 : 0);
  const allSelected = products.length > 0 && products.every((product) => selection.has(product.id));
  return (
    <div className="relative overflow-x-auto" role="region" aria-label="Produits" tabIndex={0}>
      <table
        className={cn("data-table product-catalogue-table", defaultLayout ? "table-fixed md:table-auto" : "table-auto")}
        data-density={density}
      >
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
            {columns.map((column) => {
              const className = defaultLayout
                ? COMPACT_HEADER_CLASS[column.id]
                : cn("whitespace-nowrap", RIGHT_ALIGNED.has(column.id) && "text-right");
              return column.sortKey ? (
                <ProductsSortableHeader
                  key={column.id}
                  className={className}
                  sortKey={column.sortKey}
                  label={column.label}
                  sort={sort}
                  onSort={onSort}
                />
              ) : (
                <th key={column.id} className={className} scope="col">
                  {column.label}
                </th>
              );
            })}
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
              const isUpdating = updatingStatusId === product.id;
              const isDraft = product.catalogue_status === "draft";
              const marks = (
                <>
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
                </>
              );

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
                          <td key={column.id} className={defaultLayout ? "hidden lg:table-cell" : "whitespace-nowrap"}>
                            <span
                              className={cn(
                                "font-mono text-xs text-foreground-secondary",
                                dense ? "whitespace-nowrap" : defaultLayout && "break-all",
                              )}
                            >
                              {product.reference || "Sans référence"}
                            </span>
                          </td>
                        );
                      case "designation":
                        return (
                          <td key={column.id}>
                            {dense ? (
                              <div className="flex min-w-0 max-w-[60ch] items-center gap-2">
                                <span className="truncate text-sm font-semibold text-foreground" title={product.designation}>
                                  {product.designation}
                                </span>
                                {defaultLayout ? (
                                  <span className="shrink-0 font-mono text-micro text-muted-foreground lg:hidden">
                                    {product.reference || "Sans référence"}
                                  </span>
                                ) : null}
                                {marks}
                              </div>
                            ) : (
                              <>
                                <div className={cn("break-words text-sm font-semibold leading-snug text-foreground", !defaultLayout && "min-w-56")}>
                                  {product.designation}
                                </div>
                                {defaultLayout ? (
                                  <div className="mt-1 break-all font-mono text-micro text-muted-foreground lg:hidden">
                                    {product.reference || "Sans référence"}
                                  </div>
                                ) : null}
                                {isDraft || !product.is_active ? <div className="mt-1 flex flex-wrap gap-1">{marks}</div> : null}
                              </>
                            )}
                          </td>
                        );
                      case "characteristics":
                        return (
                          <td key={column.id} className={defaultLayout ? "hidden min-[700px]:table-cell" : undefined}>
                            {dense ? (
                              <div className="max-w-[48ch] truncate" title={characteristicsTitle(product)}>
                                <span className="font-medium text-foreground">{characteristicsMain(product)}</span>
                                <span className="ml-2 text-xs text-muted-foreground">{characteristicsDetails(product)}</span>
                              </div>
                            ) : (
                              <>
                                <div className={cn("font-medium text-foreground", !defaultLayout && "min-w-48")}>
                                  {characteristicsMain(product)}
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">{characteristicsDetails(product)}</div>
                              </>
                            )}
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
                      case "price":
                        return (
                          <td key={column.id} className="text-right">
                            <ProductPriceCell
                              product={product}
                              density={density}
                              onReviewPrice={onReviewPrice}
                              sourceClassName={defaultLayout ? undefined : "min-w-44"}
                            />
                          </td>
                        );
                      case "supplierPrices": {
                        const bestDay = formatParisDay(product._bestSupplierPriceUpdatedAt);
                        const bestSource = [product._bestSupplierName || "Fournisseur non renseigné", bestDay].filter(Boolean).join(" · ");
                        return (
                          <td key={column.id} className="whitespace-nowrap text-right">
                            {product._bestSupplierPriceCents !== null && dense ? (
                              // One line: the best tariff and how many there are; who and when in its title.
                              <div className="flex items-baseline justify-end gap-2" title={bestSource}>
                                <span className="font-mono text-sm font-semibold text-foreground">
                                  {formatEUR(product._bestSupplierPriceCents)}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                  {supplierPriceCountLabel(product._supplierPriceCount)}
                                </span>
                              </div>
                            ) : product._bestSupplierPriceCents !== null ? (
                              <>
                                <div className="font-mono text-sm font-semibold text-foreground">
                                  {formatEUR(product._bestSupplierPriceCents)}
                                </div>
                                <div className="mt-1 text-xs text-muted-foreground">{bestSource}</div>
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
                              variant={priceStateVariant(product)}
                              className={cn(
                                "h-auto max-w-full rounded-control py-1 text-micro leading-tight sm:rounded-full sm:whitespace-nowrap sm:text-xs",
                                dense ? "whitespace-nowrap py-0.5" : "whitespace-normal",
                              )}
                            >
                              {priceStateLabel(product)}
                            </Badge>
                          </td>
                        );
                      case "suppliers": {
                        // The suppliers the article is linked to, defined on the tarifs page, which the count opens.
                        const count = product._supplierCount ?? 0;
                        return (
                          <td key={column.id} className="whitespace-nowrap text-right font-mono tabular-nums">
                            {count > 0 ? (
                              <Link
                                className="text-primary underline-offset-4 hover:underline"
                                href={`/dashboard/prices?product_id=${encodeURIComponent(product.id)}`}
                                aria-label={`${count.toLocaleString("fr-FR")} ${count === 1 ? "fournisseur" : "fournisseurs"} pour ${product.designation}`}
                              >
                                {count.toLocaleString("fr-FR")}
                              </Link>
                            ) : (
                              <>
                                <span aria-hidden="true" className="text-muted-foreground">—</span>
                                <span className="sr-only">Aucun fournisseur</span>
                              </>
                            )}
                          </td>
                        );
                      }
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
                        className={buttonVariants({ variant: "ghost", size: "icon", className: dense ? "size-8" : "size-11" })}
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
