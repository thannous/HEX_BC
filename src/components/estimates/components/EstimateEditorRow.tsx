"use client";

import {
  memo,
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
} from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";

import type { EstimateTypeOption } from "@/lib/estimates/type-search";

import {
  type SectionTotals,
} from "@/lib/estimate-calculations";
import {
  useEstimateEditorRowActions,
} from "@/components/estimates/context/EstimateEditorRowActionsContext";
import { useEstimateSpreadsheetNavigation } from "@/components/estimates/context/EstimateSpreadsheetContext";
import type { SupplierComparisonResult } from "@/components/estimates/hooks/useEstimateSupplierComparison";
import {
  LineRow,
} from "@/components/estimates/components/estimate-editor-row/LineRow";
import {
  SectionRow,
} from "@/components/estimates/components/estimate-editor-row/SectionRow";
import {
  useCatalogueSuggestions,
} from "@/components/estimates/components/estimate-editor-row/useCatalogueSuggestions";
import {
  type ColumnVisibilitySet,
  type EstimateItem,
  type LaborRole,
  type SupplyType,
  SPREADSHEET_COLUMN_KEYS,
  formatMajorationPercentInput,
  getSpreadsheetColumnKeys,
  normalizeAidInput,
  readSourceMetadataText,
} from "@/components/estimates/components/estimate-editor-row/shared";
import {
  type SpreadsheetCell,
} from "@/hooks/useSpreadsheetNavigation";
import {
  type EstimateQualityFlagKey,
} from "@/lib/estimate-quality";
import {
  type EstimateOutlierFlagKey,
} from "@/lib/estimates/outlier-detection";
import {
  type SupportedEstimateCurrency,
} from "@/lib/money";
import { useGridRowSignature } from "@/hooks/useGridNavigation";
import { getEstimateEditorItemClientKey } from "@/lib/estimates/editor-items";
import { useEstimateV3IsActive, useEstimateV3Line } from "@/components/estimates/v3/V3LineCells";
import {
  type TreeConnectorMeta,
} from "@/lib/estimates/tree-connectors";

export { getSpreadsheetColumnKeys };

type SortableReturn = ReturnType<typeof useSortable>;

type DragHandleProps = {
  listeners?: SortableReturn["listeners"];
  attributes?: SortableReturn["attributes"];
  disabled?: boolean;
};

const DragHandle = memo(function DragHandle({
  listeners,
  attributes,
  disabled,
}: DragHandleProps) {
  return (
    <button
      type="button"
      className="estimate-drag-handle"
      {...attributes}
      {...listeners}
      disabled={disabled}
      aria-label="Glisser pour réordonner"
      data-testid="estimate-row-drag-handle"
    >
      <svg viewBox="0 0 16 16" fill="currentColor">
        <circle cx="5" cy="4" r="1.2" />
        <circle cx="11" cy="4" r="1.2" />
        <circle cx="5" cy="8" r="1.2" />
        <circle cx="11" cy="8" r="1.2" />
        <circle cx="5" cy="12" r="1.2" />
        <circle cx="11" cy="12" r="1.2" />
      </svg>
    </button>
  );
});

export type EstimateEditorRowProps = {
  projectId?: string;
  versionId: string;
  estimateCurrency: SupportedEstimateCurrency;
  item: EstimateItem;
  itemNumber?: string | null;
  depth: number;
  unitValue: string;
  supplyTypeValue: string;
  qualityFlags: EstimateQualityFlagKey[];
  detectedOutlierFlags: EstimateOutlierFlagKey[];
  dismissedOutlierFlags: EstimateOutlierFlagKey[];
  supplyTypeById: Map<string, SupplyType>;
  supplyTypeOptions?: readonly EstimateTypeOption[];
  laborRoles: LaborRole[];
  isLineSelected: boolean;
  hasSupplierComparisonMismatch: boolean;
  supplierComparison?: SupplierComparisonResult;
  visibleColumns?: ColumnVisibilitySet;
  sectionTotals: SectionTotals | null;
  isDragDisabled: boolean;
  isOutlierActionPending: boolean;
  isReadOnly: boolean;
  hideEditingActions?: boolean;
  isLaborSplitEnabled: boolean;
  isPendingCreate?: boolean;
  isSearchMatch?: boolean;
  treeConnectorMeta?: TreeConnectorMeta;
  sectionLevel?: number | null;
  canAddLine?: boolean;
  canAddSection?: boolean;
  addLineLabel?: string;
  addSectionLabel?: string;
  isSectionCollapsed?: boolean;
  onToggleSectionCollapsed?: (sectionId: string) => void;
  onOpenMobileEditor?: (itemId: string) => void;
  isHighlighted?: boolean;
};

