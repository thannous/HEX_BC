"use client";

import { PackageIcon, PencilIcon, SearchIcon, TagsIcon, TrashIcon, TriangleAlertIcon } from "lucide-react";

import {
  DEFAULT_PRICE_COLUMNS,
  PRICE_COLUMNS_CONFIG,
  type PriceColumnId,
} from "@/components/catalogue/prices-manager/price-columns";
import type { EnrichedPrice } from "@/components/catalogue/prices-manager/types";
import { formatDay, formatTimestampDay } from "@/components/catalogue/prices-manager/utils";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { SortableHeader, type TableSort } from "@/components/data-table/SortableHeader";
import { isDefaultColumns, shownColumns } from "@/components/data-table/table-columns";
import type { TableDensity } from "@/components/data-table/table-density";
import { TableScrollRegion } from "@/components/data-table/TableScrollRegion";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NotFilled } from "@/components/ui/not-filled";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import {
  SUPPLIER_OFFER_VALIDITY_LABELS,
  type SupplierOfferValidityState,
} from "@/lib/catalogue/supplier-offer-validity";
import { formatDecimal, PRECISE_FORMAT } from "@/lib/format/fr";
import { formatCurrency, formatEUR, normalizeEstimateCurrency } from "@/lib/money";
import { cn } from "@/lib/utils";

const DEFAULT_COLUMNS: ReadonlySet<PriceColumnId> = new Set(DEFAULT_PRICE_COLUMNS);

/**
 * Header classes of the default columns: the table keeps a fixed layout so that it fits its region, the narrow
 * columns bounded and the article taking the rest. Measure the list itself: the expanded navigation reduces
 * its width. Under 44rem the supplier is read under the article. A chosen column set still shows every column it
 * holds and the table scrolls sideways.
 */
const SUPPLIER = "hidden @min-[44rem]:table-cell";
/** Without the supplier the article is the first column: it takes the card's inset. */
const ARTICLE_FIRST = "@max-[44rem]:pl-(--register-table-edge)!";
const VALIDITY = "hidden @min-[56rem]:table-cell";
const SUPPLIER_REFERENCE = "hidden @min-[66rem]:table-cell";
const DEFAULT_HEADER_CLASS: Partial<Record<PriceColumnId, string>> = {
  supplier: cn("w-40 @min-[80rem]:w-48", SUPPLIER),
  article: cn("w-auto", ARTICLE_FIRST),
  supplierReference: cn("w-36", SUPPLIER_REFERENCE),
  price: "w-44 text-right",
  // The figures before them end on the right: these two start a step further.
  validity: cn("w-52 pl-4!", VALIDITY),
  state: "w-32 pl-4!",
};
const DEFAULT_CELL_CLASS: Partial<Record<PriceColumnId, string>> = {
  supplier: SUPPLIER,
  article: cn(ARTICLE_FIRST, "@max-[44rem]:py-1!"),
  supplierReference: SUPPLIER_REFERENCE,
  validity: cn("pl-4!", VALIDITY),
  state: "pl-4!",
};

const STATE_VARIANT: Record<SupplierOfferValidityState, NonNullable<BadgeProps["variant"]>> = {
  current: "success",
  watch: "warning",
  expired: "danger",
  upcoming: "info",
};

/** Quantity per purchase unit (2.9), French decimals without trailing zeros. */
function formatQuantity(value: number) {
  return PRECISE_FORMAT.format(value);
}

