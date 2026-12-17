"use client";

import { useGridView } from "@/components/estimates/context/EstimateGridView";

import { EstimateOrderedCells, useWorkshopColumnsHidden } from "@/components/estimates/context/EstimateColumnOrderContext";

import {
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { EstimateEditorBody } from "@/components/estimates/components/EstimateEditorBody";
import { EstimateColumnsHelpPanel } from "@/components/estimates/components/EstimateColumnsHelpPanel";
import { useEstimateV3Grid } from "@/components/estimates/v3/V3LineCells";
import { ProductionRibbon } from "@/components/dashboard/ProductionRibbon";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { type ColumnKey } from "@/hooks/useColumnVisibility";
import type { EstimateColumnId } from "@/hooks/useEstimateColumnWidths";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type EstimateEditorBodyProps = ComponentProps<typeof EstimateEditorBody>;

// A column under a group header ("Main d'oeuvre") shows a short label; the full name stays for
// assistive technology.
function ColumnHeaderLabel({
  label,
  shortLabel,
  allowWrap = false,
}: Readonly<{ label: string; shortLabel?: string; allowWrap?: boolean }>) {
  return (
    <span
      title={shortLabel ? label : undefined}
      className={`inline-flex items-center text-micro ${
        allowWrap ? "whitespace-normal" : "whitespace-nowrap"
      }`}
    >
      {shortLabel ? (
        <>
          <span aria-hidden="true">{shortLabel}</span>
          <span className="sr-only">{label}</span>
        </>
      ) : label}
    </span>
  );
}

type ColumnResizeHandlers = {
  onColumnResizeStart: (
    columnId: EstimateColumnId,
    event: ReactPointerEvent<HTMLButtonElement>,
  ) => void;
  onColumnResizeKeyDown: (
    columnId: EstimateColumnId,
    event: ReactKeyboardEvent<HTMLButtonElement>,
  ) => void;
  onColumnResizeReset: (columnId: EstimateColumnId) => void;
};

function ColumnResizeHandle({
  columnId,
  label,
  onColumnResizeStart,
  onColumnResizeKeyDown,
  onColumnResizeReset,
}: Readonly<
  {
    columnId: EstimateColumnId;
    label: string;
  } & ColumnResizeHandlers
>) {
  return (
    <button
      type="button"
      className="estimate-column-resize-handle"
      aria-label={`Ajuster la largeur de la colonne ${label}`}
      title="Faire glisser pour ajuster · Double-cliquer pour réinitialiser"
      onPointerDown={(event) => onColumnResizeStart(columnId, event)}
      onKeyDown={(event) => onColumnResizeKeyDown(columnId, event)}
      onDoubleClick={() => onColumnResizeReset(columnId)}
      data-testid={`estimate-column-resize-${columnId}`}
    />
  );
}

// Colonnes de chiffres : leur en-tête s'aligne à droite, au-dessus des nombres.
const NUMERIC_COLUMN_IDS: ReadonlySet<EstimateColumnId> = new Set<EstimateColumnId>([
  "quantity",
  "supply_price",
  "fo_provision",
  "k_fo",
  "labor_hours",
  "labor_hours_workshop",
  "labor_hours_site",
  "h_mo_majoration",
  "k_mo",
  "k_mo_workshop",
  "k_mo_site",
  "ds",
  "marge",
  "marque",
  "unit_price",
  "total_price",
]);

function ResizableColumnHeader({
  columnId,
  label,
  shortLabel,
  allowWrap = false,
  className = "",
  ...handlers
}: Readonly<
  {
    columnId: EstimateColumnId;
    label: string;
    shortLabel?: string;
    allowWrap?: boolean;
    className?: string;
  } & ColumnResizeHandlers
>) {
  return (
    <div
      className={`relative ${className}${NUMERIC_COLUMN_IDS.has(columnId) ? " estimate-head--number" : ""}`}
    >
      <ColumnHeaderLabel label={label} shortLabel={shortLabel} allowWrap={allowWrap} />
      <ColumnResizeHandle columnId={columnId} label={label} {...handlers} />
    </div>
  );
}

type EstimateEditorTableChromeProps = {
  tableCardRef: RefObject<HTMLDivElement | null>;
  headerRight?: ReactNode;
  toolbarNode: ReactNode;
  ribbonHeaderNode?: ReactNode;
  ribbonAlertsNode?: ReactNode;
  /** Contextual notice about the lines, shown between the toolbar and the table. */
  tableNoticeNode?: ReactNode;
  /** Totals of the version, pinned to the bottom of the viewport while the table is on screen. */
  totalsFooterNode?: ReactNode;
  versionSaleSplit: { foTotal: number; moTotal: number };
  mobileListNode?: ReactNode;
  showFullTableOnMobile?: boolean;
  actionError: string | null;
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  isLaborSplitEnabled?: boolean;
  dynamicGridStyle?: CSSProperties;
  onColumnResizeStart: ColumnResizeHandlers["onColumnResizeStart"];
  onColumnResizeKeyDown: ColumnResizeHandlers["onColumnResizeKeyDown"];
  onColumnResizeReset: ColumnResizeHandlers["onColumnResizeReset"];
  superHeaderSpans: {
    foStart: number;
    foSpan: number;
    moStart: number;
    moSpan: number;
    puStart: number;
  };
  visibleColumns: ReadonlySet<ColumnKey>;
  allVisibleSelected: boolean;
  onToggleAllVisibleLines: (checked: boolean) => void;
  visibleLineIdCount: number;
  items: EstimateItem[];
  hasVisibleRowsForRender: boolean;
  isReadOnly: boolean;
  isViewerMode?: boolean;
  onAddRootSection: () => void;
  rootAddSectionLabel: string;
  onResetQualityFilter: () => void;
  sensors: EstimateEditorBodyProps["sensors"];
  onDragEnd: EstimateEditorBodyProps["onDragEnd"];
  isVirtualized: boolean;
  virtualizedSortableIds: EstimateEditorBodyProps["virtualizedSortableIds"];
  virtualTotalSize: EstimateEditorBodyProps["virtualTotalSize"];
  virtualItems: EstimateEditorBodyProps["virtualItems"];
  flattenedRows: EstimateEditorBodyProps["flattenedRows"];
  measureElement: EstimateEditorBodyProps["measureElement"];
  virtualScrollRef: EstimateEditorBodyProps["virtualScrollRef"];
  virtualBodyStyle: EstimateEditorBodyProps["virtualBodyStyle"];
  onBodyMouseDown: EstimateEditorBodyProps["onBodyMouseDown"];
  spreadsheetRowCount: number;
  renderVirtualRow: EstimateEditorBodyProps["renderVirtualRow"];
  renderList: EstimateEditorBodyProps["renderList"];
  grandTotals: {
    foTotal: number;
    moTotal: number;
    htTotal: number;
  };
  currency?: SupportedEstimateCurrency;
};

export function EstimateEditorTableChrome({
  tableCardRef,
  headerRight,
  toolbarNode,
  ribbonHeaderNode,
  ribbonAlertsNode,
  tableNoticeNode,
  totalsFooterNode,
  versionSaleSplit,
  mobileListNode,
  showFullTableOnMobile = false,
  actionError,
  scrollContainerRef,
  isLaborSplitEnabled,
  dynamicGridStyle,
  onColumnResizeStart,
  onColumnResizeKeyDown,
  onColumnResizeReset,
  superHeaderSpans,
  visibleColumns,
  allVisibleSelected,
  onToggleAllVisibleLines,
  visibleLineIdCount,
  items,
  hasVisibleRowsForRender,
  isReadOnly,
  isViewerMode,
  onAddRootSection,
  rootAddSectionLabel,
  onResetQualityFilter,
  sensors,
  onDragEnd,
  isVirtualized,
  virtualizedSortableIds,
  virtualTotalSize,
  virtualItems,
  flattenedRows,
  measureElement,
  virtualScrollRef,
  virtualBodyStyle,
  onBodyMouseDown,
  spreadsheetRowCount,
  renderVirtualRow,
  renderList,
  grandTotals,
  currency = "EUR",
}: EstimateEditorTableChromeProps) {
  // Lot 2, sous-lot 2.6 : en v3, les heures se saisissent par unité (D4).
  const v3 = useEstimateV3Grid();
  const isV3 = v3 !== null;
  const hoursSuffix = isV3 ? " / u" : "";
  const columnResizeHandlers = {
    onColumnResizeStart,
    onColumnResizeKeyDown,
    onColumnResizeReset,
  };
  // The supplier is a supply column: its header sits where the grid's tracks and every row's cells put it, after « K FO »
  // and before the labour columns. The header's cells are only reordered for an order the member chose
  // (EstimateOrderedCells), so their order here is the default order's.
  const hideWorkshop = useWorkshopColumnsHidden();
  const { hideK, hideMajoration } = useGridView();
  const supplierHeader = visibleColumns.has("supplier") ? (
    <ResizableColumnHeader
      columnId="supplier"
      label="Fournisseur"
      className="estimate-col--fo"
      {...columnResizeHandlers}
    />
  ) : null;
  const priceBreakdownSpan =
    (visibleColumns.has("ds") ? 1 : 0) +
    (visibleColumns.has("marge") ? 1 : 0) +
    (visibleColumns.has("marque") ? 1 : 0);

  return (
    <>
      <div
        ref={tableCardRef}
        className={
          headerRight
            ? "grid gap-2 xl:grid-cols-[minmax(0,1fr)_300px] xl:items-start xl:gap-x-4"
            : undefined
        }
        data-testid="estimate-editor-table-shell"
        data-density="compact"
        data-has-side-panel={headerRight ? "true" : "false"}
      >
        <div
          className={
            ribbonHeaderNode
              ? "relative z-30"
              : "dashboard-card relative z-30 p-4 sm:p-4"
          }
          // Au-dessus du pied de totaux épinglé (z 20) : les menus de la barre d'outils s'ouvrent par-dessus lui.
          data-testid="estimate-editor-table-card"
        >
          {ribbonHeaderNode ? (
            <ProductionRibbon
              ariaLabel="Ruban métier du chiffrage"
              testId="estimate-editor-production-ribbon"
            >
              {ribbonHeaderNode}
              {toolbarNode}
            </ProductionRibbon>
          ) : (
            <div className="w-full min-w-0">{toolbarNode}</div>
          )}

          {ribbonAlertsNode ? (
            <div className="mt-4">{ribbonAlertsNode}</div>
          ) : null}

          {tableNoticeNode ? (
            <div className="mt-2">{tableNoticeNode}</div>
          ) : null}

          {actionError ? (
            <div
              className="alert alert-error mt-4"
              data-testid="estimate-editor-table-error-alert"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="m15 9-6 6" />
                <path d="m9 9 6 6" />
              </svg>
              {actionError}
            </div>
          ) : null}

        </div>

        {headerRight ? (
          <div className="w-full xl:col-start-2 xl:row-span-2 xl:row-start-1">
            {headerRight}
          </div>
        ) : null}

        {mobileListNode}

        <div
          ref={scrollContainerRef}
          className={
            headerRight
              ? "estimate-table-scroll overflow-x-auto xl:col-start-1 xl:row-start-2"
              : "estimate-table-scroll mt-2 overflow-x-auto"
          }
          data-mobile-view={showFullTableOnMobile ? "table" : "compact"}
          data-testid="estimate-editor-table-scroll"
        >
          <div
            className={`estimate-table${isLaborSplitEnabled ? " estimate-table--labor-split" : ""}`}
            style={dynamicGridStyle}
            data-testid="estimate-editor-table"
          >
            <div
              className="estimate-table__super-head"
              aria-label="Groupes de colonnes"
            >
              <div
                className="estimate-super-head__spacer estimate-super-head__spacer--help"
                style={{ gridColumn: "1 / span 3" }}
              >
                <EstimateColumnsHelpPanel />
              </div>
              <div
                className="estimate-super-head__group estimate-super-head__group--fo"
                style={{
                  gridColumn: `${superHeaderSpans.foStart} / span ${superHeaderSpans.foSpan}`,
                }}
                aria-hidden="true"
              >
                Fournitures
              </div>
              <div
                className="estimate-super-head__group estimate-super-head__group--mo"
                style={{
                  gridColumn: `${superHeaderSpans.moStart} / span ${superHeaderSpans.moSpan}`,
                }}
                aria-hidden="true"
              >
                Main d&apos;oeuvre
              </div>
              <div
                className="estimate-super-head__group estimate-super-head__group--margin"
                style={{
                  gridColumn: `${superHeaderSpans.puStart - priceBreakdownSpan} / span ${priceBreakdownSpan}`,
                }}
                hidden={priceBreakdownSpan === 0}
                aria-hidden="true"
              >
                Rentabilité
              </div>
              <div
                className="estimate-super-head__group estimate-super-head__group--sale"
                style={{
                  gridColumn: `${superHeaderSpans.puStart} / span 2`,
                }}
                aria-hidden={!v3?.lines.size}
              >
                {v3?.lines.size ? "Lignes en brut HT" : "Vente"}
              </div>
              <div
                className="estimate-super-head__spacer"
                style={{
                  gridColumn: `${superHeaderSpans.puStart + 2} / span 1`,
                }}
              />
            </div>

            <div
              className="estimate-table__head"
              data-testid="estimate-editor-table-head"
            >
              <EstimateOrderedCells>
              <div data-estimate-column="designation" className="relative flex items-center gap-2">
                <input
                  type="checkbox"
                  className="estimate-line-checkbox"
                  checked={allVisibleSelected}
                  onChange={(event) =>
                    onToggleAllVisibleLines(event.target.checked)
                  }
                  disabled={isReadOnly || visibleLineIdCount === 0}
                  aria-label="Sélectionner toutes les lignes visibles"
                  data-testid="estimate-editor-select-all-visible-lines-checkbox"
                />
                <ColumnHeaderLabel label="Désignation" />
                <ColumnResizeHandle
                  columnId="designation"
                  label="Désignation"
                  {...columnResizeHandlers}
                />
              </div>
              <ResizableColumnHeader
                columnId="quantity"
                label="Qté"
                {...columnResizeHandlers}
              />
              <ResizableColumnHeader
                columnId="unit"
                label="U"
                {...columnResizeHandlers}
              />
              <ResizableColumnHeader
                columnId="supply_price"
                label="PR FO"
                className="estimate-col--fo"
                {...columnResizeHandlers}
              />
              {isLaborSplitEnabled ? (
                <>
                  <ResizableColumnHeader
                    columnId="supply_type"
                    label="Famille FO"
                    shortLabel="Type"
                    className="estimate-col--fo"
                    {...columnResizeHandlers}
                  />
                  {!hideK && (
                  <ResizableColumnHeader
                    columnId="k_fo"
                    label="K FO"
                    className="estimate-col--fo"
                    {...columnResizeHandlers}
                  />
                  )}
                  {supplierHeader}
                  {!hideMajoration && (
                  <ResizableColumnHeader
                    columnId="h_mo_majoration"
                    label="Majoration MO (%)"
                    shortLabel="Maj. MO %"
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  )}
                  {!hideWorkshop && <>
                  <ResizableColumnHeader
                    columnId="labor_hours_workshop"
                    label={`h MO atelier${hoursSuffix}`}
                    shortLabel={`h atelier${hoursSuffix.replace(" / ", " /\u00a0")}`}
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  <ResizableColumnHeader
                    columnId="labor_role_workshop"
                    label="Type MO atelier"
                    shortLabel="Type atelier"
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  <ResizableColumnHeader
                    columnId="k_mo_workshop"
                    label="K MO atelier"
                    shortLabel="K atelier"
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  </>}
                  <ResizableColumnHeader
                    columnId="labor_hours_site"
                    label={`h MO chantier${hoursSuffix}`}
                    shortLabel={hideWorkshop ? `h MO${hoursSuffix}` : `h chantier${hoursSuffix.replace(" / ", " /\u00a0")}`}
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  <ResizableColumnHeader
                    columnId="labor_role_site"
                    label="Type MO chantier"
                    shortLabel="Type"
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  {!hideK && (
                  <ResizableColumnHeader
                    columnId="k_mo_site"
                    label="K MO chantier"
                    shortLabel={hideWorkshop ? "K MO" : "K chantier"}
                    allowWrap
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  )}
                </>
              ) : (
                <>
                  {visibleColumns.has("supply_type") ? (
                    <ResizableColumnHeader
                      columnId="supply_type"
                      label="Famille FO"
                      shortLabel="Type"
                      className="estimate-col--fo"
                      {...columnResizeHandlers}
                    />
                  ) : null}
                  {visibleColumns.has("k_fo") ? (
                    <ResizableColumnHeader
                      columnId="k_fo"
                      label="K FO"
                      className="estimate-col--fo"
                      {...columnResizeHandlers}
                    />
                  ) : null}
                  {supplierHeader}
                  <ResizableColumnHeader
                    columnId="labor_hours"
                    label={`h MO${hoursSuffix}`}
                    className="estimate-col--mo"
                    {...columnResizeHandlers}
                  />
                  {visibleColumns.has("h_mo_majoration") ? (
                    <ResizableColumnHeader
                      columnId="h_mo_majoration"
                      label="Majoration MO (%)"
                      allowWrap
                      className="estimate-col--mo"
                      {...columnResizeHandlers}
                    />
                  ) : null}
                  {visibleColumns.has("labor_role") ? (
                    <ResizableColumnHeader
                      columnId="labor_role"
                      label="Type MO"
                      shortLabel="Type"
                      className="estimate-col--mo"
                      {...columnResizeHandlers}
                    />
                  ) : null}
                  {visibleColumns.has("k_mo") ? (
                    <ResizableColumnHeader
                      columnId="k_mo"
                      label="K MO"
                      className="estimate-col--mo"
                      {...columnResizeHandlers}
                    />
                  ) : null}
                </>
              )}
              {/* EST-E15 increment 1 — sous-detail de prix, en lecture seule. */}
              {visibleColumns.has("ds") ? (
                <ResizableColumnHeader
                  columnId="ds"
                  label="Deboursé sec"
                  allowWrap
                  className="estimate-col--margin"
                  {...columnResizeHandlers}
                />
              ) : null}
              {visibleColumns.has("marge") ? (
                <ResizableColumnHeader
                  columnId="marge"
                  label="Marge €"
                  className="estimate-col--margin"
                  {...columnResizeHandlers}
                />
              ) : null}
              {visibleColumns.has("marque") ? (
                <ResizableColumnHeader
                  columnId="marque"
                  label="Marque %"
                  className="estimate-col--margin"
                  {...columnResizeHandlers}
                />
              ) : null}
              <ResizableColumnHeader
                columnId="unit_price"
                label="PU"
                className="estimate-cell--pu-separator estimate-col--sale"
                {...columnResizeHandlers}
              />
              <ResizableColumnHeader
                columnId="total_price"
                label={v3?.lines.size ? "Montant HT" : "Prix total"}
                className="estimate-col--sale"
                {...columnResizeHandlers}
              />
              <div></div>
              </EstimateOrderedCells>
            </div>

            <EstimateEditorBody
              items={items}
              hasVisibleRows={hasVisibleRowsForRender}
              isReadOnly={isReadOnly}
              hideEditingActions={isViewerMode}
              onAddRootSection={onAddRootSection}
              rootAddSectionLabel={rootAddSectionLabel}
              onResetQualityFilter={onResetQualityFilter}
              sensors={sensors}
              onDragEnd={onDragEnd}
              isVirtualized={isVirtualized}
              virtualizedSortableIds={virtualizedSortableIds}
              virtualTotalSize={virtualTotalSize}
              virtualItems={virtualItems}
              flattenedRows={flattenedRows}
              measureElement={measureElement}
              virtualScrollRef={virtualScrollRef}
              virtualBodyStyle={virtualBodyStyle}
              onBodyMouseDown={onBodyMouseDown}
              spreadsheetRowCount={spreadsheetRowCount}
              renderVirtualRow={renderVirtualRow}
              renderList={renderList}
            />

            {hasVisibleRowsForRender ? (
              <div
                className="estimate-table__footer"
                data-testid="estimate-editor-table-footer"
              >
                <EstimateOrderedCells>
                <div data-estimate-column="designation" className="font-semibold text-slate-800">Total</div>
                <div data-estimate-column="quantity" />
                <div data-estimate-column="unit" />
                <div data-estimate-column="supply_price" className="text-right font-medium" title="Total Fournitures">
                  {formatCurrency(grandTotals.foTotal, currency)}
                </div>
                {(isLaborSplitEnabled || visibleColumns.has("supply_type")) ? <div data-estimate-column="supply_type" /> : null}
                {(isLaborSplitEnabled ? !hideK : visibleColumns.has("k_fo")) ? <div data-estimate-column="k_fo" /> : null}
                {visibleColumns.has("supplier") ? <div data-estimate-column="supplier" /> : null}
                {isLaborSplitEnabled ? (
                  <>
                    {!hideMajoration && <div data-estimate-column="h_mo_majoration" />}
                    {!hideWorkshop && <>
                    <div data-estimate-column="labor_hours_workshop" />
                    <div data-estimate-column="labor_role_workshop" />
                    <div data-estimate-column="k_mo_workshop" />
                    </>}
                    <div data-estimate-column="labor_hours_site" />
                    <div data-estimate-column="labor_role_site" />
                    {!hideK && <div data-estimate-column="k_mo_site" />}
                  </>
                ) : (
                  <>
                    <div data-estimate-column="labor_hours" className="text-right font-medium" title="Total Main d'œuvre">
                      {formatCurrency(grandTotals.moTotal, currency)}
                    </div>
                    {visibleColumns.has("h_mo_majoration") ? <div data-estimate-column="h_mo_majoration" /> : null}
                    {visibleColumns.has("labor_role") ? <div data-estimate-column="labor_role" /> : null}
                    {visibleColumns.has("k_mo") ? <div data-estimate-column="k_mo" /> : null}
                  </>
                )}
                {visibleColumns.has("ds") ? <div data-estimate-column="ds" /> : null}
                {visibleColumns.has("marge") ? <div data-estimate-column="marge" /> : null}
                {visibleColumns.has("marque") ? <div data-estimate-column="marque" /> : null}
                <div data-estimate-column="unit_price" className="estimate-col--sale" />
                <div data-estimate-column="total_price" className="estimate-col--sale text-right font-semibold" title="Total HT">
                  {formatCurrency(grandTotals.htTotal, currency)}
                </div>
                <div />
                </EstimateOrderedCells>
              </div>
            ) : null}
          </div>
        </div>

        {totalsFooterNode ? (
          <div
            className={
              headerRight
                ? "estimate-totals-footer xl:col-start-1"
                : "estimate-totals-footer"
            }
            data-testid="estimate-editor-totals-footer"
            // Stuck to the bottom edge: the assistant floats above it, and the room for it stands before it.
            data-page-bottom-band=""
          >
            {/* Répartition de la vente, toujours lisible quand la ligne « Total » du tableau sort de l'écran. */}
            <dl className="estimate-totals-footer__split" aria-label="Répartition du total HT">
              <div>
                <dt>Fournitures</dt>
                <dd>{formatCurrency(versionSaleSplit.foTotal, currency)}</dd>
              </div>
              <div>
                <dt>Main d’œuvre</dt>
                <dd>{formatCurrency(versionSaleSplit.moTotal, currency)}</dd>
              </div>
            </dl>
            {totalsFooterNode}
          </div>
        ) : null}
      </div>
    </>
  );
}
