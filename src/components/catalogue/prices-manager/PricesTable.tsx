"use client";

import Link from "next/link";
import { EllipsisIcon, PackageIcon, PencilIcon, PlusIcon, SearchIcon, TagsIcon, TrashIcon, TriangleAlertIcon } from "lucide-react";

import {
  DEFAULT_PRICE_COLUMNS,
  PRICE_COLUMNS_CONFIG,
  type PriceColumnId,
} from "@/components/catalogue/prices-manager/price-columns";
import type { EnrichedPrice } from "@/components/catalogue/prices-manager/types";
import { formatDay, formatTimestampDay } from "@/components/catalogue/prices-manager/utils";
import { SortableHeader, type TableSort } from "@/components/data-table/SortableHeader";
import { isDefaultColumns, shownColumns } from "@/components/data-table/table-columns";
import type { TableDensity } from "@/components/data-table/table-density";
import { TableScrollRegion } from "@/components/data-table/TableScrollRegion";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import {
  SUPPLIER_OFFER_VALIDITY_LABELS,
  type SupplierOfferValidityState,
} from "@/lib/catalogue/supplier-offer-validity";
import { formatCurrency, formatEUR, normalizeEstimateCurrency } from "@/lib/money";
import { cn } from "@/lib/utils";

const DEFAULT_COLUMNS: ReadonlySet<PriceColumnId> = new Set(DEFAULT_PRICE_COLUMNS);

/**
 * Header classes of the default columns: the table keeps a fixed layout so that it fits its region, the narrow
 * columns bounded and the article taking the rest; on a narrow screen the supplier reference and the validity are
 * left out (the state stays). A chosen set shows every column it holds and the table scrolls sideways.
 */
const DEFAULT_HEADER_CLASS: Partial<Record<PriceColumnId, string>> = {
  supplier: "w-[30%] sm:w-40 lg:w-48",
  article: "w-auto",
  supplierReference: "hidden w-36 lg:table-cell",
  price: "w-[28%] text-right sm:w-36",
  validity: "hidden w-48 md:table-cell",
  state: "w-[22%] sm:w-32",
};
const DEFAULT_CELL_CLASS: Partial<Record<PriceColumnId, string>> = {
  supplierReference: "hidden lg:table-cell",
  validity: "hidden md:table-cell",
};

const STATE_VARIANT: Record<SupplierOfferValidityState, NonNullable<BadgeProps["variant"]>> = {
  current: "success",
  watch: "warning",
  expired: "danger",
  upcoming: "info",
};

/** Quantity per purchase unit (2.9), French decimals without trailing zeros. */
function formatQuantity(value: number) {
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 }).format(value);
}

function formatPrice(item: EnrichedPrice) {
  const zeroPriceLabel = supplierOfferZeroPriceLabel(item.zero_price_kind);
  if (zeroPriceLabel) return zeroPriceLabel;
  const currency = normalizeEstimateCurrency(item.currency);
  if (currency) return formatCurrency(item.unit_price_cents, currency);
  if (item.currency?.trim()) return `${(item.unit_price_cents / 100).toFixed(2)} ${item.currency.trim()}`;
  return formatEUR(item.unit_price_cents);
}

function unitOf(item: EnrichedPrice) {
  return item.unit || "u";
}

/** « dès 10 ml » under the price: the tariff applies from this quantity (1, the usual minimum, is not said). */
function minimumLabel(item: EnrichedPrice) {
  return typeof item.min_quantity === "number" && item.min_quantity > 1
    ? `dès ${formatQuantity(item.min_quantity)} ${unitOf(item)}`
    : null;
}

/** « 3 ml par barre · commande en unités entières »: an offer sold in another purchase unit (2.9). */
function conversionLabel(item: EnrichedPrice) {
  if (!item.estimate_unit_code || !item.estimate_units_per_purchase_unit) return null;
  return `${formatQuantity(item.estimate_units_per_purchase_unit)} ${item.estimate_unit_code} par ${unitOf(item)}`
    + (item.purchase_rounding === "ceil" ? " · commande en unités entières" : "");
}

function transportLabel(item: EnrichedPrice) {
  if (item.transport_mode === "included") return "Inclus";
  if (item.transport_mode === "excluded") return "Non inclus";
  return "À préciser";
}

function validityLabel(item: EnrichedPrice) {
  const from = formatDay(item.valid_from);
  const to = formatDay(item.valid_to);
  if (!from && !to) return null;
  return `${from ?? "—"} → ${to ?? "—"}`;
}

function NotFilled({ label = "Non renseigné" }: { label?: string }) {
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">—</span>
      <span className="sr-only">{label}</span>
    </>
  );
}