function areStringArraysEqual(left: string[], right: string[]) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function areBooleanArraysEqual(left: boolean[], right: boolean[]) {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function areTreeConnectorMetaEqual(
  left: TreeConnectorMeta | undefined,
  right: TreeConnectorMeta | undefined
) {
  if (left === right) return true;
  if (!left || !right) return false;

  return (
    left.depth === right.depth &&
    left.isLastChild === right.isLastChild &&
    left.hasVisibleChildren === right.hasVisibleChildren &&
    areBooleanArraysEqual(left.ancestorLastChildFlags, right.ancestorLastChildFlags)
  );
}

function areSectionTotalsEqual(
  left: SectionTotals | null,
  right: SectionTotals | null
) {
  if (left === right) return true;
  if (!left || !right) return false;

  if (
    left.foTotalCents !== right.foTotalCents ||
    left.moTotalCents !== right.moTotalCents ||
    left.moAtelierTotalCents !== right.moAtelierTotalCents ||
    left.moChantierTotalCents !== right.moChantierTotalCents ||
    left.totalHtCents !== right.totalHtCents ||
    left.totalTtcCents !== right.totalTtcCents
  ) {
    return false;
  }

  const leftSupplyTypeTotals = left.supplyTypeFoTotalsCents ?? {};
  const rightSupplyTypeTotals = right.supplyTypeFoTotalsCents ?? {};
  const leftKeys = Object.keys(leftSupplyTypeTotals);
  const rightKeys = Object.keys(rightSupplyTypeTotals);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  for (const key of leftKeys) {
    if (leftSupplyTypeTotals[key] !== rightSupplyTypeTotals[key]) {
      return false;
    }
  }
  return true;
}

// A financial preview can project new objects for every line. Compare only
// mounted rows and include every field, including optional editor metadata.
function sameRowItem(previous: EstimateItem, next: EstimateItem) {
  if (previous === next) return true;
  if (previous.id !== next.id) return false;
  const keys = Object.keys(previous) as (keyof EstimateItem)[];
  if (keys.length !== Object.keys(next).length) return false;
  for (const key of keys) {
    if (!Object.hasOwn(next, key) || !Object.is(previous[key], next[key])) return false;
  }
  return true;
}

function areEstimateEditorRowPropsEqual(
  previous: EstimateEditorRowProps,
  next: EstimateEditorRowProps
) {
  return (
    previous.projectId === next.projectId &&
    previous.versionId === next.versionId &&
    previous.estimateCurrency === next.estimateCurrency &&
    sameRowItem(previous.item, next.item) &&
    previous.itemNumber === next.itemNumber &&
    previous.depth === next.depth &&
    previous.unitValue === next.unitValue &&
    previous.supplyTypeValue === next.supplyTypeValue &&
    areStringArraysEqual(previous.qualityFlags, next.qualityFlags) &&
    areStringArraysEqual(previous.detectedOutlierFlags, next.detectedOutlierFlags) &&
    areStringArraysEqual(previous.dismissedOutlierFlags, next.dismissedOutlierFlags) &&
    previous.supplyTypeById === next.supplyTypeById &&
    previous.supplyTypeOptions === next.supplyTypeOptions &&
    previous.laborRoles === next.laborRoles &&
    previous.isLineSelected === next.isLineSelected &&
    previous.hasSupplierComparisonMismatch === next.hasSupplierComparisonMismatch &&
    previous.supplierComparison === next.supplierComparison &&
    previous.visibleColumns === next.visibleColumns &&
    areSectionTotalsEqual(previous.sectionTotals, next.sectionTotals) &&
    previous.isDragDisabled === next.isDragDisabled &&
    previous.isOutlierActionPending === next.isOutlierActionPending &&
    previous.isReadOnly === next.isReadOnly &&
    previous.hideEditingActions === next.hideEditingActions &&
    previous.isLaborSplitEnabled === next.isLaborSplitEnabled &&
    previous.isPendingCreate === next.isPendingCreate &&
    previous.isHighlighted === next.isHighlighted &&
    previous.isSearchMatch === next.isSearchMatch &&
    areTreeConnectorMetaEqual(previous.treeConnectorMeta, next.treeConnectorMeta) &&
    previous.sectionLevel === next.sectionLevel &&
    previous.canAddLine === next.canAddLine &&
    previous.canAddSection === next.canAddSection &&
    previous.addLineLabel === next.addLineLabel &&
    previous.addSectionLabel === next.addSectionLabel &&
    previous.isSectionCollapsed === next.isSectionCollapsed &&
    previous.onToggleSectionCollapsed === next.onToggleSectionCollapsed &&
    previous.onOpenMobileEditor === next.onOpenMobileEditor
  );
}

export const EstimateEditorRow = memo(function EstimateEditorRow({
  projectId,
  versionId,
  estimateCurrency,
  item,
  itemNumber,
  depth,
  unitValue,
  qualityFlags,
  detectedOutlierFlags,
  dismissedOutlierFlags,
  supplyTypeById,
  supplyTypeOptions,
  laborRoles,
  isLineSelected,
  hasSupplierComparisonMismatch,
  supplierComparison,
  sectionTotals,
  isDragDisabled,
  isOutlierActionPending,
  isReadOnly,
  hideEditingActions = false,
  isLaborSplitEnabled,
  visibleColumns,
  isPendingCreate = false,
  isHighlighted = false,
  isSearchMatch,
  treeConnectorMeta,
  sectionLevel = null,
  canAddLine = true,
  canAddSection = true,
  addLineLabel = "+ Ligne",
  addSectionLabel = "+ Section",
  isSectionCollapsed = false,
  onToggleSectionCollapsed,
  onOpenMobileEditor,
}: EstimateEditorRowProps) {
  const navigation = useEstimateSpreadsheetNavigation();
  // The navigation object is stable: this subscription is what re-renders the
  // row, and only when its own active cell, editor or range slice changes.
  useGridRowSignature(navigation, getEstimateEditorItemClientKey(item));
  // Lot 2, sous-lot 2.6 : sur une v3, le PT affiché est le brut ⌈Q × PU⌋ du moteur (D7).
  const v3Line = useEstimateV3Line(item.id);
  const isV3Grid = useEstimateV3IsActive();
  const {
    onInsertOuvrage,
    onResizeOuvrage,
    onDeleteItem,
    onOpenArticle,
    onAssociateArticle,
    onOpenSupplierComparisonPanel,
    onOpenSupplierComparisonContextMenu,
    onOpenSectionContextMenu,
    onPatchItem,
    onUnitChange,
    onUnitCommit,
    onAddLine,
    onAddSection,
    onConvertLineToSection,
    onToggleOutlierDismiss,
    onLineSelectionInteraction,
    onFlushDraftSave,
  } = useEstimateEditorRowActions();

  const sortableData = useMemo(
    () => ({ parentId: item.parent_id ?? null }),
    [item.parent_id]
  );

  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: item.id,
    data: sortableData,
    disabled: isReadOnly || isDragDisabled,
  });

  const resolvedSupplyTypeOptions = useMemo<readonly EstimateTypeOption[]>(
    () =>
      supplyTypeOptions ??
      Array.from(supplyTypeById.values(), (type) => ({
        id: type.id,
        code: type.code,
        label: type.name,
      })),
    [supplyTypeById, supplyTypeOptions]
  );

  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: transition ?? undefined,
    opacity: isDragging ? 0.65 : 1,
  };

  const indentStyle: CSSProperties & { "--row-depth": string } = {
    "--row-depth": String(depth),
    paddingLeft: "calc(var(--tree-indent) * var(--row-depth))",
  };
  const resolvedTreeConnectorMeta: TreeConnectorMeta = treeConnectorMeta ?? {
    depth,
    isLastChild: false,
    ancestorLastChildFlags: [],
    hasVisibleChildren: false,
  };

  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const displayedTitle = titleDraft ?? item.title;
  const clearTitleDraft = useCallback(() => {
    setTitleDraft(null);
  }, []);

  const aidValue = typeof item.aid === "string" ? item.aid : "";
  const [aidDraft, setAidDraft] = useState<string | null>(null);
  const displayedAid = aidDraft ?? aidValue;
  const normalizedAidValue = displayedAid.trim();
  const [isAidEditorRequested, setIsAidEditorRequested] = useState(false);
  const aidInputRef = useRef<HTMLInputElement | null>(null);
  const isAidEditorVisible = normalizedAidValue.length > 0 || isAidEditorRequested;
  const clientKey = getEstimateEditorItemClientKey(item);
  const titleCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.title,
  };
  const titleCellProps = navigation.getCellProps(titleCell);
  const titleEditorProps = navigation.getEditorProps<HTMLInputElement>(titleCell);

  const {
    catalogueSuggestions,
    isCatalogueLoading,
    catalogueError,
    activeCatalogueSuggestionIndex,
    catalogueListboxId,
    showCatalogueSuggestions,
    applyCatalogueSuggestion,
    handleLineTitleFocus,
    handleLineTitleBlur,
    handleLineTitleKeyDown,
  } = useCatalogueSuggestions({
    supplyTypes: supplyTypeById.values(),
    versionId,
    item,
    titleValue: displayedTitle,
    hasTitleDraft: titleDraft !== null,
    onClearTitleDraft: clearTitleDraft,
    onFlushDraftSave,
    isReadOnly,
    titleEditorProps,
    onPatchItem,
  });

  const handleRevealAidEditor = useCallback(() => {
    if (isReadOnly) return;
    setIsAidEditorRequested(true);
    window.requestAnimationFrame(() => {
      aidInputRef.current?.focus();
    });
  }, [isReadOnly]);

  const handleAidFocus = useCallback(() => {
    setIsAidEditorRequested(true);
  }, []);

  const handleAidBlur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      const raw = (event.currentTarget ?? event.target)?.value ?? "";
      const nextAid = normalizeAidInput(raw);
      setAidDraft(null);
      if (nextAid !== (item.aid ?? null) || aidDraft !== null) {
        onPatchItem(item.id, { aid: nextAid }, { persist: true });
      }
      if (!nextAid) {
        setIsAidEditorRequested(false);
      }
    },
    [aidDraft, item.aid, item.id, onPatchItem]
  );

  const handleAidKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        const raw = (event.currentTarget ?? event.target)?.value ?? "";
        const nextAid = normalizeAidInput(raw);
        setAidDraft(null);
        if (nextAid !== (item.aid ?? null) || aidDraft !== null) {
          onPatchItem(item.id, { aid: nextAid }, { persist: true });
          if (onFlushDraftSave) {
            event.preventDefault();
            event.stopPropagation();
            onFlushDraftSave();
          }
        }
      }
    },
    [aidDraft, item.aid, item.id, onFlushDraftSave, onPatchItem]
  );

  const aidInput = isAidEditorVisible ? (
    <input
      ref={aidInputRef}
      className="estimate-input estimate-aid-inline"
      value={displayedAid}
      title={displayedAid || "AID"}
      disabled={isReadOnly}
      placeholder="AID"
      onFocus={handleAidFocus}
      onKeyDown={handleAidKeyDown}
      onChange={(event) => setAidDraft(event.target.value)}
      onBlur={handleAidBlur}
    />
  ) : null;

  const dragHandle = (
    <DragHandle
      listeners={listeners}
      attributes={attributes}
      disabled={isReadOnly || isDragDisabled}
    />
  );

  if (item.item_type === "section") {
    return (
      <SectionRow
        item={item}
        titleValue={displayedTitle}
        hasTitleDraft={titleDraft !== null}
        onTitleDraftChange={setTitleDraft}
        onClearTitleDraft={clearTitleDraft}
        onFlushDraftSave={onFlushDraftSave}
        itemNumber={itemNumber}
        depth={depth}
        estimateCurrency={estimateCurrency}
        navigation={navigation}
        titleCell={titleCell}
        titleCellProps={titleCellProps}
        titleEditorProps={titleEditorProps}
        indentStyle={indentStyle}
        isReadOnly={isReadOnly}
        hideEditingActions={hideEditingActions}
        isPendingCreate={isPendingCreate}
        isHighlighted={isHighlighted}
        isAidEditorVisible={isAidEditorVisible}
        sectionTotals={sectionTotals}
        supplyTypeById={supplyTypeById}
        isLaborSplitEnabled={isLaborSplitEnabled}
        visibleColumns={visibleColumns}
        sectionLevel={sectionLevel}
        canAddLine={canAddLine}
        canAddSection={canAddSection}
        addLineLabel={addLineLabel}
        addSectionLabel={addSectionLabel}
        isSectionCollapsed={isSectionCollapsed}
        onToggleSectionCollapsed={onToggleSectionCollapsed}
        onOpenSectionContextMenu={onOpenSectionContextMenu}
        onResizeOuvrage={onResizeOuvrage}
        onInsertOuvrage={onInsertOuvrage}
        onPatchItem={onPatchItem}
        onAddLine={onAddLine}
        onAddSection={onAddSection}
        onRevealAidEditor={handleRevealAidEditor}
        aidInput={aidInput}
        dragHandle={dragHandle}
        style={style}
        setNodeRef={setNodeRef}
        treeConnectorMeta={resolvedTreeConnectorMeta}
      />
    );
  }

  const hMoMajorationPercent = formatMajorationPercentInput(item.h_mo_majoration);
  const sourceLevel = readSourceMetadataText(item, [
    "source_level",
    "takeoff_level",
    "level",
  ]);
  const sourceExtractedAt = readSourceMetadataText(item, [
    "source_extracted_at",
    "source_extraction_date",
    "takeoff_extracted_at",
    "extracted_at",
    "extraction_date",
  ]);
  const sourceMetadata = (item as Record<string, unknown>).source_metadata ?? null;

  const isSupplyTypeVisible =
    isLaborSplitEnabled || !visibleColumns || visibleColumns.has("supply_type");
  const isKFoVisible =
    isLaborSplitEnabled || !visibleColumns || visibleColumns.has("k_fo");
  const isSupplierVisible = visibleColumns?.has("supplier") === true;
  const isHMoMajorationVisible =
    isLaborSplitEnabled || !visibleColumns || visibleColumns.has("h_mo_majoration");
  const isLaborRoleVisible =
    !isLaborSplitEnabled && (!visibleColumns || visibleColumns.has("labor_role"));
  const isKMoVisible =
    !isLaborSplitEnabled && (!visibleColumns || visibleColumns.has("k_mo"));

  const quantityCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.quantity,
  };
  const unitCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.unit,
  };
  const unitCellProps = navigation.getCellProps(unitCell);
  const unitEditorProps = navigation.getEditorProps<HTMLInputElement>(unitCell);
  const unitPriceCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.unitPrice,
  };
  const supplyTypeCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.supplyType,
  };
  const supplyTypeCellProps = isSupplyTypeVisible
    ? navigation.getCellProps(supplyTypeCell)
    : undefined;
  const supplyTypeEditorProps = isSupplyTypeVisible
    ? navigation.getEditorProps<HTMLInputElement>(supplyTypeCell)
    : undefined;
  const kFoCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.kFo,
  };
  const supplierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.supplier,
  };
  const supplierCellProps = isSupplierVisible
    ? navigation.getCellProps(supplierCell)
    : undefined;
  const kFoCellProps = isKFoVisible ? navigation.getCellProps(kFoCell) : undefined;
  const kFoEditorProps = isKFoVisible
    ? navigation.getEditorProps<HTMLInputElement>(kFoCell)
    : undefined;
  const hMoCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.hMo,
  };
  const hMoCellProps = !isLaborSplitEnabled
    ? navigation.getCellProps(hMoCell)
    : undefined;
  const hMoEditorProps = !isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(hMoCell)
    : undefined;
  const hMoMajorationCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.hMoMajoration,
  };
  const hMoMajorationCellProps = isHMoMajorationVisible
    ? navigation.getCellProps(hMoMajorationCell)
    : undefined;
  const hMoMajorationEditorProps = isHMoMajorationVisible
    ? navigation.getEditorProps<HTMLInputElement>(hMoMajorationCell)
    : undefined;
  const laborRoleCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.laborRole,
  };
  const laborRoleCellProps = isLaborRoleVisible
    ? navigation.getCellProps(laborRoleCell)
    : undefined;
  const laborRoleEditorProps = isLaborRoleVisible
    ? navigation.getEditorProps<HTMLInputElement>(laborRoleCell)
    : undefined;
  const kMoCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.kMo,
  };
  const kMoCellProps = isKMoVisible ? navigation.getCellProps(kMoCell) : undefined;
  const kMoEditorProps = isKMoVisible
    ? navigation.getEditorProps<HTMLInputElement>(kMoCell)
    : undefined;
  const hMoAtelierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.hMoAtelier,
  };
  const hMoAtelierCellProps = isLaborSplitEnabled
    ? navigation.getCellProps(hMoAtelierCell)
    : undefined;
  const hMoAtelierEditorProps = isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(hMoAtelierCell)
    : undefined;
  const laborRoleAtelierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.laborRoleAtelier,
  };
  const laborRoleAtelierCellProps = isLaborSplitEnabled
    ? navigation.getCellProps(laborRoleAtelierCell)
    : undefined;
  const laborRoleAtelierEditorProps = isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(laborRoleAtelierCell)
    : undefined;
  const kMoAtelierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.kMoAtelier,
  };
  const kMoAtelierCellProps = isLaborSplitEnabled
    ? navigation.getCellProps(kMoAtelierCell)
    : undefined;
  const kMoAtelierEditorProps = isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(kMoAtelierCell)
    : undefined;
  const hMoChantierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.hMoChantier,
  };
  const hMoChantierCellProps = isLaborSplitEnabled
    ? navigation.getCellProps(hMoChantierCell)
    : undefined;
  const hMoChantierEditorProps = isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(hMoChantierCell)
    : undefined;
  const laborRoleChantierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.laborRoleChantier,
  };
  const laborRoleChantierCellProps = isLaborSplitEnabled
    ? navigation.getCellProps(laborRoleChantierCell)
    : undefined;
  const laborRoleChantierEditorProps = isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(laborRoleChantierCell)
    : undefined;
  const kMoChantierCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.kMoChantier,
  };
  const kMoChantierCellProps = isLaborSplitEnabled
    ? navigation.getCellProps(kMoChantierCell)
    : undefined;
  const kMoChantierEditorProps = isLaborSplitEnabled
    ? navigation.getEditorProps<HTMLInputElement>(kMoChantierCell)
    : undefined;
  const puCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.pu,
  };
  // Moteur 3 : la cellule PU impose un PU de vente (V3PuCell) ; ailleurs elle reste en lecture.
  const puCellProps = navigation.getCellProps(puCell, { editable: isV3Grid });
  const puEditorProps = isV3Grid ? navigation.getEditorProps<HTMLInputElement>(puCell) : undefined;
  const totalCell: SpreadsheetCell = {
    rowId: clientKey,
    columnKey: SPREADSHEET_COLUMN_KEYS.total,
  };
  const totalCellProps = navigation.getCellProps(totalCell, { editable: false });

  return (
    <LineRow
      projectId={projectId}
      versionId={versionId}
      item={item}
      v3Line={v3Line}
      titleValue={displayedTitle}
      onTitleDraftChange={setTitleDraft}
      depth={depth}
      estimateCurrency={estimateCurrency}
      navigation={navigation}
      indentStyle={indentStyle}
      style={style}
      setNodeRef={setNodeRef}
      treeConnectorMeta={resolvedTreeConnectorMeta}
      titleCell={titleCell}
      titleCellProps={titleCellProps}
      titleEditorProps={titleEditorProps}
      quantityCell={quantityCell}
      unitCell={unitCell}
      unitCellProps={unitCellProps}
      unitEditorProps={unitEditorProps}
      unitPriceCell={unitPriceCell}
      supplyTypeCell={supplyTypeCell}
      supplyTypeCellProps={supplyTypeCellProps}
      supplyTypeEditorProps={supplyTypeEditorProps}
      supplierCell={supplierCell}
      supplierCellProps={supplierCellProps}
      kFoCell={kFoCell}
      kFoCellProps={kFoCellProps}
      kFoEditorProps={kFoEditorProps}
      hMoCell={hMoCell}
      hMoCellProps={hMoCellProps}
      hMoEditorProps={hMoEditorProps}
      hMoMajorationCell={hMoMajorationCell}
      hMoMajorationCellProps={hMoMajorationCellProps}
      hMoMajorationEditorProps={hMoMajorationEditorProps}
      laborRoleCell={laborRoleCell}
      laborRoleCellProps={laborRoleCellProps}
      laborRoleEditorProps={laborRoleEditorProps}
      kMoCell={kMoCell}
      kMoCellProps={kMoCellProps}
      kMoEditorProps={kMoEditorProps}
      hMoAtelierCell={hMoAtelierCell}
      hMoAtelierCellProps={hMoAtelierCellProps}
      hMoAtelierEditorProps={hMoAtelierEditorProps}
      laborRoleAtelierCell={laborRoleAtelierCell}
      laborRoleAtelierCellProps={laborRoleAtelierCellProps}
      laborRoleAtelierEditorProps={laborRoleAtelierEditorProps}
      kMoAtelierCell={kMoAtelierCell}
      kMoAtelierCellProps={kMoAtelierCellProps}
      kMoAtelierEditorProps={kMoAtelierEditorProps}
      hMoChantierCell={hMoChantierCell}
      hMoChantierCellProps={hMoChantierCellProps}
      hMoChantierEditorProps={hMoChantierEditorProps}
      laborRoleChantierCell={laborRoleChantierCell}
      laborRoleChantierCellProps={laborRoleChantierCellProps}
      laborRoleChantierEditorProps={laborRoleChantierEditorProps}
      kMoChantierCell={kMoChantierCell}
      kMoChantierCellProps={kMoChantierCellProps}
      kMoChantierEditorProps={kMoChantierEditorProps}
      puCell={puCell}
      puCellProps={puCellProps}
      puEditorProps={puEditorProps}
      totalCell={totalCell}
      totalCellProps={totalCellProps}
      unitValue={unitValue}
      supplyTypeOptions={resolvedSupplyTypeOptions}
      qualityFlags={qualityFlags}
      detectedOutlierFlags={detectedOutlierFlags}
      dismissedOutlierFlags={dismissedOutlierFlags}
      laborRoles={laborRoles}
      visibleColumns={visibleColumns}
      isLineSelected={isLineSelected}
      hasSupplierComparisonMismatch={hasSupplierComparisonMismatch}
      supplierComparison={supplierComparison}
      isOutlierActionPending={isOutlierActionPending}
      isReadOnly={isReadOnly}
      hideEditingActions={hideEditingActions}
      isLaborSplitEnabled={isLaborSplitEnabled}
      isPendingCreate={isPendingCreate}
      isHighlighted={isHighlighted}
      isSearchMatch={isSearchMatch}
      lineTotal={v3Line ? v3Line.gross_ht_cents : (item.line_total_ht_cents ?? 0)}
      kFoValue={item.k_fo ?? 1}
      hMoValue={item.h_mo ?? 0}
      hMoMajorationPercent={hMoMajorationPercent}
      kMoValue={item.k_mo ?? 1}
      sourceLevel={sourceLevel}
      sourceExtractedAt={sourceExtractedAt}
      sourceMetadata={sourceMetadata}
      showCatalogueSuggestions={showCatalogueSuggestions}
      catalogueListboxId={catalogueListboxId}
      catalogueSuggestions={catalogueSuggestions}
      isCatalogueLoading={isCatalogueLoading}
      catalogueError={catalogueError}
      activeCatalogueSuggestionIndex={activeCatalogueSuggestionIndex}
      onApplyCatalogueSuggestion={applyCatalogueSuggestion}
      handleLineTitleFocus={handleLineTitleFocus}
      handleLineTitleBlur={handleLineTitleBlur}
      handleLineTitleKeyDown={handleLineTitleKeyDown}
      dragHandle={dragHandle}
      onPatchItem={onPatchItem}
      onUnitChange={onUnitChange}
      onUnitCommit={onUnitCommit}
      onDeleteItem={onDeleteItem}
      onOpenArticle={onOpenArticle}
      onAssociateArticle={onAssociateArticle}
      onOpenSupplierComparisonPanel={onOpenSupplierComparisonPanel}
      onOpenSupplierComparisonContextMenu={onOpenSupplierComparisonContextMenu}
      onInsertOuvrage={onInsertOuvrage}
      onConvertLineToSection={onConvertLineToSection}
      onToggleOutlierDismiss={onToggleOutlierDismiss}
      onLineSelectionInteraction={onLineSelectionInteraction}
      onOpenMobileEditor={onOpenMobileEditor}
    />
  );
}, areEstimateEditorRowPropsEqual);

DragHandle.displayName = "DragHandle";
EstimateEditorRow.displayName = "EstimateEditorRow";
