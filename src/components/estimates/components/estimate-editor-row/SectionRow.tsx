"use client";

import { useGridView } from "@/components/estimates/context/EstimateGridView";

import { useWorkshopColumnsHidden } from "@/components/estimates/context/EstimateColumnOrderContext";
import { OuvrageQuantityInput } from "@/components/estimates/components/estimate-editor-row/OuvrageQuantityInput";
import { ouvrageMetadata, ouvrageQuantity } from "@/lib/estimates/ouvrage-quantity";
import { isKitSection } from "@/lib/estimates/kit-presentation";

import {
  useRef,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { Popover } from "@/components/ui-legacy/Popover";

import { type SectionTotals } from "@/lib/estimate-calculations";
import { UNASSIGNED_SUPPLY_TYPE_KEY } from "@/lib/estimates/document-section-totals";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";
import { getDefaultSectionTitleForLevel } from "@/lib/estimates/hierarchy";
import { type TreeConnectorMeta, buildTreeConnectorSegments } from "@/lib/estimates/tree-connectors";
import {
  type SpreadsheetCell,
  type SpreadsheetCellProps,
  type SpreadsheetEditorProps,
  type SpreadsheetNavigationResult,
} from "@/hooks/useSpreadsheetNavigation";

import {
  type ColumnVisibilitySet,
  type EstimateItem,
  type SupplyType,
  toCellClassName,
  toCellKeyDownHandler,
} from "./shared";

type SectionQuickActionsMenuBodyProps = {
  itemId: string;
  isOuvrage: boolean;
  isReadOnly: boolean;
  isPendingCreate: boolean;
  canAddLine: boolean;
  canAddSection: boolean;
  addLineLabel: string;
  addSectionLabel: string;
  isAidEditorVisible: boolean;
  onInsertOuvrage?: (itemId: string) => void;
  onAddLine: (parentId: string | null) => void;
  onAddSection: (parentId: string | null) => void;
  onRevealAidEditor: () => void;
};

function SectionQuickActionsMenuBody({
  itemId,
  isOuvrage,
  isReadOnly,
  isPendingCreate,
  canAddLine,
  canAddSection,
  addLineLabel,
  addSectionLabel,
  isAidEditorVisible,
  onInsertOuvrage,
  onAddLine,
  onAddSection,
  onRevealAidEditor,
}: SectionQuickActionsMenuBodyProps) {
  return (
    <div className="estimate-section-quick-actions__items">
      {isOuvrage && onInsertOuvrage ? (
        <button
          type="button"
          className="estimate-section-hover-btn"
          disabled={isReadOnly || isPendingCreate}
          onClick={() => onInsertOuvrage(itemId)}
        >
          Insérer un ouvrage après cette ligne
        </button>
      ) : null}
      {canAddLine ? (
        <button
          className="estimate-section-hover-btn"
          type="button"
          onClick={() => onAddLine(itemId)}
          disabled={isReadOnly || isPendingCreate}
          data-testid="estimate-section-add-line-button"
        >
          {addLineLabel}
        </button>
      ) : null}
      {canAddSection ? (
        <button
          className="estimate-section-hover-btn"
          type="button"
          onClick={() => onAddSection(itemId)}
          disabled={isReadOnly || isPendingCreate}
          data-testid="estimate-section-add-section-button"
        >
          {addSectionLabel}
        </button>
      ) : null}
      {!isAidEditorVisible ? (
        <button
          className="estimate-section-hover-btn"
          type="button"
          onClick={onRevealAidEditor}
          disabled={isReadOnly}
          data-testid="estimate-section-add-aid-button"
        >
          + AID
        </button>
      ) : null}
    </div>
  );
}

type SectionRowProps = {
  item: EstimateItem;
  titleValue: string;
  hasTitleDraft: boolean;
  onTitleDraftChange: (value: string) => void;
  onClearTitleDraft: () => void;
  onFlushDraftSave?: () => void;
  itemNumber?: string | null;
  depth: number;
  estimateCurrency: SupportedEstimateCurrency;
  navigation: SpreadsheetNavigationResult;
  titleCell: SpreadsheetCell;
  titleCellProps: SpreadsheetCellProps;
  titleEditorProps: SpreadsheetEditorProps<HTMLInputElement>;
  indentStyle: CSSProperties & { "--row-depth": string };
  isReadOnly: boolean;
  hideEditingActions: boolean;
  isPendingCreate: boolean;
  isHighlighted?: boolean;
  isAidEditorVisible: boolean;
  sectionTotals: SectionTotals | null;
  supplyTypeById: Map<string, SupplyType>;
  isLaborSplitEnabled: boolean;
  visibleColumns?: ColumnVisibilitySet;
  sectionLevel: number | null;
  canAddLine: boolean;
  canAddSection: boolean;
  addLineLabel: string;
  addSectionLabel: string;
  isSectionCollapsed: boolean;
  onToggleSectionCollapsed?: (sectionId: string) => void;
  onOpenSectionContextMenu: (
    sectionId: string,
    position: { x: number; y: number }
  ) => void;
  onResizeOuvrage?: (itemId: string, quantity: number) => Promise<void>;
  onInsertOuvrage?: (itemId: string) => void;
  onPatchItem: (
    itemId: string,
    patch: { title: string },
    options: { persist: boolean }
  ) => void;
  onAddLine: (parentId: string | null) => void;
  onAddSection: (parentId: string | null) => void;
  onRevealAidEditor: () => void;
  aidInput: ReactNode;
  dragHandle: ReactNode;
  style: CSSProperties;
  setNodeRef: (element: HTMLElement | null) => void;
  treeConnectorMeta: TreeConnectorMeta;
};

export const SECTION_FO_TOTAL_HELP =
  "FO = Σ(Qté × PR. FO × K FO) × coefficient de marge, après remise et arrondi éventuels. K FO agit uniquement sur les fournitures et ne modifie jamais la MO.";

function renderTreeConnectors(
  prefix: string,
  treeConnectorMeta: TreeConnectorMeta
) {
  const treeConnectorSegments = buildTreeConnectorSegments(treeConnectorMeta);
  const hasTreeConnectors =
    treeConnectorSegments.verticalSegments.length > 0 ||
    treeConnectorSegments.horizontalSegment !== null;

  if (!hasTreeConnectors) {
    return null;
  }

  return (
    <span className="estimate-tree-connectors" aria-hidden="true">
      {treeConnectorSegments.verticalSegments.map((segment) => (
        <span
          key={`${prefix}-v-${segment.column}-${segment.from}-${segment.to}`}
          className={`estimate-tree-segment estimate-tree-segment--v estimate-tree-segment--${segment.tone}`}
          style={{
            left: `calc(${segment.column} * var(--tree-indent) + var(--tree-offset))`,
            top: segment.from === "top" ? "0" : "50%",
            bottom: segment.to === "bottom" ? "0" : "50%",
          }}
        />
      ))}
      {treeConnectorSegments.horizontalSegment ? (
        <span
          className={`estimate-tree-segment estimate-tree-segment--h estimate-tree-segment--${treeConnectorSegments.horizontalSegment.tone}`}
          style={{
            left: `calc(${treeConnectorSegments.horizontalSegment.column} * var(--tree-indent) + var(--tree-offset))`,
          }}
        />
      ) : null}
    </span>
  );
}

export function SectionRow({
  item,
  titleValue,
  hasTitleDraft,
  onTitleDraftChange,
  onClearTitleDraft,
  onFlushDraftSave,
  itemNumber,
  depth,
  estimateCurrency,
  navigation,
  titleCell,
  titleCellProps,
  titleEditorProps,
  indentStyle,
  isReadOnly,
  hideEditingActions,
  isPendingCreate,
  isHighlighted = false,
  isAidEditorVisible,
  sectionTotals,
  supplyTypeById,
  isLaborSplitEnabled,
  visibleColumns,
  sectionLevel,
  canAddLine,
  canAddSection,
  addLineLabel,
  addSectionLabel,
  isSectionCollapsed,
  onToggleSectionCollapsed,
  onOpenSectionContextMenu,
  onResizeOuvrage,
  onInsertOuvrage,
  onPatchItem,
  onAddLine,
  onAddSection,
  onRevealAidEditor,
  aidInput,
  dragHandle,
  style,
  setNodeRef,
  treeConnectorMeta,
}: SectionRowProps) {
  const hideWorkshop = useWorkshopColumnsHidden();
  const { hideK, hideMajoration } = useGridView();
  const togglePressBounds = useRef<DOMRect | null>(null);
  const isOuvrage = isKitSection(item);
  const defaultSectionTitle = getDefaultSectionTitleForLevel(sectionLevel ?? 1);
  const shouldSelectTitleOnInteraction = titleValue === defaultSectionTitle;
  const supplyTypeTotals = sectionTotals?.supplyTypeFoTotalsCents ?? {};
  const supplyTypeEntries = Object.entries(supplyTypeTotals).sort(
    ([, leftValue], [, rightValue]) => rightValue - leftValue
  );

  const handleContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (
      target.closest(
        "input,select,textarea,button,a,[contenteditable=''],[contenteditable='true'],[contenteditable='plaintext-only']"
      )
    ) {
      return;
    }
    if (hideEditingActions || isPendingCreate) {
      return;
    }

    event.preventDefault();
    onOpenSectionContextMenu(item.id, {
      x: event.clientX,
      y: event.clientY,
    });
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`estimate-row ${isOuvrage ? "estimate-row--line estimate-row--ouvrage" : "estimate-row--section"}${
        isHighlighted ? " animate-pulse ring-2 ring-success rounded-tag" : ""
      }`}
      data-estimate-item-id={item.id}
      data-testid={isOuvrage ? "estimate-ouvrage-row" : "estimate-section-row"}
      data-highlighted={isHighlighted ? "true" : undefined}
      data-depth={depth}
      data-section-level={sectionLevel ?? undefined}
      role="row"
      onContextMenu={handleContextMenu}
    >
      <div
        {...titleCellProps}
        role="gridcell"
        onKeyDown={toCellKeyDownHandler(titleCellProps.onKeyDown)}
        className={toCellClassName(
          navigation,
          titleCell,
          "estimate-cell estimate-cell--designation"
        )}
        style={indentStyle}
      >
        {renderTreeConnectors("section", treeConnectorMeta)}
        <div className="estimate-cell__content">
          {!hideEditingActions ? dragHandle : null}
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {onToggleSectionCollapsed ? (
              <button
                type="button"
                className="estimate-section-collapse-btn"
                onPointerDown={(event) => {
                  // A background alert can move the row while the member is pressing the toggle.
                  if (event.pointerType === "mouse" && event.button === 0) {
                    const button = event.currentTarget;
                    togglePressBounds.current = button.getBoundingClientRect();
                    button.setPointerCapture(event.pointerId);
                  }
                }}
                onPointerMove={(event) => {
                  const button = event.currentTarget;
                  if (event.pointerType !== "mouse" || !button.hasPointerCapture(event.pointerId)) return;
                  const bounds = togglePressBounds.current;
                  const { clientX, clientY } = event;
                  if (bounds && clientX >= bounds.left && clientX <= bounds.right &&
                      clientY >= bounds.top && clientY <= bounds.bottom) return;
                  const hit = button.ownerDocument.elementFromPoint(clientX, clientY);
                  if (!button.contains(hit)) button.releasePointerCapture(event.pointerId);
                }}
                onLostPointerCapture={() => { togglePressBounds.current = null; }}
                onClick={() => onToggleSectionCollapsed(item.id)}
                aria-label={
                  isOuvrage ? `${isSectionCollapsed ? "Déplier" : "Replier"} le détail de ${item.title}` : isSectionCollapsed ? "Deplier la section" : "Replier la section"
                }
                aria-expanded={!isSectionCollapsed}
                title={isSectionCollapsed ? "Deplier" : "Replier"}
              >
                {isSectionCollapsed ? "▸" : "▾"}
              </button>
            ) : null}
            <div className="estimate-designation-meta">
              {isOuvrage ? <span className="text-xs text-slate-500">Ouvrage</span> : null}
              {itemNumber ? (
                <span className="font-mono text-micro font-semibold text-slate-500">
                  {itemNumber}
                </span>
              ) : null}
              {aidInput}
            </div>
            <div className="min-w-0 flex-1">
              <input
                className="estimate-input estimate-input--title"
                ref={titleEditorProps.ref}
                tabIndex={titleEditorProps.tabIndex}
                value={titleValue}
                title={titleValue}
                disabled={isReadOnly}
                data-testid="estimate-section-title-input"
                onFocus={(event) => {
                  titleEditorProps.onFocus(event);
                  if (shouldSelectTitleOnInteraction) {
                    event.currentTarget.select();
                  }
                }}
                onClick={(event) => {
                  if (shouldSelectTitleOnInteraction) {
                    event.currentTarget.select();
                  }
                }}
                onKeyDown={(event) => {
                  if (
                    (event.ctrlKey || event.metaKey) &&
                    !event.altKey &&
                    event.key.toLowerCase() === "s"
                  ) {
                    const nextTitle = event.currentTarget.value.trim() || "Sans titre";
                    onClearTitleDraft();
                    if (hasTitleDraft || nextTitle !== item.title) {
                      onPatchItem(item.id, { title: nextTitle }, { persist: true });
                      if (onFlushDraftSave) {
                        event.preventDefault();
                        event.stopPropagation();
                        onFlushDraftSave();
                        return;
                      }
                    }
                  }
                  titleEditorProps.onKeyDown(event);
                }}
                onChange={(event) => onTitleDraftChange(event.target.value)}
                onBlur={(event) => {
                  titleEditorProps.onBlur(event);
                  const rawValue = (event.currentTarget ?? event.target)?.value ?? "";
                  const nextTitle = rawValue.trim() || "Sans titre";
                  onClearTitleDraft();
                  if (!hasTitleDraft && nextTitle === item.title) {
                    return;
                  }
                  onPatchItem(item.id, { title: nextTitle }, { persist: true });
                }}
              />
            </div>
          </div>
          {!hideEditingActions ? (
            <Popover
              placement="bottom"
              portal
              className="estimate-section-quick-actions"
              contentClassName="estimate-section-quick-actions__menu"
              trigger={
                <button
                  className="estimate-section-quick-actions__trigger"
                  type="button"
                  aria-label={`Ajouter dans ${item.title}`}
                  title={isPendingCreate ? "Enregistrement de la section…" : "Ajouter"}
                  disabled={isReadOnly || isPendingCreate}
                  data-testid="estimate-section-quick-actions-trigger"
                >
                  +
                </button>
              }
            >
              <SectionQuickActionsMenuBody
                itemId={item.id}
                isOuvrage={isOuvrage}
                isReadOnly={isReadOnly}
                isPendingCreate={isPendingCreate}
                canAddLine={canAddLine}
                canAddSection={canAddSection}
                addLineLabel={addLineLabel}
                addSectionLabel={addSectionLabel}
                isAidEditorVisible={isAidEditorVisible}
                onInsertOuvrage={onInsertOuvrage}
                onAddLine={onAddLine}
                onAddSection={onAddSection}
                onRevealAidEditor={onRevealAidEditor}
              />
            </Popover>
          ) : null}
        </div>
      </div>
      {isOuvrage ? <OuvrageQuantityInput itemId={item.id} title={item.title} quantity={ouvrageQuantity(item)}
        disabled={isReadOnly || !onResizeOuvrage} onCommit={onResizeOuvrage} /> : <div />}
      {isOuvrage ? <div className="estimate-cell" data-estimate-column="unit">{String(ouvrageMetadata(item).ouvrage_unit ?? "u")}</div> : <div />}
      <div
        className="estimate-section-total-cell estimate-section-total-cell--fo gap-1"
        title={
          supplyTypeEntries.length > 0
            ? supplyTypeEntries
                .map(([id, cents]) => {
                  const isUnassigned = id === UNASSIGNED_SUPPLY_TYPE_KEY;
                  const label = isUnassigned
                    ? "Sans catégorie FO"
                    : (supplyTypeById.get(id)?.name ?? "Type inconnu");
                  return `${label} : ${formatCurrency(cents, estimateCurrency)}`;
                })
                .join("\n")
            : undefined
        }
      >
        <span>
          FO {formatCurrency(sectionTotals?.foTotalCents ?? 0, estimateCurrency)}
        </span>
        <Popover
          hover
          trigger={
            <button
              type="button"
              className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-current text-micro leading-none opacity-70 transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
              aria-label="Aide : total fournitures"
            >
              ?
            </button>
          }
        >
          {SECTION_FO_TOTAL_HELP}
        </Popover>
      </div>
      {visibleColumns?.has("supplier") ? <div data-estimate-column="supplier" /> : null}
      {isLaborSplitEnabled ? (
        <>
          <div />
          {!hideK && <div />}
          {!hideMajoration && <div />}
          {!hideWorkshop && <>
            <div className="estimate-section-total-cell estimate-section-total-cell--mo">
              MO at. {formatCurrency(sectionTotals?.moAtelierTotalCents ?? 0, estimateCurrency)}
            </div>
            <div />
            <div />
          </>}
          <div className="estimate-section-total-cell estimate-section-total-cell--mo">
            {hideWorkshop ? "MO" : "MO ch."} {formatCurrency(
              (hideWorkshop ? sectionTotals?.moTotalCents : sectionTotals?.moChantierTotalCents) ?? 0, estimateCurrency
            )}
          </div>
          <div />
          {!hideK && <div />}
        </>
      ) : (
        <>
          {(!visibleColumns || visibleColumns.has("supply_type")) ? <div /> : null}
          {(!visibleColumns || visibleColumns.has("k_fo")) ? <div /> : null}
          <div className="estimate-section-total-cell estimate-section-total-cell--mo">
            MO {formatCurrency(sectionTotals?.moTotalCents ?? 0, estimateCurrency)}
          </div>
          {(!visibleColumns || visibleColumns.has("h_mo_majoration")) ? <div /> : null}
          {(!visibleColumns || visibleColumns.has("labor_role")) ? <div /> : null}
          {(!visibleColumns || visibleColumns.has("k_mo")) ? <div /> : null}
        </>
      )}
      {/*
        EST-E15 : cellules d'alignement pour le sous-detail de prix. Un
        sous-total de marge par chapitre demanderait d'agreger les couts des
        lignes filles, ce que fera `breakdown.sectionById` en phase D de T6 —
        l'inventer ici produirait un chiffre concurrent de plus.
      */}
      {visibleColumns?.has("ds") ? <div /> : null}
      {visibleColumns?.has("marge") ? <div /> : null}
      {visibleColumns?.has("marque") ? <div /> : null}
      {isOuvrage ? <div className="estimate-cell estimate-cell--number" data-estimate-column="unit_price">
        {ouvrageQuantity(item) > 0 ? formatCurrency(Math.round((sectionTotals?.totalHtCents ?? 0) / ouvrageQuantity(item)), estimateCurrency) : "—"}
      </div> : <div />}
      <div
        data-estimate-column="total_price"
        className="estimate-section-total-cell estimate-section-total-cell--ht"
        title={`TTC ${formatCurrency(sectionTotals?.totalTtcCents ?? 0, estimateCurrency)}`}
      >
        HT {formatCurrency(sectionTotals?.totalHtCents ?? 0, estimateCurrency)}
      </div>
      <div className="estimate-cell estimate-cell--actions">
        <button
          className="estimate-section-more-btn"
          type="button"
          onClick={(event) => {
            if (isPendingCreate) {
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            onOpenSectionContextMenu(item.id, {
              x: rect.right,
              y: rect.bottom + 4,
            });
          }}
          disabled={isReadOnly || isPendingCreate}
          aria-label="Actions"
          data-testid="estimate-section-actions-button"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <circle cx="3" cy="8" r="1.5" />
            <circle cx="8" cy="8" r="1.5" />
            <circle cx="13" cy="8" r="1.5" />
          </svg>
        </button>
      </div>
    </div>
  );
}