function stateTitle(item: EnrichedPrice, state: SupplierOfferValidityState) {
  const start = formatDay(item.valid_from);
  const end = formatDay(item._validityEnd ?? item.valid_to);
  if (state === "upcoming") return start ? `Applicable à partir du ${start}` : undefined;
  if (state === "expired") return end ? `Expiré depuis le ${end} : hors du prix de référence` : undefined;
  return end ? `Valable jusqu’au ${end}` : undefined;
}

type PricesTableProps = {
  items: EnrichedPrice[];
  /** First load, nothing to show yet. */
  isInitialLoading: boolean;
  /** No tariff at all in the company (or for the article of the view), filters aside. */
  isEmpty: boolean;
  /** Tariffs matching the current filters. */
  totalItems: number;
  density: TableDensity;
  sort: TableSort;
  onSort: (key: string) => void;
  /** The optional columns shown (« Colonnes »). */
  visibleColumns?: ReadonlySet<PriceColumnId>;
  onCreate: () => void;
  onEdit: (item: EnrichedPrice) => void;
  onDelete: (item: EnrichedPrice) => void;
};

/** The supplier tariffs, one per row, in the same table as Produits (density, columns, sortable headers, « … »). */
export function PricesTable({
  items,
  isInitialLoading,
  isEmpty,
  totalItems,
  density,
  sort,
  onSort,
  visibleColumns = DEFAULT_COLUMNS,
  onCreate,
  onEdit,
  onDelete,
}: Readonly<PricesTableProps>) {
  const defaultLayout = isDefaultColumns(PRICE_COLUMNS_CONFIG, visibleColumns);
  const dense = density === "compact";
  const columns = shownColumns(PRICE_COLUMNS_CONFIG, visibleColumns);
  const columnCount = columns.length + 1;

  function cellClass(id: PriceColumnId, extra?: string) {
    return cn(defaultLayout ? DEFAULT_CELL_CLASS[id] : "whitespace-nowrap", extra);
  }

  function renderCell(item: EnrichedPrice, id: PriceColumnId) {
    switch (id) {
      case "supplier":
        return (
          <td key={id} className={cellClass(id)}>
            <span className={cn("text-sm font-medium text-foreground", dense ? "block truncate" : "break-words")} title={item._supplierName}>
              {item._supplierName}
            </span>
          </td>
        );
      case "article": {
        const reference = item._productReference || null;
        return (
          <td key={id} className={cellClass(id)}>
            {dense ? (
              <div className="flex min-w-0 max-w-[60ch] items-center gap-2" title={item._productName}>
                {reference ? <span className="shrink-0 font-mono text-xs text-foreground-secondary">{reference}</span> : null}
                <span className="truncate text-sm font-semibold text-foreground">{item._productName}</span>
              </div>
            ) : (
              <>
                {reference ? <div className="break-all font-mono text-xs text-foreground-secondary">{reference}</div> : null}
                <div className={cn("break-words text-sm font-semibold leading-snug text-foreground", !defaultLayout && "min-w-56")}>
                  {item._productName}
                </div>
              </>
            )}
          </td>
        );
      }
      case "supplierReference": {
        const reference = item._supplierReference ?? (item.supplier_sku?.trim() || null);
        return (
          <td key={id} className={cellClass(id)}>
            {reference ? (
              <span className={cn("font-mono text-xs text-foreground-secondary", dense ? "block truncate" : "break-all")} title={reference}>
                {reference}
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1 text-xs text-warning"
                title="Sans référence fournisseur, ce tarif n’est pas retenu dans le prix de référence."
              >
                <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0" />
                non renseignée
              </span>
            )}
          </td>
        );
      }
      case "price": {
        const minimum = minimumLabel(item);
        const conversion = conversionLabel(item);
        return (
          <td key={id} className={cellClass(id, "text-right")}>
            <div
              className="whitespace-nowrap font-mono text-sm font-semibold tabular-nums text-foreground"
              title={dense ? [minimum, conversion].filter(Boolean).join(" · ") || undefined : undefined}
            >
              {formatPrice(item)} / {unitOf(item)}
            </div>
            {!dense && minimum ? <div className="text-xs text-muted-foreground">{minimum}</div> : null}
            {!dense && conversion ? <div className="text-xs text-muted-foreground">{conversion}</div> : null}
            {dense && minimum ? <span className="sr-only">{minimum}</span> : null}
          </td>
        );
      }
      case "validity": {
        const label = validityLabel(item);
        return (
          <td key={id} className={cellClass(id, "whitespace-nowrap font-mono text-xs tabular-nums text-foreground-secondary")}>
            {label ?? <NotFilled label="Validité non définie" />}
          </td>
        );
      }
      case "state": {
        const state = item._validityState ?? "current";
        return (
          <td key={id} className={cellClass(id)}>
            <span className={cn("flex gap-1", dense ? "items-center whitespace-nowrap" : "flex-wrap")}>
              <Badge
                variant={STATE_VARIANT[state]}
                title={stateTitle(item, state)}
                className="h-auto rounded-full py-0.5 text-xs leading-tight whitespace-nowrap"
              >
                {SUPPLIER_OFFER_VALIDITY_LABELS[state]}
              </Badge>
              {item.is_active === false ? <Badge variant="outline" size="sm">Inactif</Badge> : null}
            </span>
          </td>
        );
      }
      case "transport":
        return <td key={id} className={cellClass(id)}>{transportLabel(item)}</td>;
      case "source":
        return (
          <td key={id} className={cellClass(id)}>
            <span className="text-foreground">{item.source_import_id ? "Import" : "Saisie"}</span>
            {item.product_url ? (
              <a
                href={item.product_url}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-2 text-primary underline-offset-4 hover:underline"
              >
                Fiche article du fournisseur
                <span className="sr-only"> (nouvel onglet)</span>
              </a>
            ) : null}
          </td>
        );
      case "notes":
        return (
          <td key={id} className={cn(defaultLayout ? undefined : "min-w-56")}>
            {item.notes ? (
              <span className={cn("text-xs text-foreground-secondary", dense ? "block max-w-[40ch] truncate" : "whitespace-pre-wrap")} title={item.notes}>
                {item.notes}
              </span>
            ) : (
              <NotFilled />
            )}
          </td>
        );
      case "updatedAt":
        return (
          <td key={id} className={cellClass(id)}>
            {formatTimestampDay(item.updated_at ?? item.created_at) ?? <NotFilled />}
          </td>
        );
    }
  }

  return (
    <TableScrollRegion label="Prix fournisseurs">
      <table className={cn("data-table", defaultLayout ? "table-fixed" : "table-auto")} data-density={density}>
        <thead className="sticky top-0 z-10">
          <tr>
            {columns.map((column) => {
              const className = defaultLayout
                ? DEFAULT_HEADER_CLASS[column.id]
                : cn("whitespace-nowrap", column.id === "price" && "text-right");
              return column.sortKey ? (
                <SortableHeader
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
            <th className={cn("text-right", defaultLayout ? "w-16 sm:w-20" : "w-12")} scope="col">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {isInitialLoading ? (
            <tr>
              <td colSpan={columnCount} className="p-0">
                <LoadingState label="Chargement des prix fournisseurs…" />
              </td>
            </tr>
          ) : isEmpty ? (
            <EmptyTableRow
              colSpan={columnCount}
              icon={<TagsIcon />}
              title="Aucun prix fournisseur"
              description="Ajoutez un tarif, ou importez vos prix depuis le menu « … » (modèle produits + tarifs ou fichier CSV)."
              action={
                <Button leftIcon={<PlusIcon aria-hidden="true" />} onClick={onCreate}>
                  Ajouter un tarif
                </Button>
              }
            />
          ) : totalItems === 0 ? (
            <EmptyTableRow
              colSpan={columnCount}
              variant="compact"
              icon={<SearchIcon />}
              title="Aucun tarif ne correspond aux filtres"
              description="Modifiez la recherche ou les filtres pour voir plus de résultats."
            />
          ) : (
            items.map((item) => (
              <tr key={item.id}>
                {columns.map((column) => renderCell(item, column.id))}
                <td className="text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      aria-label={`Actions pour le tarif ${item._supplierName} · ${item._productName}`}
                      className={buttonVariants({ variant: "ghost", size: "icon", className: dense ? "size-8" : "size-11" })}
                    >
                      <EllipsisIcon aria-hidden="true" className="size-4" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52! p-2" sideOffset={4}>
                      <DropdownMenuItem className="min-h-10 px-2" onSelect={() => onEdit(item)}>
                        <PencilIcon aria-hidden="true" />
                        Modifier le tarif
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="min-h-10 px-2"
                        render={<Link href={`/dashboard/products?product_id=${encodeURIComponent(item.product_id)}`} />}
                      >
                        <PackageIcon aria-hidden="true" />
                        Voir l’article
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" className="min-h-10 px-2" onSelect={() => onDelete(item)}>
                        <TrashIcon aria-hidden="true" />
                        Supprimer le tarif
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </TableScrollRegion>
  );
}