function formatPrice(item: EnrichedPrice) {
  const zeroPriceLabel = supplierOfferZeroPriceLabel(item.zero_price_kind);
  if (zeroPriceLabel) return zeroPriceLabel;
  const currency = normalizeEstimateCurrency(item.currency);
  if (currency) return formatCurrency(item.unit_price_cents, currency);
  if (item.currency?.trim()) return `${formatDecimal(item.unit_price_cents / 100, 2)} ${item.currency.trim()}`;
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
  /** « Ajouter un tarif », offered by the empty list. */
  onCreate?: () => void;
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
    // Comfortable rows hold two lines; the register's own cells hold one.
    return cn(defaultLayout ? DEFAULT_CELL_CLASS[id] : "whitespace-nowrap", !dense && "py-2", !dense && defaultLayout && "whitespace-normal", extra);
  }

  function renderCell(item: EnrichedPrice, id: PriceColumnId) {
    switch (id) {
      case "supplier":
        return (
          <td key={id} className={cellClass(id)}>
            <span className={cn("font-medium text-foreground", dense ? "block truncate" : "break-words")} title={item._supplierName}>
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
                {reference ? <span className="max-w-[55%] shrink-0 truncate typo-data" title={reference}>{reference}</span> : null}
                <span className="truncate font-semibold text-foreground">{item._productName}</span>
              </div>
            ) : (
              <>
                {reference ? <div className="break-all typo-data">{reference}</div> : null}
                <div className={cn("break-words font-semibold leading-snug text-foreground", !defaultLayout && "min-w-56")}>
                  {item._productName}
                </div>
              </>
            )}
            {defaultLayout ? (
              <div className="truncate text-xs text-muted-foreground @min-[44rem]:hidden">{item._supplierName}</div>
            ) : null}
          </td>
        );
      }
      case "supplierReference": {
        const reference = item._supplierReference ?? (item.supplier_sku?.trim() || null);
        return (
          <td key={id} className={cellClass(id)}>
            {reference ? (
              <span className={cn("typo-data", dense ? "block truncate" : "break-all")} title={reference}>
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
          <td key={id} data-figure className={cellClass(id)}>
            <div
              className="whitespace-nowrap font-semibold text-foreground"
              title={dense ? [minimum, conversion].filter(Boolean).join(" · ") || undefined : undefined}
            >
              {formatPrice(item)} / {unitOf(item)}
            </div>
            {!dense && minimum ? <div className="font-sans text-xs text-muted-foreground">{minimum}</div> : null}
            {!dense && conversion ? <div className="font-sans text-xs text-muted-foreground">{conversion}</div> : null}
            {dense && minimum ? <span className="sr-only">{minimum}</span> : null}
          </td>
        );
      }
      case "validity": {
        const label = validityLabel(item);
        return (
          <td key={id} className={cellClass(id, "typo-data")}>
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
          <td key={id} className={cn(!defaultLayout && "min-w-56", !dense && "py-2 whitespace-normal")}>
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
      <table className={cn("register-table [--register-table-edge:var(--space-6)]", defaultLayout ? "min-w-[36rem] table-fixed" : "table-auto")}
        data-register={dense ? "atelier" : "synthese"} data-density={density}>
        <thead className="sticky top-0 z-10 bg-surface">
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
              action={onCreate ? <Button variant="outline" size="md" onClick={onCreate}>Ajouter un tarif</Button> : undefined}
            />
          ) : totalItems === 0 ? (
            <EmptyTableRow
              colSpan={columnCount}
              variant="compact"
              icon={<SearchIcon />}
              title="Aucun tarif ne correspond aux filtres"
            />
          ) : (
            items.map((item) => (
              <tr key={item.id}>
                {columns.map((column) => renderCell(item, column.id))}
                <td className="text-right">
                  <RowActionsMenu
                    label={`Actions pour le tarif ${item._supplierName} · ${item._productName}`}
                    actions={[
                      { label: "Modifier le tarif", icon: <PencilIcon />, onSelect: () => onEdit(item) },
                      { label: "Voir l’article", icon: <PackageIcon />, href: `/dashboard/products?product_id=${encodeURIComponent(item.product_id)}` },
                      { label: "Supprimer le tarif", icon: <TrashIcon />, destructive: true, onSelect: () => onDelete(item) },
                    ]}
                  />
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </TableScrollRegion>
  );
}
