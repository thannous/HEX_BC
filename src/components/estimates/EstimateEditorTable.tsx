"use client";

import { EstimateOuvrageInsertionPicker } from "@/components/estimates/components/estimate-editor-table/EstimateOuvrageInsertionPicker";

import { useEstimateTableTotals } from "@/components/estimates/hooks/useEstimateTableTotals";
import { useEstimateAutomaticKfo } from "@/components/estimates/hooks/useEstimateAutomaticKfo";
import { EstimateAutomaticKfoNotice } from "@/components/estimates/components/EstimateAutomaticKfoNotice";
import { selectedFoPriceOrigin } from "@/lib/estimates/fo-price-origin";

import { useDashboardAssistant } from "@/components/assistant/dock-context";
import dynamic from "next/dynamic";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  SortableContext,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";

import type { SectionTotals } from "@/lib/estimate-calculations";
import {
  EstimateEditorRow,
  getSpreadsheetColumnKeys,
} from "@/components/estimates/components/EstimateEditorRow";
import {
  EstimateSuggestionRow,
  type SuggestionPreview,
} from "@/components/estimates/components/EstimateSuggestionRow";
import { EstimateEditorTableChrome } from "@/components/estimates/components/estimate-editor-table/EstimateEditorTableChrome";
import type { MobileEstimateListRow } from "@/components/estimates/components/estimate-editor-table/MobileEstimateList";
import { EstimateEditorCommandBar } from "@/components/estimates/components/EstimateEditorCommandBar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useToast } from "@/components/feedback/toast-provider";
import { useConfirm } from "@/components/feedback/confirm-provider";
import type { SupplierComparisonAlternative } from "@/components/estimates/SupplierComparisonPanel";
import type { CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";
import { resolveSuggestedKfo } from "@/lib/estimates/bulk-suggest";
import { ESTIMATE_V3_LINE_TO_SECTION_NOTICE, ESTIMATE_V3_SECTION_TO_LINE_NOTICE, resolveEstimateArticleSheetUnit, resolveEstimateRuleUnitPatch, resolveEstimateV3ArticleAssociation, resolveEstimateV3MobileLineMeta } from "@/lib/estimates/v3-editor";
import { useEstimateV3IsActive, useEstimateV3UnitDrafts } from "@/components/estimates/v3/V3LineCells";
import type { EstimateTypeOption } from "@/lib/estimates/type-search";
import type { EstimateOutlierFlagKey } from "@/lib/estimates/outlier-detection";
import type { MultiSelectItemInteraction } from "@/hooks/useMultiSelect";
import { EstimateEditorProvider } from "@/components/estimates/context/EstimateEditorContext";
import {
  EstimateEditorRowActionsProvider,
  type EstimateEditorRowActionsContextValue,
} from "@/components/estimates/context/EstimateEditorRowActionsContext";
import { EstimateSpreadsheetProvider } from "@/components/estimates/context/EstimateSpreadsheetContext";
import {
  useEstimateClipboard,
} from "@/components/estimates/hooks/useEstimateClipboard";
import {
  useEstimateEditorSuggestions,
} from "@/components/estimates/hooks/useEstimateEditorSuggestions";
import {
  useEstimateKeyboardShortcuts,
  type EstimateRowShortcut,
} from "@/components/estimates/hooks/useEstimateKeyboardShortcuts";
import {
  useEstimateSelection,
} from "@/components/estimates/hooks/useEstimateSelection";
import {
  useEstimateDndVirtualization,
  type VirtualizedRow,
} from "@/components/estimates/hooks/useEstimateDndVirtualization";
import {
  useEstimateSectionDialogs,
} from "@/components/estimates/hooks/useEstimateSectionDialogs";
import {
  useEstimateSupplierComparison,
  type SupplierComparisonResult,
} from "@/components/estimates/hooks/useEstimateSupplierComparison";
import {
  useEstimateVisibility,
} from "@/components/estimates/hooks/useEstimateVisibility";
import {
  toGridCellId,
  useGridNavigation,
  type GridNavigationResult,
} from "@/hooks/useGridNavigation";
import { type SpreadsheetNavigationRow } from "@/hooks/useSpreadsheetNavigation";
import {
  useEstimateGridCellActions,
  useEstimateGridClipboardEvents,
} from "@/components/estimates/hooks/useEstimateGridCellActions";
import { GridActiveRow, resolveActiveLineBreadcrumb } from "@/components/estimates/grid/EstimateGridActiveRow";
import {
  extractTrackedSuggestionValuesFromPatch,
  useSuggestionCorrectionTracking,
} from "@/components/estimates/hooks/useSuggestionCorrectionTracking";
import {
  useColumnVisibility,
  type ColumnKey,
} from "@/hooks/useColumnVisibility";
import {
  type EstimateColumnId,
  type EstimateColumnWidths,
  useEstimateColumnWidths,
} from "@/hooks/useEstimateColumnWidths";
import {
  useEstimateColumnOrder,
  DEFAULT_ESTIMATE_COLUMN_ORDER,
  ESTIMATE_V3_ONLY_COLUMN_IDS,
  SPREADSHEET_ESTIMATE_COLUMN_IDS,
} from "@/hooks/useEstimateColumnOrder";
import { EstimateColumnOrderContext } from "@/components/estimates/context/EstimateColumnOrderContext";
import { useEstimateSectionVisibility } from "@/components/estimates/hooks/useEstimateSectionVisibility";
import { useIsMobileViewport } from "@/hooks/useIsTablet";
import { useUiMode } from "@/hooks/useUiMode";
import {
  type EstimateQualityFlagKey,
} from "@/lib/estimate-quality";
import { computeEstimateItemNumbering } from "@/lib/estimates/numbering";
import {
  DEFAULT_MAX_SECTION_DEPTH,
  clampMaxSectionDepth,
  formatAddLineLabelForSectionLevel,
  formatAddSectionLabelForLevel,
} from "@/lib/estimates/hierarchy";
import {
  type TreeConnectorMeta,
} from "@/lib/estimates/tree-connectors";
import { getParentKey } from "@/lib/estimates/editor-item-tree";
import { getEstimateEditorItemClientKey } from "@/lib/estimates/editor-items";
import type { Database } from "@/types/database";
import { resolveApiErrorMessage } from "@/components/estimates/components/estimate-editor-row/shared";

const MobileEstimateList = dynamic(
  () =>
    import(
      "@/components/estimates/components/estimate-editor-table/MobileEstimateList"
    ).then((module) => module.MobileEstimateList),
  { ssr: false }
);
const PastePreviewDialog = dynamic(() =>
  import("@/components/estimates/PastePreviewDialog").then(
    (module) => module.PastePreviewDialog
  )
);
const MobileEstimateLineEditor = dynamic(() =>
  import(
    "@/components/estimates/components/estimate-editor-row/MobileEstimateLineEditor"
  ).then((module) => module.MobileEstimateLineEditor)
);
const EstimateEditorTableSectionDialogs = dynamic(() =>
  import(
    "@/components/estimates/components/estimate-editor-table/EstimateEditorTableSectionDialogs"
  ).then((module) => module.EstimateEditorTableSectionDialogs)
);
const EstimateEditorTableLineContextMenu = dynamic(() =>
  import(
    "@/components/estimates/components/estimate-editor-table/EstimateEditorTableLineContextMenu"
  ).then((module) => module.EstimateEditorTableLineContextMenu)
);
const QuickTemplatePicker = dynamic(() =>
  import("@/components/estimates/editor/QuickTemplatePicker").then(
    (module) => module.QuickTemplatePicker
  )
);
const SupplierComparisonPanel = dynamic(() =>
  import("@/components/estimates/SupplierComparisonPanel").then(
    (module) => module.SupplierComparisonPanel
  )
);
const EstimateArticleSheet = dynamic(
  () => import("@/components/estimates/EstimateArticleSheet").then(
    (module) => module.EstimateArticleSheet
  ),
  // Keep the editor mounted while the panel's chunk loads on the first click.
  { loading: () => null }
);

import {
  type AppliedSuggestionContext,
  type EstimateEditorItemMeta,
  type EstimateEditorItemPatch,
} from "@/lib/estimates/editor-table-types";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import { toFiniteNumber } from "@/lib/estimates/editor-values";
import type {
  EstimateEditorTableProps,
  EstimateSectionDuplicateTarget,
} from "@/hooks/estimate-editor-view-props";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

type DeleteConfirmationState =
  | {
      kind: "item";
      itemId: string;
      message: string;
    }
  | {
      kind: "bulk";
      message: string;
    };
type EstimateCategory = Database["public"]["Tables"]["estimate_categories"]["Row"];
type SupplyType = Database["public"]["Tables"]["supply_types"]["Row"];
type LaborRole = Database["public"]["Tables"]["labor_roles"]["Row"];
type SuggestionRule =
  Database["public"]["Tables"]["estimate_suggestion_rules"]["Row"];

type ItemPatch = EstimateEditorItemPatch;

const DEFAULT_UNITS = ["u", "ml", "m2", "ens"];
const EMPTY_QUALITY_FLAGS: EstimateQualityFlagKey[] = [];
const EMPTY_OUTLIER_FLAGS: EstimateOutlierFlagKey[] = [];
const EMPTY_MOBILE_LIST_ROWS: MobileEstimateListRow[] = [];
const EMPTY_SECTION_DUPLICATE_TARGETS: EstimateSectionDuplicateTarget[] = [];
const EMPTY_HIGHLIGHTED_ITEM_IDS = new Set<string>();

type ConversionReassignedChild = {
  id: string;
  parent_id: string | null;
  position: number;
};

type ConvertEstimateItemResult = {
  item: EstimateItem;
  reassigned_children: ConversionReassignedChild[];
};

function toSupplierComparisonAlternativeKind(value: unknown) {
  switch (value) {
    case "best_price":
    case "most_recent":
    case "preferred_supplier":
    case "selected_current":
      return value;
    default:
      return null;
  }
}

function toSupplierComparisonAlternative(
  source: unknown
): SupplierComparisonAlternative | null {
  const record = asRecord(source);
  if (!record) return null;

  const kind =
    toSupplierComparisonAlternativeKind(record.kind) ??
    toSupplierComparisonAlternativeKind(record.alternative_kind) ??
    "best_price";
  const supplierPriceId =
    toNonEmptyString(record.supplier_price_id) ?? toNonEmptyString(record.supplierPriceId);
  const supplierName =
    toNonEmptyString(record.supplier_name) ?? toNonEmptyString(record.supplierName);
  if (!supplierPriceId || !supplierName) return null;
  const supplierId =
    toNonEmptyString(record.supplier_id) ??
    toNonEmptyString(record.supplierId) ??
    supplierPriceId;

  const adjustedUnitPriceCents = toFiniteNumber(
    record.adjusted_unit_price_cents,
    toFiniteNumber(record.unit_price_cents, 0)
  );
  const currency = toNonEmptyString(record.currency);
  const supplierReference =
    toNonEmptyString(record.supplier_reference) ?? toNonEmptyString(record.supplierReference);
  const updatedAt = toNonEmptyString(record.updated_at) ?? toNonEmptyString(record.updatedAt);
  const catalogueUrl =
    toNonEmptyString(record.catalogue_url) ?? toNonEmptyString(record.catalogueUrl);
  const productDesignation =
    toNonEmptyString(record.product_designation) ??
    toNonEmptyString(record.productDesignation) ??
    toNonEmptyString(record.designation) ??
    null;
  const isStale = record.is_stale === true || record.isStale === true;
  const isSelected = record.is_selected === true || record.isSelected === true;

  return {
    kind,
    supplier_price_id: supplierPriceId,
    supplier_id: supplierId,
    supplier_name: supplierName,
    adjusted_unit_price_cents: adjustedUnitPriceCents,
    adjusted_purchase_unit_price_cents: typeof record.adjusted_purchase_unit_price_cents === "number" &&
      Number.isFinite(record.adjusted_purchase_unit_price_cents) ? record.adjusted_purchase_unit_price_cents : null,
    currency,
    supplier_reference: supplierReference,
    updated_at: updatedAt,
    is_stale: isStale,
    catalogue_url: catalogueUrl,
    product_designation: productDesignation,
    is_selected: isSelected,
    unit: toNonEmptyString(record.unit),
    min_quantity: typeof record.min_quantity === "number" && Number.isFinite(record.min_quantity)
      ? record.min_quantity : null,
    valid_from: toNonEmptyString(record.valid_from),
    valid_to: toNonEmptyString(record.valid_to),
    is_active: typeof record.is_active === "boolean" ? record.is_active : undefined,
    // Raw price and A7 marking: the eligibility check refuses an offer whose price is unknown.
    unit_price_cents: typeof record.unit_price_cents === "number" && Number.isFinite(record.unit_price_cents)
      ? record.unit_price_cents : null,
    zero_price_kind: toNonEmptyString(record.zero_price_kind),
    // Purchase unit conversion (2.9): the eligibility check compares the estimate unit of the offer.
    estimate_unit_code: toNonEmptyString(record.estimate_unit_code),
    estimate_units_per_purchase_unit: typeof record.estimate_units_per_purchase_unit === "number" ||
      typeof record.estimate_units_per_purchase_unit === "string" ? record.estimate_units_per_purchase_unit : null,
    purchase_rounding: toNonEmptyString(record.purchase_rounding),
  };
}

export function parseSupplierComparisonResult(payload: unknown, fallbackItemId: string) {
  const envelopeRecord = asRecord(payload);
  const dataRecord = asRecord(envelopeRecord?.data);
  const directComparisonRecord =
    asRecord(dataRecord?.comparison) ?? asRecord(envelopeRecord?.comparison);
  const comparisonsArray =
    (Array.isArray(dataRecord?.comparisons) ? dataRecord.comparisons : null) ??
    (Array.isArray(envelopeRecord?.comparisons) ? envelopeRecord.comparisons : null);
  const selectedFromArray =
    comparisonsArray
      ?.map((entry) => asRecord(entry))
      .find((entry) => {
        if (!entry) return false;
        const itemId =
          toNonEmptyString(entry.item_id) ?? toNonEmptyString(entry.itemId);
        return itemId === fallbackItemId;
      }) ??
    comparisonsArray?.map((entry) => asRecord(entry)).find(Boolean) ??
    null;
  const comparisonRecord =
    directComparisonRecord ?? selectedFromArray ?? dataRecord ?? envelopeRecord ?? {};
  const alternativesSource = Array.isArray(comparisonRecord.alternatives)
    ? comparisonRecord.alternatives
    : Array.isArray(dataRecord?.alternatives)
      ? dataRecord.alternatives
      : [];

  const alternatives = alternativesSource
    .map((entry) => toSupplierComparisonAlternative(entry))
    .filter((entry): entry is SupplierComparisonAlternative => entry !== null);

  const stalePriceDays = toFiniteNumber(
    dataRecord?.stale_price_days,
    toFiniteNumber(envelopeRecord?.stale_price_days, Number.NaN)
  );

  return {
    stale_price_days:
      Number.isInteger(stalePriceDays) && stalePriceDays > 0 && stalePriceDays <= 3650
        ? stalePriceDays
        : null,
    item_id:
      toNonEmptyString(comparisonRecord.item_id) ??
      toNonEmptyString(comparisonRecord.itemId) ??
      fallbackItemId,
    best_supplier_price_id:
      toNonEmptyString(comparisonRecord.best_supplier_price_id) ??
      toNonEmptyString(comparisonRecord.bestSupplierPriceId),
    selected_supplier_price_id:
      toNonEmptyString(comparisonRecord.selected_supplier_price_id) ??
      toNonEmptyString(comparisonRecord.selectedSupplierPriceId),
    alternatives,
  } satisfies SupplierComparisonResult;
}

function parseConvertEstimateItemResult(payload: unknown) {
  const envelopeRecord = asRecord(payload);
  const dataRecord = asRecord(envelopeRecord?.data) ?? envelopeRecord;
  const itemRecord = asRecord(dataRecord?.item);
  if (!itemRecord) {
    throw new Error("Impossible de convertir l'élément.");
  }

  const reassignedChildrenSource = Array.isArray(dataRecord?.reassigned_children)
    ? dataRecord.reassigned_children
    : [];
  const reassignedChildren = reassignedChildrenSource
    .map((entry) => asRecord(entry))
    .map((entry) => {
      const id = toNonEmptyString(entry?.id);
      const parentIdRaw =
        entry?.parent_id === null ? null : toNonEmptyString(entry?.parent_id);
      const position = toFiniteNumber(entry?.position, Number.NaN);
      if (!id || !Number.isFinite(position) || position < 1) return null;
      return {
        id,
        parent_id: parentIdRaw,
        position: Math.floor(position),
      } satisfies ConversionReassignedChild;
    })
    .filter(
      (entry): entry is ConversionReassignedChild => entry !== null
    );

  return {
    item: itemRecord as unknown as EstimateItem,
    reassigned_children: reassignedChildren,
  } satisfies ConvertEstimateItemResult;
}

async function convertEstimateItemType(
  versionId: string,
  itemId: string,
  itemType: "section" | "line"
): Promise<ConvertEstimateItemResult> {
  const response = await fetch(`/api/estimates/${versionId}/items`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
    },
    cache: "no-store",
    body: JSON.stringify({
      id: itemId,
      item_type: itemType,
    }),
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(
      resolveApiErrorMessage(payload, "Impossible de convertir l'élément.")
    );
  }

  return parseConvertEstimateItemResult(payload);
}

async function fetchSupplierComparisons(
  versionId: string,
  itemId: string,
  signal: AbortSignal
): Promise<SupplierComparisonResult> {
  const response = await fetch(`/api/estimates/${versionId}/supplier-comparisons`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    cache: "no-store",
    signal,
    body: JSON.stringify({
      item_ids: [itemId],
    }),
  });

  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    throw new Error(
      resolveApiErrorMessage(payload, "Impossible de charger la comparaison fournisseurs.")
    );
  }

  return parseSupplierComparisonResult(payload, itemId);
}

function normalizeQuickFilterTerm(value: string) {
  return value.trim().toLowerCase();
}

function getEstimateItemAid(item: EstimateItem) {
  const raw = (item as EstimateItem & { aid?: string | null }).aid;
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : "";
}

function isPendingCreateItem(item: EstimateItem) {
  return (item as EstimateItem & EstimateEditorItemMeta)._pendingCreate === true;
}

function matchesQuickFilter(item: EstimateItem, normalizedTerm: string) {
  if (!normalizedTerm) return true;
  const title = item.title.toLowerCase();
  const aid = getEstimateItemAid(item).toLowerCase();
  return title.includes(normalizedTerm) || aid.includes(normalizedTerm);
}

function filterItemsByQuickFilter(items: EstimateItem[], searchTerm: string) {
  const normalizedTerm = normalizeQuickFilterTerm(searchTerm);
  if (!normalizedTerm) return items;

  const itemById = new Map(items.map((item) => [item.id, item]));
  const childrenByParent = new Map<string, EstimateItem[]>();

  items.forEach((item) => {
    const parentKey = getParentKey(item.parent_id);
    const siblings = childrenByParent.get(parentKey) ?? [];
    siblings.push(item);
    childrenByParent.set(parentKey, siblings);
  });

  const includeIds = new Set<string>();

  const includeAncestors = (itemId: string) => {
    let current = itemById.get(itemId);
    while (current?.parent_id) {
      const parent = itemById.get(current.parent_id);
      if (!parent) return;
      includeIds.add(parent.id);
      current = parent;
    }
  };

  const includeDescendants = (sectionId: string) => {
    const stack = [...(childrenByParent.get(sectionId) ?? [])];
    while (stack.length > 0) {
      const child = stack.pop();
      if (!child) continue;
      if (includeIds.has(child.id)) continue;
      includeIds.add(child.id);
      if (child.item_type === "section") {
        stack.push(...(childrenByParent.get(child.id) ?? []));
      }
    }
  };

  items.forEach((item) => {
    if (!matchesQuickFilter(item, normalizedTerm)) return;
    includeIds.add(item.id);
    includeAncestors(item.id);
    if (item.item_type === "section") {
      includeDescendants(item.id);
    }
  });

  return items.filter((item) => includeIds.has(item.id));
}

export type EstimateTableShortcutScope = {
  withinTable: boolean;
  hasSelectedLines: boolean;
  isPageLevelTarget: boolean;
};

export function resolveEstimateTableShortcutScope(scope: EstimateTableShortcutScope) {
  const canHandleBulkSelectionShortcut =
    scope.hasSelectedLines && (scope.withinTable || scope.isPageLevelTarget);

  return {
    canHandleAnyShortcut: scope.withinTable || canHandleBulkSelectionShortcut,
    canHandleSelectAllShortcut: scope.withinTable,
    canHandleBulkSelectionShortcut,
  };
}

export function resolveEstimateEditorGridStyle(
  visibleColumns: ReadonlySet<ColumnKey>,
  isLaborSplitEnabled: boolean,
  customWidths: Readonly<EstimateColumnWidths> = {},
  order: readonly EstimateColumnId[] = DEFAULT_ESTIMATE_COLUMN_ORDER,
): CSSProperties | undefined {
  const columnIds: EstimateColumnId[] = [];
  const desktopColumns: string[] = [];
  const tabletColumns: string[] = [];
  let desktopMinWidth = 0;
  let tabletMinWidth = 0;

  const pushColumn = (
    columnId: EstimateColumnId,
    desktopWidth: number,
    tabletWidth: number,
    desktopTrack = `${desktopWidth}px`,
    tabletTrack = `${tabletWidth}px`,
  ) => {
    columnIds.push(columnId);
    const customWidth = customWidths[columnId];
    desktopColumns.push(customWidth ? `${customWidth}px` : desktopTrack);
    tabletColumns.push(customWidth ? `${customWidth}px` : tabletTrack);
    desktopMinWidth += customWidth ?? desktopWidth;
    tabletMinWidth += customWidth ?? tabletWidth;
  };

  // Designation, Qte, U, PR. FO — toujours presentes.
  pushColumn("designation", 300, 260, "minmax(300px, 3fr)", "minmax(260px, 3fr)");
  pushColumn("quantity", 64, 58);
  pushColumn("unit", 54, 50);
  pushColumn("supply_price", 88, 80);

  const addOptionalColumn = (
    column: ColumnKey,
    desktopWidth: number,
    tabletWidth: number,
  ) => {
    if (!visibleColumns.has(column)) {
      return;
    }

    pushColumn(column, desktopWidth, tabletWidth);
  };

  const pushFixed = (
    columnId: EstimateColumnId,
    desktopWidth: number,
    tabletWidth: number,
  ) => {
    pushColumn(columnId, desktopWidth, tabletWidth);
  };

  if (isLaborSplitEnabled) {
    // En mode MO eclatee, les colonnes de cout sont FORCEES visibles (cf.
    // `|| isLaborSplitEnabled` dans LineRow), d'ou des largeurs fixes. Ces
    // valeurs reprennent a l'identique celles de `.estimate-table--labor-split`
    // dans globals.css, qui servait jusqu'ici de second regime de mise en page :
    // la fonction retournait `undefined` et laissait le CSS statique decider.
    // Ce second regime empechait toute colonne optionnelle en mode split.
    pushFixed("supply_type", 112, 100); // Type FO
    pushFixed("k_fo", 60, 56); // K FO
    addOptionalColumn("supplier", 180, 160);
    pushFixed("h_mo_majoration", 96, 88); // Majoration MO
    pushFixed("labor_hours_workshop", 72, 68); // h MO atelier
    pushFixed("labor_role_workshop", 104, 96); // Type MO atelier
    pushFixed("k_mo_workshop", 60, 56); // K MO atelier
    pushFixed("labor_hours_site", 72, 68); // h MO chantier
    pushFixed("labor_role_site", 104, 96); // Type MO chantier
    pushFixed("k_mo_site", 60, 56); // K MO chantier
  } else {
    addOptionalColumn("supply_type", 112, 100);
    addOptionalColumn("k_fo", 56, 56);
    addOptionalColumn("supplier", 180, 160);
    pushFixed("labor_hours", 56, 56); // h MO
    addOptionalColumn("h_mo_majoration", 104, 96);
    addOptionalColumn("labor_role", 112, 100);
    addOptionalColumn("k_mo", 56, 56);
  }

  // EST-E15 : sous-detail de prix, place entre la main-d'oeuvre et la vente.
  addOptionalColumn("ds", 100, 94);
  addOptionalColumn("marge", 100, 94);
  addOptionalColumn("marque", 78, 72);

  pushFixed("unit_price", 88, 82); // P.U.
  pushFixed("total_price", 100, 94); // Prix total

  const indices = columnIds.map((id, index) => ({ id, index }))
    .sort((left, right) => order.indexOf(left.id) - order.indexOf(right.id));
  const orderedDesktop = indices.map(({ index }) => desktopColumns[index]);
  const orderedTablet = indices.map(({ index }) => tabletColumns[index]);
  orderedDesktop.push("42px");
  orderedTablet.push("40px");
  desktopMinWidth += 42;
  tabletMinWidth += 40;

  return {
    "--estimate-grid-desktop": orderedDesktop.join(" "),
    "--estimate-grid-tablet": orderedTablet.join(" "),
    "--estimate-desktop-min-width": `${desktopMinWidth}px`,
    "--estimate-tablet-min-width": `${Math.max(tabletMinWidth, 900)}px`,
  } as CSSProperties;
}

const MOBILE_ESSENTIAL_COLUMNS = new Set<ColumnKey>();

export function resolveEstimateViewportColumns(
  visibleColumns: ReadonlySet<ColumnKey>,
  isMobileViewport: boolean
): ReadonlySet<ColumnKey> {
  return isMobileViewport ? MOBILE_ESSENTIAL_COLUMNS : visibleColumns;
}

export function EstimateEditorTable({
  projectId,
  versionId,
  currency = "EUR",
  items,
  categories,
  supplyTypes,
  laborRoles,
  suggestionRules,
  learningState,
  detectedOutlierFlagsByItemId,
  dismissedOutlierFlagsByItemId,
  outlierActionPendingByItemId,
  outlierDetectionMethod,
  outlierThreshold,
  qualityFlagsByItemId,
  qualityCounts,
  qualityFilter,
  actionError = null,
  marginMultiplier,
  discountCents,
  taxRateBp,
  sectionCalculation,
  laborRateById,
  isLaborSplitEnabled = false,
  isReadOnly,
  isViewerMode = false,
  maxSectionDepth,
  onQualityFilterChange,
  onOutlierDetectionMethodChange,
  onOutlierThresholdChange,
  onToggleOutlierDismiss,
  onAddSection,
  onAddLine,
  onDeleteItem,
  sectionDuplicateTargets = EMPTY_SECTION_DUPLICATE_TARGETS,
  onDuplicateSection,
  onDuplicateSectionToVersion,
  onConvertItems,
  onPatchItem,
  onTrackSuggestionCorrections,
  onApplyCellPatches,
  onApplyBulkMajoration,
  onBulkDeleteLines,
  onBulkMoveLines,
  onBulkSetCategory,
  onBulkSetLaborRole,
  onResizeOuvrage,
  onInsertAssembly,
  onInsertTemplate,
  onPasteRows,
  onInsertLineBelow,
  onDuplicateLineBelow,
  onInsertSectionBelow,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  isUndoRedoBusy,
  bulkSuggestionEligibleCount,
  supplierPreselectionEligibleCount,
  onOpenBulkSuggestDialog,
  onOpenSupplierPreselectionDialog,
  onOpenImportFromEstimateDialog,
  onOpenPriceReuseDialog,
  onOpenEstimateStructureDraftDialog,
  onOpenGeneratedOuvrageDialog,
  onReorder,
  onMoveItem,
  scrollToItemId,
  revealScrollTarget = false,
  onScrollToItemHandled,
  virtualization,
  highlightedItemIds = EMPTY_HIGHLIGHTED_ITEM_IDS,
  headerRight,
  ribbonHeaderNode,
  ribbonAlertsNode,
  totalsFooterNode,
  isFinalizationPanelOpen = false,
  onToggleFinalizationPanel,
  onOpenSettings,
  onFlushDraftSave,
}: EstimateEditorTableProps & { onFlushDraftSave?: () => void }) {
  const columnVisibility = useColumnVisibility();
  const columnOrder = useEstimateColumnOrder();
  const {
    widths: customColumnWidths,
    setColumnWidth,
    resetColumnWidth,
    resetColumnWidths,
  } = useEstimateColumnWidths();
  const columnPreset = columnVisibility.preset;
  const setColumnPresetAuto = columnVisibility.setPresetAuto;
  const { mode: uiMode, isSimplified } = useUiMode();
  const isMobileViewport = useIsMobileViewport();
  const [showFullTableOnMobile, setShowFullTableOnMobile] = useState(false);
  const viewportVisibleColumns = useMemo(
    () =>
      resolveEstimateViewportColumns(
        columnVisibility.visibleColumns,
        isMobileViewport && !showFullTableOnMobile
      ),
    [columnVisibility.visibleColumns, isMobileViewport, showFullTableOnMobile]
  );
  const [unitDrafts, setUnitDrafts] = useState<Record<string, string>>({});
  const [supplyTypeDrafts, setSupplyTypeDrafts] = useState<Record<string, string>>({});
  const [isAssemblyPickerOpen, setIsAssemblyPickerOpen] = useState(false);
  const [isQuickTemplatePickerOpen, setIsQuickTemplatePickerOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [mobileEditorItemId, setMobileEditorItemId] = useState<string | null>(null);
  const [isItemConversionPending, setIsItemConversionPending] = useState(false);
  const confirm = useConfirm();
  const toast = useToast();
  const [deleteConfirmation, setDeleteConfirmation] =
    useState<DeleteConfirmationState | null>(null);
  const [isDeletePending, setIsDeletePending] = useState(false);
  const [articleSheet, setArticleSheet] = useState<{
    itemId: string;
    mode: "view" | "associate";
  } | null>(null);
  const tableCardRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const columnResizeCleanupRef = useRef<(() => void) | null>(null);
  const insertionAnchorItemIdRef = useRef<string | null>(null);
  const [assemblyAnchorItemId, setAssemblyAnchorItemId] = useState<string | null>(null);
  const openAssemblyPicker = useCallback((itemId?: string) => {
    if (isReadOnly) return;
    setAssemblyAnchorItemId(itemId ?? insertionAnchorItemIdRef.current);
    setIsAssemblyPickerOpen(true);
  }, [isReadOnly]);
  const gridNavigationRef = useRef<GridNavigationResult | null>(null);
  /** Row ids of the grid's model, for the shortcuts that select a row the grid has not rendered yet. */
  const gridRowIdsRef = useRef<ReadonlySet<string>>(new Set());
  const rowShortcutBusyRef = useRef(false);
  const cellPasteHandlerRef = useRef<((text: string, target: Element) => boolean) | null>(null);
  const getPinnedRowId = useCallback(() => gridNavigationRef.current?.getActiveRowId() ?? null, []);
  const appliedSuggestionContextByItemIdRef = useRef<
    Record<string, AppliedSuggestionContext>
  >({});
  const normalizedSearchTerm = useMemo(
    () => normalizeQuickFilterTerm(searchTerm),
    [searchTerm]
  );
  const itemByClientKey = useMemo(
    () =>
      new Map(
        items.map((item) => [getEstimateEditorItemClientKey(item), item]),
      ),
    [items],
  );
  const resolvedMaxSectionDepth = useMemo(
    () => clampMaxSectionDepth(maxSectionDepth, DEFAULT_MAX_SECTION_DEPTH),
    [maxSectionDepth]
  );
  const quickFilteredItems = useMemo(
    () => filterItemsByQuickFilter(items, searchTerm),
    [items, searchTerm]
  );

  const {
    itemsByParent,
    depthMap,
    itemById,
    bulkMoveDestinations,
    visibleLineIds,
    getSectionTotals,
    getVisibleItems,
    visibleLineIdList,
  } = useEstimateVisibility({
    items: quickFilteredItems,
    reorderItems: items,
    qualityFilter,
    qualityFlagsByItemId,
    marginMultiplier,
    discountCents,
    taxRateBp,
    sectionCalculation,
    laborRateById,
    isLaborSplitEnabled,
  });
  const {
    collapsedSectionIds, needsScrollTargetReveal,
    toggleSectionCollapsed, handleExpandAllSections, handleCollapseAllSections,
  } = useEstimateSectionVisibility({
    items, quickFilteredItems, itemById, getVisibleItems, scrollToItemId, revealScrollTarget,
    qualityFilter, onQualityFilterChange, onSearchChange: setSearchTerm,
  });
  const mobileEditorItem = mobileEditorItemId
    ? items.find(
        (item) => item.id === mobileEditorItemId && item.item_type === "line",
      ) ?? null
    : null;
  const mobileEditorLineIndex = mobileEditorItemId
    ? visibleLineIdList.indexOf(mobileEditorItemId)
    : -1;
  const handleOpenMobileEditor = useCallback(
    (itemId: string) => {
      if (!isMobileViewport) return;
      setMobileEditorItemId(itemId);
    },
    [isMobileViewport],
  );
  const handleGoToPreviousMobileLine = useCallback(() => {
    const previousLineId = visibleLineIdList[mobileEditorLineIndex - 1];
    if (previousLineId) {
      setMobileEditorItemId(previousLineId);
    }
  }, [mobileEditorLineIndex, visibleLineIdList]);
  const handleGoToNextMobileLine = useCallback(() => {
    const nextLineId = visibleLineIdList[mobileEditorLineIndex + 1];
    if (nextLineId) {
      setMobileEditorItemId(nextLineId);
    }
  }, [mobileEditorLineIndex, visibleLineIdList]);

  useEffect(() => {
    if (
      mobileEditorItemId !== null &&
      (!isMobileViewport || mobileEditorItem === null)
    ) {
      setMobileEditorItemId(null);
    }
  }, [isMobileViewport, mobileEditorItem, mobileEditorItemId]);

  const sectionLevelById = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item) => {
      if (item.item_type !== "section") return;
      const depth = depthMap.get(item.id) ?? 0;
      map.set(item.id, depth + 1);
    });
    return map;
  }, [depthMap, items]);

  const getVisibleItemsForRender = useCallback(
    (parentId: string | null) => {
      if (parentId !== null && collapsedSectionIds.has(parentId)) {
        return [] as EstimateItem[];
      }
      return getVisibleItems(parentId);
    },
    [collapsedSectionIds, getVisibleItems]
  );
  const hasVisibleRowsForRender = getVisibleItemsForRender(null).length > 0;
  // Lot 2, sous-lot 2.6 (revue) : une ligne v3 a son unité dans unit_code (copie, association d'article).
  const isV3Grid = useEstimateV3IsActive();
  const kfoRefresh = useEstimateAutomaticKfo({ enabled: isV3Grid, isReadOnly, items, supplyTypes, onPatchItem });
  const dynamicGridStyle = useMemo(
    () =>
      resolveEstimateEditorGridStyle(
        viewportVisibleColumns,
        isLaborSplitEnabled,
        customColumnWidths,
        columnOrder.order,
      ),
    [customColumnWidths, viewportVisibleColumns, isLaborSplitEnabled, columnOrder.order],
  );
  const moveColumnInOrder = columnOrder.moveColumn;
  const handleMoveColumn = useCallback(
    (id: EstimateColumnId, direction: -1 | 1) =>
      moveColumnInOrder(id, direction, isV3Grid ? undefined : ESTIMATE_V3_ONLY_COLUMN_IDS),
    [isV3Grid, moveColumnInOrder],
  );

  const handleColumnResizeStart = useCallback(
    (
      columnId: EstimateColumnId,
      event: ReactPointerEvent<HTMLButtonElement>,
    ) => {
      event.preventDefault();
      columnResizeCleanupRef.current?.();

      const startX = event.clientX;
      const startWidth =
        event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;

      const handlePointerMove = (pointerEvent: PointerEvent) => {
        setColumnWidth(
          columnId,
          startWidth + pointerEvent.clientX - startX,
        );
      };
      const cleanup = () => {
        window.removeEventListener("pointermove", handlePointerMove);
        window.removeEventListener("pointerup", cleanup);
        window.removeEventListener("pointercancel", cleanup);
        columnResizeCleanupRef.current = null;
      };

      columnResizeCleanupRef.current = cleanup;
      window.addEventListener("pointermove", handlePointerMove);
      window.addEventListener("pointerup", cleanup, { once: true });
      window.addEventListener("pointercancel", cleanup, { once: true });
    },
    [setColumnWidth],
  );

  const handleColumnResizeKeyDown = useCallback(
    (
      columnId: EstimateColumnId,
      event: ReactKeyboardEvent<HTMLButtonElement>,
    ) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const currentWidth =
        event.currentTarget.parentElement?.getBoundingClientRect().width ?? 0;
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const step = event.shiftKey ? 24 : 8;
      setColumnWidth(columnId, currentWidth + direction * step);
    },
    [setColumnWidth],
  );

  useEffect(() => () => columnResizeCleanupRef.current?.(), []);

  const hasInitializedPresetRef = useRef(false);
  const previousSimplifiedRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (columnVisibility.hasManualOverride) {
      previousSimplifiedRef.current = isSimplified;
      hasInitializedPresetRef.current = true;
      return;
    }

    const hasPreviousValue = previousSimplifiedRef.current !== null;
    const hasModeChanged = previousSimplifiedRef.current !== isSimplified;

    if (!hasInitializedPresetRef.current) {
      hasInitializedPresetRef.current = true;

      if (isSimplified && columnPreset !== "essential") {
        setColumnPresetAuto("essential");
      }
      if (!isSimplified && columnPreset === "essential") {
        setColumnPresetAuto("standard");
      }
    } else if (hasPreviousValue && hasModeChanged) {
      if (isSimplified && columnPreset !== "essential") {
        setColumnPresetAuto("essential");
      }
      if (!isSimplified && columnPreset === "essential") {
        setColumnPresetAuto("standard");
      }
    }

    previousSimplifiedRef.current = isSimplified;
  }, [columnPreset, columnVisibility.hasManualOverride, isSimplified, setColumnPresetAuto]);

  const superHeaderSpans = useMemo(() => {
    const foStart = 4; // PR.FO is always column 4 (after designation, qty, unit)
    const supplierSpan = viewportVisibleColumns.has("supplier") ? 1 : 0;
    const priceBreakdownSpan =
      (viewportVisibleColumns.has("ds") ? 1 : 0) +
      (viewportVisibleColumns.has("marge") ? 1 : 0) +
      (viewportVisibleColumns.has("marque") ? 1 : 0);
    if (isLaborSplitEnabled) {
      const provisionSpan = isV3Grid ? 1 : 0;
      return {
        foStart,
        foSpan: 3 + supplierSpan + provisionSpan,
        moStart: 7 + supplierSpan + provisionSpan,
        moSpan: 7,
        puStart: 14 + supplierSpan + provisionSpan + priceBreakdownSpan,
      };
    }
    const foSpan =
      1 + supplierSpan +
      (viewportVisibleColumns.has("supply_type") ? 1 : 0) +
      (viewportVisibleColumns.has("k_fo") ? 1 : 0);
    const moStart = foStart + foSpan;
    const moSpan =
      1 +
      (viewportVisibleColumns.has("h_mo_majoration") ? 1 : 0) +
      (viewportVisibleColumns.has("labor_role") ? 1 : 0) +
      (viewportVisibleColumns.has("k_mo") ? 1 : 0);
    const puStart = moStart + moSpan + priceBreakdownSpan;
    return { foStart, foSpan, moStart, moSpan, puStart };
  }, [viewportVisibleColumns, isLaborSplitEnabled, isV3Grid]);

  const hasPendingCreateItems = useMemo(
    () => items.some((item) => isPendingCreateItem(item)),
    [items]
  );
  const canReorder =
    !isReadOnly && qualityFilter === "all_lines" && !hasPendingCreateItems;
  const itemNumberById = useMemo(
    () => computeEstimateItemNumbering(items),
    [items]
  );
  const availableSectionDuplicateTargets = useMemo(
    () =>
      sectionDuplicateTargets.filter((target) => target.versionId !== versionId),
    [sectionDuplicateTargets, versionId]
  );
  const isSuggestionLearningEnabled = learningState?.enabled === true;

  useEffect(() => {
    const lineIds = new Set(
      items.filter((item) => item.item_type === "line").map((item) => item.id)
    );
    const current = appliedSuggestionContextByItemIdRef.current;
    let changed = false;
    const next: Record<string, AppliedSuggestionContext> = {};

    Object.entries(current).forEach(([itemId, context]) => {
      if (!lineIds.has(itemId)) {
        changed = true;
        return;
      }
      next[itemId] = context;
    });

    if (changed) {
      appliedSuggestionContextByItemIdRef.current = next;
    }
  }, [items]);

  const categoryById = useMemo(() => {
    const map = new Map<string, EstimateCategory>();
    categories.forEach((category) => map.set(category.id, category));
    return map;
  }, [categories]);

  const supplyTypeById = useMemo(() => {
    const map = new Map<string, SupplyType>();
    supplyTypes.forEach((supplyType) => map.set(supplyType.id, supplyType));
    return map;
  }, [supplyTypes]);

  const supplyTypeOptions = useMemo<readonly EstimateTypeOption[]>(
    () =>
      supplyTypes.map((type) => ({
        id: type.id,
        code: type.code,
        label: type.name,
      })),
    [supplyTypes]
  );

  const supplyTypeByLowerName = useMemo(() => {
    const map = new Map<string, SupplyType>();
    supplyTypes.forEach((supplyType) => {
      map.set(supplyType.name.toLowerCase(), supplyType);
    });
    return map;
  }, [supplyTypes]);

  const roleById = useMemo(() => {
    const map = new Map<string, LaborRole>();
    laborRoles.forEach((role) => map.set(role.id, role));
    return map;
  }, [laborRoles]);

  // A draft typed while a new line still had its temporary id stays under that id, its client key: the
  // created line takes it back instead of its stored value (the creation answers after a version re-read).
  const mergedUnitDrafts = useMemo(() => {
    const next = { ...unitDrafts };
    items.forEach((item) => {
      if (item.item_type !== "line") return;
      if (next[item.id] === undefined) {
        next[item.id] = unitDrafts[getEstimateEditorItemClientKey(item)] ?? item.description ?? "";
      }
    });
    return next;
  }, [items, unitDrafts]);

  const clipboardUnitDrafts = useEstimateV3UnitDrafts(items, mergedUnitDrafts);

  const mergedSupplyTypeDrafts = useMemo(() => {
    const next = { ...supplyTypeDrafts };
    items.forEach((item) => {
      if (item.item_type !== "line") return;
      if (next[item.id] !== undefined) return;
      next[item.id] = supplyTypeDrafts[getEstimateEditorItemClientKey(item)] ?? (item.supply_type_id
        ? (supplyTypeById.get(item.supply_type_id)?.name ?? "")
        : "");
    });
    return next;
  }, [items, supplyTypeById, supplyTypeDrafts]);

  const {
    feedbackPendingByItemId,
    selectedSuggestionByItemId,
    setSelectedSuggestionByItemId,
    suggestionsByItemId,
    sendSuggestionFeedback,
    dismissSuggestion,
    markSuggestionDismissed,
    applySuggestionDrafts,
  } = useEstimateEditorSuggestions({
    items,
    visibleLineIds,
    isReadOnly,
    suggestionRules,
    learningState,
    categoryById,
    supplyTypeById,
    supplyTypeByLowerName,
    roleById,
    setUnitDrafts,
    setSupplyTypeDrafts,
  });

  const handleUnitDraftChange = useCallback((itemId: string, value: string) => {
    setUnitDrafts((prev) => {
      if (prev[itemId] === value) return prev;
      return { ...prev, [itemId]: value };
    });
  }, []);

  // Without its draft, the unit cell shows the stored value of the line: the one a grid
  // write has just set, and the one an undo puts back.
  const handleUnitDraftDiscard = useCallback((itemId: string, rowId: string) => {
    setUnitDrafts((prev) => {
      if (prev[itemId] === undefined && prev[rowId] === undefined) return prev;
      const next = { ...prev };
      delete next[itemId];
      delete next[rowId];
      return next;
    });
  }, []);

  const { patchItemWithSuggestionTracking, applyCellPatchesWithSuggestionTracking } =
    useSuggestionCorrectionTracking({
      isEnabled: isSuggestionLearningEnabled,
      appliedContextByItemIdRef: appliedSuggestionContextByItemIdRef,
      itemById,
      onPatchItem,
      onApplyCellPatches,
      onTrackSuggestionCorrections,
    });

  const mergedUnitDraftsRef = useRef(mergedUnitDrafts);
  useLayoutEffect(() => {
    mergedUnitDraftsRef.current = mergedUnitDrafts;
  }, [mergedUnitDrafts]);

  const handleUnitCommit = useCallback(
    (itemId: string) => {
      if (isReadOnly) return;
      const value = (mergedUnitDraftsRef.current[itemId] ?? "").trim();
      patchItemWithSuggestionTracking(
        itemId,
        { description: value || null },
        { persist: true }
      );
    },
    [isReadOnly, patchItemWithSuggestionTracking]
  );

  const {
    bulkMajorationPercent,
    setBulkMajorationPercent,
    bulkMoveParentId,
    setBulkMoveParentId,
    bulkCategoryId,
    setBulkCategoryId,
    bulkLaborRoleId,
    setBulkLaborRoleId,
    selectedLineIdList,
    selectedLineCount,
    hasSelectedLines,
    allVisibleSelected,
    isLineSelected,
    selectAllVisibleLines,
    clearLineSelection,
    toggleAllVisibleLines,
    handleLineSelectionInteraction,
    handleApplyBulkMajoration,
    handleBulkDeleteSelection,
    handleApplyBulkMove,
    handleApplyBulkCategory,
    handleApplyBulkLaborRole,
  } = useEstimateSelection({
    visibleLineIdList,
    isReadOnly,
    onApplyBulkMajoration,
    onBulkDeleteLines,
    onBulkMoveLines,
    onBulkSetCategory,
    onBulkSetLaborRole,
  });

  const requestBulkDeleteSelection = useCallback(async () => {
    if (selectedLineCount === 0) return;
    setDeleteConfirmation({
      kind: "bulk",
      message:
        selectedLineCount > 1
          ? `Supprimer les ${selectedLineCount} lignes sélectionnées ?`
          : "Supprimer la ligne sélectionnée ?",
    });
  }, [selectedLineCount]);

  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const itemByIdRef = useRef(itemById);
  useLayoutEffect(() => {
    itemByIdRef.current = itemById;
  }, [itemById]);

  const selectedLineIdListRef = useRef(selectedLineIdList);
  useLayoutEffect(() => {
    selectedLineIdListRef.current = selectedLineIdList;
  }, [selectedLineIdList]);

  const isItemConversionPendingRef = useRef(isItemConversionPending);
  useLayoutEffect(() => {
    isItemConversionPendingRef.current = isItemConversionPending;
  }, [isItemConversionPending]);

  const handleLineSelectionInteractionRef = useRef(handleLineSelectionInteraction);
  useLayoutEffect(() => {
    handleLineSelectionInteractionRef.current = handleLineSelectionInteraction;
  }, [handleLineSelectionInteraction]);

  const stableHandleLineSelectionInteraction = useCallback(
    (interaction: MultiSelectItemInteraction) => {
      handleLineSelectionInteractionRef.current(interaction);
    },
    []
  );

  const requestDeleteItem = useCallback((itemId: string) => {
    const currentItems = itemsRef.current;
    const item = currentItems.find((candidate) => candidate.id === itemId);
    if (!item) return;

    const childrenByParentId = new Map<string, EstimateItem[]>();
    currentItems.forEach((candidate) => {
      if (!candidate.parent_id) return;
      const children = childrenByParentId.get(candidate.parent_id) ?? [];
      children.push(candidate);
      childrenByParentId.set(candidate.parent_id, children);
    });

    let impactedCount = 0;
    const pendingIds = [itemId];
    const visitedIds = new Set<string>();
    while (pendingIds.length > 0) {
      const currentId = pendingIds.pop();
      if (!currentId || visitedIds.has(currentId)) continue;
      visitedIds.add(currentId);
      impactedCount += 1;
      (childrenByParentId.get(currentId) ?? []).forEach((child) => {
        pendingIds.push(child.id);
      });
    }

    const title = item.title.trim() || (item.item_type === "section" ? "Sans titre" : "Nouvelle ligne");
    const message =
      item.item_type === "section"
        ? impactedCount > 1
          ? `Supprimer la section « ${title} » et ses ${impactedCount - 1} élément${impactedCount - 1 > 1 ? "s" : ""} ?`
          : `Supprimer la section « ${title} » ?`
        : `Supprimer la ligne « ${title} » ?`;

    setDeleteConfirmation({ kind: "item", itemId, message });
  }, []);

  const confirmDelete = useCallback(async () => {
    if (!deleteConfirmation || isDeletePending) return;

    setIsDeletePending(true);
    try {
      if (deleteConfirmation.kind === "item") {
        await Promise.resolve(onDeleteItem(deleteConfirmation.itemId));
      } else {
        await handleBulkDeleteSelection();
      }
      setDeleteConfirmation(null);
    } finally {
      setIsDeletePending(false);
    }
  }, [deleteConfirmation, handleBulkDeleteSelection, isDeletePending, onDeleteItem]);

  const {
    isPastePreviewOpen,
    detectedClipboardFormatForDialog,
    pasteMappingEntries,
    pasteDialogRows,
    pasteErrors,
    pasteLaborRoleField,
    handlePasteLaborRoleChange,
    handlePasteMappingChange,
    handleTogglePasteRow,
    handleConfirmPastePreview,
    closePastePreview,
    copySelectedRowsToClipboard,
  } = useEstimateClipboard({
    isReadOnly,
    tableCardRef,
    insertionAnchorItemIdRef,
    items,
    selectedLineIdList,
    hasSelectedLines,
    mergedUnitDrafts: clipboardUnitDrafts,
    supplyTypeById,
    v3LaborRoles: isV3Grid ? laborRoles : null,
    onPasteRows,
    cellPasteHandlerRef,
  });

  const handleTableBodyMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!hasSelectedLines) return;
      const target = event.target as HTMLElement;
      // Un menu ouvert depuis une ligne est en portail : son clic remonte ici par React et vidait la sélection avant l'action.
      if (!event.currentTarget.contains(target)) return;
      if (target.closest(".estimate-row")) return;
      clearLineSelection();
    },
    [clearLineSelection, hasSelectedLines]
  );

  const {
    supplierComparisonMenu,
    closeSupplierComparisonContextMenu,
    handleOpenSupplierComparisonContextMenu,
    openSupplierComparisonPanel,
    handleCloseSupplierComparisonPanel,
    activeSupplierComparisonItem,
    activeSupplierComparisonUnit,
    activeSupplierComparison,
    supplierComparisonByItemId,
    bestSupplierPriceIdByItemId,
    isSupplierComparisonLoading,
    supplierComparisonError,
    handleSelectSupplierComparisonAlternative,
  } = useEstimateSupplierComparison({
    versionId,
    estimateCurrency: currency,
    itemById,
    isReadOnly,
    fetchSupplierComparison: fetchSupplierComparisons,
    onPatchItemWithSuggestionTracking: patchItemWithSuggestionTracking,
  });

  const activeArticleItem = articleSheet
    ? itemById.get(articleSheet.itemId) ?? null
    : null;

  const openArticleSheet = useCallback(
    (itemId: string, mode: "view" | "associate") => {
      const item = itemByIdRef.current.get(itemId);
      if (!item || item.item_type !== "line") return;
      if (mode === "view" && !item.product_id) return;
      if (mode === "associate" && isReadOnly) return;
      setArticleSheet({ itemId, mode });
      closeSupplierComparisonContextMenu();
    },
    [closeSupplierComparisonContextMenu, isReadOnly]
  );

  const handleOpenArticle = useCallback(
    (itemId: string) => openArticleSheet(itemId, "view"),
    [openArticleSheet]
  );

  const handleAssociateArticleSheet = useCallback(
    (itemId: string) => openArticleSheet(itemId, "associate"),
    [openArticleSheet]
  );

  const handleAssociateArticle = useCallback(
    (suggestion: CataloguePriceSuggestion) => {
      if (!articleSheet || isReadOnly) return;
      if (isV3Grid) {
        // v3 (F26-26) : offre jugée dans unit_code, description jamais écrite ; refus nommé dans la fiche.
        const v3 = resolveEstimateV3ArticleAssociation(suggestion, itemById.get(articleSheet.itemId)?.unit_code);
        if (v3.ok) { patchItemWithSuggestionTracking(articleSheet.itemId, { ...v3.patch, fo_price_origin: selectedFoPriceOrigin(suggestion) }, { persist: true }); setArticleSheet(null); }
        return;
      }
      const designation = suggestion.product_designation.trim();
      const lineUnit = (mergedUnitDrafts[articleSheet.itemId] ?? "").trim();
      // 2.9: a converted offer keeps a line in bars at the bar price; any other line takes the
      // estimate unit of the offer and its converted price.
      const linePrice = alternativePriceForLineUnit(suggestion, lineUnit);
      const unit = linePrice.unit?.trim() || lineUnit;
      // The associated item becomes the source of truth, including after undo.
      setUnitDrafts((previous) => {
        if (!(articleSheet.itemId in previous)) return previous;
        const next = { ...previous };
        delete next[articleSheet.itemId];
        return next;
      });
      patchItemWithSuggestionTracking(
        articleSheet.itemId,
        {
          product_id: suggestion.product_id,
          title: designation || "Nouvelle ligne",
          description: unit || null,
          unit_price_ht_cents: linePrice.priceCents,
          selected_supplier_price_id: suggestion.supplier_price_id,
        },
        { persist: true }
      );
      setArticleSheet(null);
    },
    [articleSheet, isReadOnly, isV3Grid, itemById, mergedUnitDrafts, patchItemWithSuggestionTracking]
  );

  const handleDetachArticle = useCallback(() => {
    if (!articleSheet || isReadOnly) return;
    patchItemWithSuggestionTracking(
      articleSheet.itemId,
      { product_id: null },
      { persist: true }
    );
    setArticleSheet(null);
  }, [articleSheet, isReadOnly, patchItemWithSuggestionTracking]);

  useEffect(() => {
    if (!articleSheet) return;
    const item = itemById.get(articleSheet.itemId);
    if (!item || item.item_type !== "line") setArticleSheet(null);
  }, [articleSheet, itemById]);

  const {
    sectionContextMenu,
    closeSectionContextMenu,
    handleOpenSectionContextMenu,
    handleDuplicateSectionInPlace,
    handleOpenDuplicateSectionDialog,
    closeDuplicateSectionDialog,
    handleConfirmDuplicateSectionToVersion,
    duplicateSectionDialogSectionId,
    duplicateSectionTargetVersionId,
    setDuplicateSectionTargetVersionId,
    isDuplicateSectionPending,
    handleOpenSaveAsAssemblyDialog,
    closeSaveAsAssemblyDialog,
    handleConfirmSaveAsAssembly,
    saveAsAssemblyDialogSectionId,
    saveAsAssemblyName,
    setSaveAsAssemblyName,
    saveAsAssemblyNameInputRef,
    isSaveAsAssemblyPending,
  } = useEstimateSectionDialogs({
    isReadOnly,
    itemById,
    itemsByParent,
    availableSectionDuplicateTargets,
    onDuplicateSection,
    onDuplicateSectionToVersion,
  });

  const applyItemConversionResultLocally = useCallback(
    (result: ConvertEstimateItemResult) => {
      onPatchItem(result.item.id, result.item as unknown as ItemPatch, {
        persist: false,
      });
      result.reassigned_children.forEach((child) => {
        onPatchItem(
          child.id,
          {
            parent_id: child.parent_id,
            position: child.position,
          } as unknown as ItemPatch,
          { persist: false }
        );
      });
    },
    [onPatchItem]
  );

  // v3 : tous les éléments en un seul lot (lot 3.2, entrée 1), `false` sur un refus que le contrôleur signale ; v1/v2 : un par un.
  const convertItemsInPlace = useCallback(
    async (itemIds: readonly string[], target: "section" | "line") => {
      if (onConvertItems) return onConvertItems(itemIds, target);
      for (const itemId of itemIds) applyItemConversionResultLocally(await convertEstimateItemType(versionId, itemId, target));
      return true;
    },
    [applyItemConversionResultLocally, onConvertItems, versionId]
  );

  const handleConvertLineToSection = useCallback(
    async (lineId: string) => {
      if (isReadOnly || isItemConversionPendingRef.current) return;

      const currentItemById = itemByIdRef.current;
      const item = currentItemById.get(lineId);
      if (!item || item.item_type !== "line") return;

      const currentSelectedIds = selectedLineIdListRef.current;
      const targetLineIds =
        currentSelectedIds.length > 1 && currentSelectedIds.includes(lineId)
          ? currentSelectedIds.filter((candidateId) => {
              const candidate = currentItemById.get(candidateId);
              return candidate?.item_type === "line";
            })
          : [lineId];
      if (targetLineIds.length === 0) return;

      const confirmed = await confirm({
        title:
          targetLineIds.length > 1
            ? `Convertir ${targetLineIds.length} lignes sélectionnées en sections ?`
            : "Convertir cette ligne en section ?",
        ...(onConvertItems ? { description: ESTIMATE_V3_LINE_TO_SECTION_NOTICE } : {}),
        confirmLabel: "Convertir",
      });
      if (!confirmed) return;

      closeSupplierComparisonContextMenu();
      setIsItemConversionPending(true);
      try {
        if (!(await convertItemsInPlace(targetLineIds, "section"))) return;
        if (targetLineIds.length > 1) {
          clearLineSelection();
        }
      } catch (error) {
        toast.error({
          title: "Conversion impossible",
          description: error instanceof Error ? error.message : "Impossible de convertir la ligne.",
        });
      } finally {
        setIsItemConversionPending(false);
      }
    },
    [
      clearLineSelection,
      closeSupplierComparisonContextMenu,
      confirm,
      convertItemsInPlace,
      isReadOnly,
      onConvertItems,
      toast,
    ]
  );

  const handleConvertSectionToLine = useCallback(
    async (sectionId: string) => {
      if (isReadOnly || isItemConversionPending) return;

      const item = itemById.get(sectionId);
      if (!item || item.item_type !== "section") return;

      const directChildrenCount = (itemsByParent.get(sectionId) ?? []).length;
      if (directChildrenCount > 0) {
        toast.error({
          title: "Conversion impossible",
          description: "La section contient des lignes ou des sous-sections.",
        });
        return;
      }
      const confirmed = await confirm({
        title: "Convertir cette section en ligne ?",
        ...(onConvertItems ? { description: ESTIMATE_V3_SECTION_TO_LINE_NOTICE } : {}),
        confirmLabel: "Convertir",
      });
      if (!confirmed) return;

      closeSectionContextMenu();
      setIsItemConversionPending(true);
      try {
        await convertItemsInPlace([sectionId], "line");
      } catch (error) {
        toast.error({
          title: "Conversion impossible",
          description: error instanceof Error ? error.message : "Impossible de convertir la section.",
        });
      } finally {
        setIsItemConversionPending(false);
      }
    },
    [
      closeSectionContextMenu,
      confirm,
      convertItemsInPlace,
      isItemConversionPending,
      isReadOnly,
      itemById,
      itemsByParent,
      onConvertItems,
      toast,
    ]
  );

  // The created or moved row keeps the keyboard: its cell is selected once the grid mounts it.
  const selectRowCell = useCallback((rowId: string, columnKey: string, edit: boolean) => {
    let frames = 0;
    const attempt = () => {
      const navigation = gridNavigationRef.current;
      const cell = { rowId, columnKey };
      const mounted = tableCardRef.current?.querySelector(`[data-cell-id="${CSS.escape(toGridCellId(cell))}"]`);
      if (navigation && mounted) {
        // Selecting first scrolls the row into view; the editor itself focuses without scrolling.
        navigation.selectCell(cell);
        if (edit) navigation.startEditing(cell, "replace");
        return;
      }
      frames += 1;
      // A virtualized grid renders the row once it is asked for it: selecting it scrolls to it.
      if (navigation && gridRowIdsRef.current.has(rowId) && frames > 2) {
        navigation.selectCell(cell);
        return;
      }
      if (frames < 60) {
        window.requestAnimationFrame(attempt);
        return;
      }
      // Not shown (collapsed section): typing must not overwrite the cell the shortcut left.
      const active = document.activeElement;
      if (active instanceof HTMLElement && tableCardRef.current?.contains(active)) active.blur();
    };
    window.requestAnimationFrame(attempt);
  }, []);

  const handleRowShortcut = useCallback(
    async (action: EstimateRowShortcut) => {
      // One row shortcut at a time: a second insertion would place its rows from positions the first is changing.
      if (isReadOnly || rowShortcutBusyRef.current) return;
      // The active cell's row; else the only checked line.
      const anchorId = insertionAnchorItemIdRef.current
        ?? (selectedLineIdList.length === 1 ? selectedLineIdList[0] : null);
      const anchorItem = anchorId ? items.find((item) => item.id === anchorId) : undefined;
      if (anchorItem && isPendingCreateItem(anchorItem)) {
        toast.error({
          title: "Ligne en cours d’enregistrement",
          description: "Attendez sa confirmation avant d’ajouter, de dupliquer ou de déplacer à partir d’elle.",
        });
        return;
      }
      if (action === "moveUp" || action === "moveDown") {
        const anchor = anchorId ? items.find((item) => item.id === anchorId) : undefined;
        if (!anchor) return;
        if (!canReorder) {
          toast.error({
            title: "Déplacement indisponible",
            description: "Affichez toutes les lignes et attendez la fin des enregistrements pour déplacer une ligne.",
          });
          return;
        }
        const parentId = anchor.parent_id ?? null;
        const siblingIds = items
          .filter((item) => (item.parent_id ?? null) === parentId)
          .sort((left, right) => left.position - right.position)
          .map((item) => item.id);
        const from = siblingIds.indexOf(anchor.id);
        const to = from + (action === "moveUp" ? -1 : 1);
        if (from < 0 || to < 0 || to >= siblingIds.length) return;
        [siblingIds[from], siblingIds[to]] = [siblingIds[to], siblingIds[from]];
        onReorder(parentId, siblingIds);
        gridNavigationRef.current?.focusActiveCell();
        return;
      }
      const run = action === "insertLine"
        ? onInsertLineBelow
        : action === "duplicateLine"
          ? onDuplicateLineBelow
          : onInsertSectionBelow;
      if (!run) return;
      const activeColumn = gridNavigationRef.current?.getSelection()?.active.columnKey ?? "title";
      rowShortcutBusyRef.current = true;
      try {
        const createdId = (await run(anchorId))?.[0];
        if (!createdId) return;
        if (action === "duplicateLine") selectRowCell(createdId, activeColumn, false);
        else selectRowCell(createdId, "title", true);
      } catch (error) {
        toast.error({
          title: action === "duplicateLine"
            ? "Duplication impossible"
            : action === "insertSection" ? "Section non ajoutée" : "Ligne non ajoutée",
          description: error instanceof Error ? error.message : "Réessayez.",
        });
      } finally {
        rowShortcutBusyRef.current = false;
      }
    },
    [
      canReorder,
      isReadOnly,
      items,
      onDuplicateLineBelow,
      onInsertLineBelow,
      onInsertSectionBelow,
      onReorder,
      selectRowCell,
      selectedLineIdList,
      toast,
    ]
  );

  useEstimateKeyboardShortcuts({
    tableCardRef,
    hasSelectedLines,
    visibleLineIdList,
    isReadOnly,
    isUndoRedoBusy,
    canUndo,
    canRedo,
    isSupplierComparisonMenuOpen:
      supplierComparisonMenu !== null ||
      sectionContextMenu !== null ||
      duplicateSectionDialogSectionId !== null ||
      saveAsAssemblyDialogSectionId !== null,
    onResolveShortcutScope: resolveEstimateTableShortcutScope,
    selectAllVisibleLines,
    clearLineSelection,
    onBulkDeleteSelection: requestBulkDeleteSelection,
    onCopySelectedRowsToClipboard: copySelectedRowsToClipboard,
    onUndo,
    onRedo,
    onOpenAssemblyPicker: () => openAssemblyPicker(),
    onRowShortcut: (action) => void handleRowShortcut(action),
  });

  const applySuggestion = useCallback(
    (item: EstimateItem, suggestion: SuggestionPreview) => {
      if (isReadOnly || item.item_type !== "line") return;

      // Sous-lot 2.6b (A15) : v3, unit_code du référentiel sans remplacer une unité choisie ; unité inconnue refusée.
      const unitPatch = resolveEstimateRuleUnitPatch(suggestion.rule.unit, item, isV3Grid);
      if (!unitPatch.ok) { toast.error({ title: "Suggestion non appliquée", description: unitPatch.message }); return; }
      const patch: ItemPatch = { ...unitPatch.patch };
      const explicitSupplyTypeId = toNonEmptyString(
        (suggestion.rule as SuggestionRule & Record<string, unknown>)
          .supply_type_id
      );
      if (explicitSupplyTypeId) {
        patch.supply_type_id = explicitSupplyTypeId;
      }
      if (suggestion.rule.category_id) {
        patch.category_id = suggestion.rule.category_id;
        const category = categoryById.get(suggestion.rule.category_id);
        if (category) {
          if (!explicitSupplyTypeId) {
            const matchedSupplyType = supplyTypeByLowerName.get(
              category.name.toLowerCase()
            );
            if (matchedSupplyType) {
              patch.supply_type_id = matchedSupplyType.id;
            }
          }
        }
      }
      const kfo = resolveSuggestedKfo(suggestion.rule, isV3Grid, item.k_fo_manual === false);
      if (kfo !== null) {
        patch.k_fo = kfo;
        if (isV3Grid) patch.k_fo_manual = true;
      }
      if (suggestion.rule.k_mo !== null) patch.k_mo = suggestion.rule.k_mo;
      if (suggestion.rule.labor_role_id) {
        patch.labor_role_id = suggestion.rule.labor_role_id;
      }

      if (Object.keys(patch).length === 0) return;

      const trackedSuggestionValues = extractTrackedSuggestionValuesFromPatch(patch);
      appliedSuggestionContextByItemIdRef.current[item.id] = {
        ruleId: suggestion.rule.id,
        suggestedValues: trackedSuggestionValues,
        trackedFieldDivergences: {},
      };

      applySuggestionDrafts(item.id, suggestion);
      patchItemWithSuggestionTracking(item.id, patch, { persist: true });
      markSuggestionDismissed(item.id, suggestion.rule.id);
      void sendSuggestionFeedback(item, suggestion, "accept");
    },
    [
      applySuggestionDrafts,
      categoryById,
      isReadOnly,
      markSuggestionDismissed,
      patchItemWithSuggestionTracking,
      sendSuggestionFeedback,
      supplyTypeByLowerName,
      toast, isV3Grid,
    ]
  );

  const renderSuggestionRow = useCallback(
    (item: EstimateItem, suggestions: SuggestionPreview[]) => {
      const isFeedbackPending = feedbackPendingByItemId[item.id] ?? false;
      return (
        <EstimateSuggestionRow
          item={item}
          suggestions={suggestions}
          selectedSuggestionRuleId={selectedSuggestionByItemId[item.id]}
          isReadOnly={isReadOnly}
          isFeedbackPending={isFeedbackPending}
          onSelectSuggestionRule={(itemId, ruleId) =>
            setSelectedSuggestionByItemId((prev) => ({
              ...prev,
              [itemId]: ruleId,
            }))
          }
          onApplySuggestion={applySuggestion}
          onDismissSuggestion={dismissSuggestion}
        />
      );
    },
    [
      applySuggestion,
      dismissSuggestion,
      feedbackPendingByItemId,
      isReadOnly,
      selectedSuggestionByItemId,
      setSelectedSuggestionByItemId,
    ]
  );

  const {
    sensors,
    handleDragEnd,
    flattenedRows,
    virtualScrollRef,
    virtualItems,
    virtualTotalSize,
    measureElement,
    isVirtualized,
    virtualizedSortableIds,
    virtualBodyStyle,
    handleNavigationCellNotMounted,
  } = useEstimateDndVirtualization({
    canReorder,
    maxSectionDepth: resolvedMaxSectionDepth,
    itemsByParent,
    onReorder,
    onMoveItem,
    hasVisibleRows: hasVisibleRowsForRender,
    getVisibleItems: getVisibleItemsForRender,
    depthMap,
    mergedUnitDrafts,
    mergedSupplyTypeDrafts,
    qualityFlagsByItemId,
    suggestionsByItemId,
    virtualization,
    tableCardRef,
    scrollToItemId: needsScrollTargetReveal || (isMobileViewport && !showFullTableOnMobile) ? null : scrollToItemId,
    onScrollToItemHandled,
    getPinnedRowId,
  });

  const hiddenSpreadsheetColumnKeys = useMemo(() => {
    if (isLaborSplitEnabled) {
      return new Set<string>(viewportVisibleColumns.has("supplier") ? [] : ["supplier"]);
    }
    const hidden = new Set<string>();
    // Partiel a dessein : toutes les colonnes ne sont pas des cellules
    // navigables. Le sous-detail de prix (ds / marge / marque) est en lecture
    // seule et ne participe pas a la navigation clavier.
    const columnKeyToSpreadsheetKey: Partial<Record<ColumnKey, string>> = {
      supply_type: "supply_type",
      k_fo: "k_fo",
      supplier: "supplier",
      h_mo_majoration: "h_mo_majoration",
      labor_role: "labor_role",
      k_mo: "k_mo",
    };
    for (const [colKey, ssKey] of Object.entries(columnKeyToSpreadsheetKey)) {
      if (!viewportVisibleColumns.has(colKey as ColumnKey)) {
        hidden.add(ssKey);
      }
    }
    return hidden;
  }, [viewportVisibleColumns, isLaborSplitEnabled]);

  const visibleItemsInOrderForRender = useMemo(() => {
    const ordered: EstimateItem[] = [];
    const walk = (parentId: string | null) => {
      const list = getVisibleItemsForRender(parentId);
      list.forEach((item) => {
        ordered.push(item);
        if (item.item_type === "section") {
          walk(item.id);
        }
      });
    };
    walk(null);
    return ordered;
  }, [getVisibleItemsForRender]);

  const spreadsheetNavigationRows = useMemo(() => {
    if (!hasVisibleRowsForRender) return [] as SpreadsheetNavigationRow[];

    const includeSupplier = viewportVisibleColumns.has("supplier");
    // Les clés suivent l'ordre affiché des colonnes. Un seul tableau par type
    // de ligne, partagé par toutes les lignes : la grille les compare par référence.
    const keysByItemType = new Map<EstimateItem["item_type"], string[]>();
    const keysFor = (itemType: EstimateItem["item_type"]) => {
      let keys = keysByItemType.get(itemType);
      if (!keys) {
        keys = getSpreadsheetColumnKeys(itemType, isLaborSplitEnabled, includeSupplier)
          .filter((key) => !hiddenSpreadsheetColumnKeys.has(key))
          .sort((left, right) => columnOrder.order.indexOf(SPREADSHEET_ESTIMATE_COLUMN_IDS[left])
            - columnOrder.order.indexOf(SPREADSHEET_ESTIMATE_COLUMN_IDS[right]));
        keysByItemType.set(itemType, keys);
      }
      return keys;
    };

    return visibleItemsInOrderForRender.map((item) => ({
      rowId: getEstimateEditorItemClientKey(item),
      columnKeys: keysFor(item.item_type),
    }));
  }, [
    hasVisibleRowsForRender,
    hiddenSpreadsheetColumnKeys,
    viewportVisibleColumns,
    columnOrder.order,
    isLaborSplitEnabled,
    visibleItemsInOrderForRender,
  ]);

  const getGridItem = useCallback(
    (rowId: string) => itemByClientKey.get(rowId),
    [itemByClientKey],
  );
  const reportGridLeftovers = useCallback(
    (message: { title: string; description: string }) => toast.error(message),
    [toast],
  );
  const gridCellActions = useEstimateGridCellActions({
    isReadOnly,
    isV3: isV3Grid,
    currency,
    supplyTypes,
    laborRoles,
    legacyUnitByItemId: mergedUnitDrafts,
    rows: spreadsheetNavigationRows,
    getItem: getGridItem,
    hasSelectedLines,
    onPatchItem: patchItemWithSuggestionTracking,
    onApplyCellPatches: applyCellPatchesWithSuggestionTracking,
    onLegacyUnitDraftChange: handleUnitDraftChange,
    onLegacyUnitDraftDiscard: handleUnitDraftDiscard,
    onLeftovers: reportGridLeftovers,
  });

  // Page précédente / suivante : une hauteur d'écran moins une ligne, comme un tableur.
  const getGridPageSize = useCallback(() => {
    const scroller = virtualScrollRef.current ?? scrollContainerRef.current;
    const row = scroller?.querySelector<HTMLElement>(".estimate-row");
    if (!scroller || !row || row.offsetHeight === 0) return 10;
    return Math.max(1, Math.floor(scroller.clientHeight / row.offsetHeight) - 1);
  }, [virtualScrollRef]);

  const spreadsheetNavigation = useGridNavigation({
    rows: spreadsheetNavigationRows,
    disabled: !hasVisibleRowsForRender || isReadOnly,
    onActiveCellNotMounted: isVirtualized
      ? handleNavigationCellNotMounted
      : undefined,
    getPageSize: getGridPageSize,
    // Des lignes cochées : Maj+clic continue d'étendre la sélection de lignes.
    shouldExtendOnShiftClick: () => !hasSelectedLines,
    onClearSelection: gridCellActions.onClearSelection,
    onFillDown: gridCellActions.onFillDown,
  });

  useLayoutEffect(() => {
    gridNavigationRef.current = spreadsheetNavigation;
  }, [spreadsheetNavigation]);
  useLayoutEffect(() => {
    gridRowIdsRef.current = new Set(spreadsheetNavigationRows.map((row) => row.rowId));
  }, [spreadsheetNavigationRows]);

  useEstimateGridClipboardEvents({
    navigation: spreadsheetNavigation,
    cellActions: gridCellActions,
    tableCardRef,
    cellPasteHandlerRef,
    isReadOnly,
  });

  // La cellule active change sans re-rendre le tableau : l'ancre d'insertion
  // suit le magasin de la grille, et ce qui s'affiche passe par GridActiveRow.
  useEffect(() => {
    const syncInsertionAnchor = () => {
      const activeClientKey = spreadsheetNavigation.getActiveRowId();
      insertionAnchorItemIdRef.current = activeClientKey
        ? (itemByClientKey.get(activeClientKey)?.id ?? null)
        : null;
    };
    syncInsertionAnchor();
    return spreadsheetNavigation.subscribe(syncInsertionAnchor);
  }, [itemByClientKey, spreadsheetNavigation]);

  const reportAssistantSelection = useDashboardAssistant()?.setEstimateSelection;
  useEffect(() => {
    if (!reportAssistantSelection || !versionId) return;
    const selectionPath = window.location.pathname;
    const sync = () => {
      const rowKey = spreadsheetNavigation.getActiveRowId();
      const item = selectedLineIdList.length === 1 ? itemById.get(selectedLineIdList[0])
        : selectedLineIdList.length === 0 && rowKey ? itemByClientKey.get(rowKey) : undefined;
      const lineId = item?.item_type === "line" && visibleLineIds.has(item.id) && !isPendingCreateItem(item)
        ? item.id : null;
      reportAssistantSelection({ pathname: selectionPath, versionId, lineId });
    };
    sync();
    return spreadsheetNavigation.subscribe(sync);
  }, [reportAssistantSelection, versionId, spreadsheetNavigation, selectedLineIdList, itemById, itemByClientKey, visibleLineIds]);
  useEffect(() => {
    if (!reportAssistantSelection || !versionId) return;
    const pathname = window.location.pathname;
    return () => reportAssistantSelection({ pathname, versionId, lineId: null });
  }, [reportAssistantSelection, versionId]);

  const openSectionContextMenuForRow = useCallback(
    (sectionId: string, position: { x: number; y: number }) => {
      if (isViewerMode) return;
      handleOpenSectionContextMenu(sectionId, position);
    },
    [handleOpenSectionContextMenu, isViewerMode]
  );

  const onFlushDraftSaveRef = useRef(onFlushDraftSave);
  useLayoutEffect(() => {
    onFlushDraftSaveRef.current = onFlushDraftSave;
  }, [onFlushDraftSave]);
  const hasFlushDraftSave = Boolean(onFlushDraftSave);
  const stableFlushDraftSave = useMemo(
    () => (hasFlushDraftSave ? () => onFlushDraftSaveRef.current?.() : undefined),
    [hasFlushDraftSave]
  );

  const rowActionsContextValue = useMemo<EstimateEditorRowActionsContextValue>(
    () => ({
      onInsertOuvrage: openAssemblyPicker,
      onResizeOuvrage,
      onDeleteItem: requestDeleteItem,
      onOpenArticle: handleOpenArticle,
      onAssociateArticle: handleAssociateArticleSheet,
      onOpenSupplierComparisonPanel: openSupplierComparisonPanel,
      onOpenSupplierComparisonContextMenu: handleOpenSupplierComparisonContextMenu,
      onOpenSectionContextMenu: openSectionContextMenuForRow,
      onPatchItem: patchItemWithSuggestionTracking,
      onUnitChange: handleUnitDraftChange,
      onUnitCommit: handleUnitCommit,
      onAddLine,
      onAddSection,
      onConvertLineToSection: handleConvertLineToSection,
      onToggleOutlierDismiss,
      onLineSelectionInteraction: stableHandleLineSelectionInteraction,
      onFlushDraftSave: stableFlushDraftSave,
    }),
    [
      openAssemblyPicker,
      onResizeOuvrage,
      handleAssociateArticleSheet,
      handleConvertLineToSection,
      handleOpenArticle,
      handleOpenSupplierComparisonContextMenu,
      handleUnitCommit,
      handleUnitDraftChange,
      onAddLine,
      onAddSection,
      requestDeleteItem,
      onToggleOutlierDismiss,
      openSectionContextMenuForRow,
      openSupplierComparisonPanel,
      patchItemWithSuggestionTracking,
      stableFlushDraftSave,
      stableHandleLineSelectionInteraction,
    ]
  );

  const renderSortableRow = useCallback(
    (
      item: EstimateItem,
      depth: number,
      unitValue: string,
      supplyTypeValue: string,
      qualityFlags: EstimateQualityFlagKey[],
      sectionTotals: SectionTotals | null,
      treeConnectorMeta?: TreeConnectorMeta
    ) => {
      const bestSupplierPriceId = bestSupplierPriceIdByItemId[item.id] ?? null;
      const hasSupplierComparisonMismatch =
        bestSupplierPriceId !== null &&
        (item.selected_supplier_price_id ?? null) !== bestSupplierPriceId;
      const sectionLevel =
        item.item_type === "section"
          ? (sectionLevelById.get(item.id) ?? depth + 1)
          : null;
      const canAddSection =
        item.item_type === "section" &&
        sectionLevel !== null &&
        sectionLevel < resolvedMaxSectionDepth;
      const canAddLine =
        item.item_type === "section" &&
        sectionLevel !== null &&
        sectionLevel <= resolvedMaxSectionDepth;
      const addSectionLabel =
        item.item_type === "section" && sectionLevel !== null
          ? formatAddSectionLabelForLevel(sectionLevel + 1)
          : "+ Section";
      const addLineLabel =
        item.item_type === "section" && sectionLevel !== null
          ? formatAddLineLabelForSectionLevel(sectionLevel)
          : "+ Ligne";

      return (
        <EstimateEditorRow
          projectId={projectId}
          versionId={versionId}
          estimateCurrency={currency}
          item={item}
          itemNumber={itemNumberById[item.id] ?? null}
          depth={depth}
          unitValue={unitValue}
          supplyTypeValue={supplyTypeValue}
          qualityFlags={qualityFlags}
          detectedOutlierFlags={detectedOutlierFlagsByItemId[item.id] ?? EMPTY_OUTLIER_FLAGS}
          dismissedOutlierFlags={dismissedOutlierFlagsByItemId[item.id] ?? EMPTY_OUTLIER_FLAGS}
          supplyTypeById={supplyTypeById}
          supplyTypeOptions={supplyTypeOptions}
          laborRoles={laborRoles}
          isLineSelected={item.item_type === "line" && isLineSelected(item.id)}
          hasSupplierComparisonMismatch={hasSupplierComparisonMismatch}
          supplierComparison={supplierComparisonByItemId[item.id]}
          sectionTotals={sectionTotals}
          isDragDisabled={!canReorder || isPendingCreateItem(item)}
          isOutlierActionPending={Boolean(outlierActionPendingByItemId[item.id])}
          isReadOnly={isReadOnly}
          hideEditingActions={isViewerMode}
          isLaborSplitEnabled={isLaborSplitEnabled}
          isPendingCreate={isPendingCreateItem(item)}
          visibleColumns={viewportVisibleColumns}
          isHighlighted={highlightedItemIds.has(item.id)}
          isSearchMatch={
            normalizedSearchTerm.length > 0 &&
            item.item_type === "line" &&
            matchesQuickFilter(item, normalizedSearchTerm)
          }
          treeConnectorMeta={treeConnectorMeta}
          sectionLevel={sectionLevel}
          canAddLine={canAddLine}
          canAddSection={canAddSection}
          addLineLabel={addLineLabel}
          addSectionLabel={addSectionLabel}
          isSectionCollapsed={collapsedSectionIds.has(item.id)}
          onToggleSectionCollapsed={toggleSectionCollapsed}
          onOpenMobileEditor={
            isMobileViewport && item.item_type === "line"
              ? handleOpenMobileEditor
              : undefined
          }
        />
      );
    },
    [
      bestSupplierPriceIdByItemId,
      supplierComparisonByItemId,
      canReorder,
      viewportVisibleColumns,
      detectedOutlierFlagsByItemId,
      dismissedOutlierFlagsByItemId,
      highlightedItemIds,
      itemNumberById,
      isLaborSplitEnabled,
      isViewerMode,
      isLineSelected,
      isReadOnly,
      laborRoles,
      outlierActionPendingByItemId,
      normalizedSearchTerm,
      supplyTypeById,
      supplyTypeOptions,
      currency,
      versionId,
      projectId,
      sectionLevelById,
      resolvedMaxSectionDepth,
      collapsedSectionIds,
      toggleSectionCollapsed,
      handleOpenMobileEditor,
      isMobileViewport,
    ]
  );

  const renderVirtualRow = useCallback(
    (row: VirtualizedRow) => {
      if (row.kind === "suggestion") {
        return renderSuggestionRow(row.item, row.suggestions);
      }
      return renderSortableRow(
        row.item,
        row.depth,
        row.unitValue,
        row.supplyTypeValue,
        row.qualityFlags,
        row.item.item_type === "section" ? getSectionTotals(row.item.id) : null,
        row.treeConnectorMeta
      );
    },
    [getSectionTotals, renderSortableRow, renderSuggestionRow]
  );

  const listSortableIdsCacheRef = useRef<Map<string, string[]>>(new Map());
  const getStableListSortableIds = (
    parentId: string | null,
    list: EstimateItem[]
  ) => {
    const cacheKey = getParentKey(parentId);
    const previous = listSortableIdsCacheRef.current.get(cacheKey);
    if (
      previous &&
      previous.length === list.length &&
      list.every((item, index) => previous[index] === item.id)
    ) {
      return previous;
    }
    const next = list.map((item) => item.id);
    listSortableIdsCacheRef.current.set(cacheKey, next);
    return next;
  };

  function renderList(
    parentId: string | null,
    ancestorLastChildFlags: boolean[] = []
  ) {
    const list = getVisibleItemsForRender(parentId);
    if (list.length === 0) return null;

    return (
      <div className="estimate-group">
        <SortableContext
          items={getStableListSortableIds(parentId, list)}
          strategy={verticalListSortingStrategy}
        >
          {list.map((item, index) => {
            const isLast = index === list.length - 1;
            const suggestions = suggestionsByItemId.get(item.id);
            const rowDepth = depthMap.get(item.id) ?? ancestorLastChildFlags.length;
            const hasVisibleChildren =
              item.item_type === "section" &&
              getVisibleItemsForRender(item.id).length > 0;
            const treeConnectorMeta: TreeConnectorMeta = {
              depth: rowDepth,
              isLastChild: isLast,
              ancestorLastChildFlags,
              hasVisibleChildren,
            };
            return (
              <Fragment key={getEstimateEditorItemClientKey(item)}>
                {renderSortableRow(
                  item,
                  rowDepth,
                  mergedUnitDrafts[item.id] ?? "",
                  mergedSupplyTypeDrafts[item.id] ?? "",
                  qualityFlagsByItemId[item.id] ?? EMPTY_QUALITY_FLAGS,
                  item.item_type === "section"
                    ? getSectionTotals(item.id)
                    : null,
                  treeConnectorMeta
                )}
                {suggestions ? renderSuggestionRow(item, suggestions) : null}
                {item.item_type === "section"
                  ? renderList(item.id, [...ancestorLastChildFlags, isLast])
                  : null}
              </Fragment>
            );
          })}
        </SortableContext>
      </div>
    );
  }

  const estimateEditorContextValue = useMemo(
    () => ({
      state: {
        visibleLineIdList,
        selectedLineIdList,
        selectedLineCount,
        hasSelectedLines,
        allVisibleSelected,
        bulkMajorationPercent,
        bulkMoveParentId,
        bulkCategoryId,
        bulkLaborRoleId,
      },
      actions: {
        setBulkMajorationPercent,
        setBulkMoveParentId,
        setBulkCategoryId,
        setBulkLaborRoleId,
        toggleAllVisibleLines,
        clearLineSelection,
      },
      meta: {
        hasVisibleRows: hasVisibleRowsForRender,
        isReadOnly,
      },
    }),
    [
      allVisibleSelected,
      bulkCategoryId,
      bulkLaborRoleId,
      bulkMajorationPercent,
      bulkMoveParentId,
      clearLineSelection,
      hasSelectedLines,
      hasVisibleRowsForRender,
      isReadOnly,
      selectedLineCount,
      selectedLineIdList,
      setBulkCategoryId,
      setBulkLaborRoleId,
      setBulkMajorationPercent,
      setBulkMoveParentId,
      toggleAllVisibleLines,
      visibleLineIdList,
    ]
  );

  const { grandTotals, versionSaleSplit } = useEstimateTableTotals({
    items, itemsByParent, getSectionTotals, marginMultiplier, discountCents,
    taxRateBp, laborRateById, isLaborSplitEnabled, sectionCalculation,
  });

  const mobileListRows = useMemo<MobileEstimateListRow[]>(
    () => {
      if (!isMobileViewport) {
        return EMPTY_MOBILE_LIST_ROWS;
      }
      return visibleItemsInOrderForRender.map((item) => {
        const depth = depthMap.get(item.id) ?? 0;
        const sectionLevel =
          item.item_type === "section"
            ? (sectionLevelById.get(item.id) ?? depth + 1)
            : null;

        return {
          item,
          depth,
          itemNumber: itemNumberById[item.id] ?? null,
          ...(isV3Grid ? resolveEstimateV3MobileLineMeta(item) : { unitValue: mergedUnitDrafts[item.id] ?? "" }), // 2.6b : v3
          qualityFlags: qualityFlagsByItemId[item.id] ?? EMPTY_QUALITY_FLAGS,
          sectionTotalCents:
            item.item_type === "section"
              ? (getSectionTotals(item.id)?.totalHtCents ?? 0)
              : null,
          isCollapsed: collapsedSectionIds.has(item.id),
          canAddLine:
            !isPendingCreateItem(item) && sectionLevel !== null && sectionLevel <= resolvedMaxSectionDepth,
          canAddSection:
            !isPendingCreateItem(item) && sectionLevel !== null && sectionLevel < resolvedMaxSectionDepth,
          addLineLabel:
            sectionLevel !== null
              ? formatAddLineLabelForSectionLevel(sectionLevel)
              : "+ Ligne",
          addSectionLabel:
            sectionLevel !== null
              ? formatAddSectionLabelForLevel(sectionLevel + 1)
              : "+ Section",
        };
      });
    },
    [
      collapsedSectionIds,
      depthMap,
      getSectionTotals,
      isMobileViewport,
      isV3Grid,
      itemNumberById,
      mergedUnitDrafts,
      qualityFlagsByItemId,
      resolvedMaxSectionDepth,
      sectionLevelById,
      visibleItemsInOrderForRender,
    ],
  );

  const sectionContextMeta = useMemo(() => {
    if (!sectionContextMenu) return null;
    const section = itemById.get(sectionContextMenu.sectionId);
    if (!section || section.item_type !== "section") {
      return null;
    }
    const sectionLevel = sectionLevelById.get(section.id) ?? 1;
    const hasChildren = (itemsByParent.get(section.id) ?? []).length > 0;
    const canAddSection = !isPendingCreateItem(section) && sectionLevel < resolvedMaxSectionDepth;
    const canAddLine = !isPendingCreateItem(section) && sectionLevel <= resolvedMaxSectionDepth;
    return {
      sectionLevel,
      hasChildren,
      canAddSection,
      canAddLine,
      addSectionLabel: formatAddSectionLabelForLevel(sectionLevel + 1),
      addLineLabel: formatAddLineLabelForSectionLevel(sectionLevel),
    };
  }, [
    itemById,
    itemsByParent,
    resolvedMaxSectionDepth,
    sectionContextMenu,
    sectionLevelById,
  ]);

  useEffect(() => {
    const el = scrollContainerRef.current;
    if (!el) return;

    const updateShadow = () => {
      const hasOverflow = el.scrollWidth > el.clientWidth;
      const atEnd = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
      el.classList.toggle("estimate-table-scroll--has-overflow", hasOverflow && !atEnd);
      el.classList.toggle("estimate-table-scroll--scrolled-end", hasOverflow && atEnd);
    };

    updateShadow();
    el.addEventListener("scroll", updateShadow, { passive: true });
    window.addEventListener("resize", updateShadow, { passive: true } as AddEventListenerOptions);

    return () => {
      el.removeEventListener("scroll", updateShadow);
      window.removeEventListener("resize", updateShadow);
    };
  }, []);

  return (
    <EstimateColumnOrderContext.Provider value={columnOrder.order}>
    <EstimateEditorProvider value={estimateEditorContextValue}>
      <EstimateEditorRowActionsProvider value={rowActionsContextValue}>
        <EstimateSpreadsheetProvider navigation={spreadsheetNavigation}>
          <EstimateEditorTableChrome
            tableCardRef={tableCardRef}
            headerRight={headerRight}
            ribbonHeaderNode={ribbonHeaderNode}
            ribbonAlertsNode={ribbonAlertsNode}
            totalsFooterNode={totalsFooterNode}
            versionSaleSplit={versionSaleSplit}
            tableNoticeNode={
              kfoRefresh && kfoRefresh.staleCount > 0 && !isReadOnly
                ? <EstimateAutomaticKfoNotice refresh={kfoRefresh} isReadOnly={isReadOnly} />
                : null
            }
            mobileListNode={
              isMobileViewport ? (
                <MobileEstimateList
                  rows={mobileListRows}
                  currency={currency}
                  lineCount={visibleLineIdList.length}
                  grandTotalCents={grandTotals.htTotal}
                  isReadOnly={isReadOnly}
                  showFullTable={showFullTableOnMobile}
                  columnPreset={columnVisibility.preset}
                  columnPresetLabels={columnVisibility.presetLabels}
                  onShowFullTableChange={setShowFullTableOnMobile}
                  onColumnPresetChange={columnVisibility.setPreset}
                  onOpenLine={handleOpenMobileEditor}
                  onToggleSection={toggleSectionCollapsed}
                  onExpandAllSections={handleExpandAllSections}
                  onCollapseAllSections={handleCollapseAllSections}
                  onAddLine={onAddLine}
                  onAddSection={onAddSection}
                  rootAddSectionLabel={formatAddSectionLabelForLevel(1)}
                  scrollToItemId={needsScrollTargetReveal ? null : scrollToItemId}
                  onScrollToItemHandled={onScrollToItemHandled}
                />
              ) : undefined
            }
            showFullTableOnMobile={showFullTableOnMobile}
            toolbarNode={
              <EstimateEditorCommandBar
                uiMode={uiMode}
                isViewerMode={isViewerMode}
                qualityCounts={qualityCounts}
                qualityFilter={qualityFilter}
                outlierDetectionMethod={outlierDetectionMethod}
                outlierThreshold={outlierThreshold}
                isUndoRedoBusy={isUndoRedoBusy}
                canUndo={canUndo}
                canRedo={canRedo}
                bulkMoveDestinations={bulkMoveDestinations}
                categories={categories}
                laborRoles={laborRoles}
                bulkSuggestionEligibleCount={bulkSuggestionEligibleCount}
                supplierPreselectionEligibleCount={
                  supplierPreselectionEligibleCount
                }
                onQualityFilterChange={onQualityFilterChange}
                onOutlierDetectionMethodChange={
                  onOutlierDetectionMethodChange
                }
                onOutlierThresholdChange={onOutlierThresholdChange}
                onUndo={onUndo}
                onRedo={onRedo}
                onApplyBulkMajoration={handleApplyBulkMajoration}
                onBulkDeleteSelection={requestBulkDeleteSelection}
                onApplyBulkMove={handleApplyBulkMove}
                onApplyBulkCategory={handleApplyBulkCategory}
                onApplyBulkLaborRole={handleApplyBulkLaborRole}
                onOpenBulkSuggestDialog={onOpenBulkSuggestDialog}
                onOpenSupplierPreselectionDialog={
                  onOpenSupplierPreselectionDialog
                }
                onOpenAssemblyPicker={() => openAssemblyPicker()}
                onOpenImportFromEstimateDialog={onOpenImportFromEstimateDialog}
                onOpenPriceReuseDialog={onOpenPriceReuseDialog}
                onOpenEstimateStructureDraftDialog={
                  onOpenEstimateStructureDraftDialog
                }
                onOpenGeneratedOuvrageDialog={onOpenGeneratedOuvrageDialog}
                onExpandAllSections={handleExpandAllSections}
                onCollapseAllSections={handleCollapseAllSections}
                columnPreset={columnVisibility.preset}
                columnPresetLabels={columnVisibility.presetLabels}
                onColumnPresetChange={columnVisibility.setPreset}
                searchTerm={searchTerm}
                onSearchChange={setSearchTerm}
                columnVisibleColumns={columnVisibility.visibleColumns}
                allAdvancedColumns={columnVisibility.allAdvancedColumns}
                columnLabels={columnVisibility.columnLabels}
                columnOrder={columnOrder.order}
                onMoveColumn={handleMoveColumn}
                onResetColumns={() => {
                  columnVisibility.resetColumns();
                  resetColumnWidths();
                  columnOrder.resetColumnOrder();
                }}
                onToggleColumn={columnVisibility.toggleColumn}
                hiddenAdvancedCount={columnVisibility.hiddenAdvancedCount}
                onToggleAdvancedColumns={columnVisibility.toggleAdvancedColumns}
                isFinalizationPanelOpen={isFinalizationPanelOpen}
                onToggleFinalizationPanel={onToggleFinalizationPanel}
                isLaborSplitEnabled={isLaborSplitEnabled}
                onOpenSettings={onOpenSettings}
                kfoRefresh={kfoRefresh}
                onToggleQuickTemplatePicker={() => {
                  setIsQuickTemplatePickerOpen((prev) => !prev);
                }}
                quickTemplatePickerNode={
                  isQuickTemplatePickerOpen ? (
                    <QuickTemplatePicker
                      isOpen
                      isReadOnly={isReadOnly}
                      onInsert={(templateId) =>
                        onInsertTemplate(templateId, insertionAnchorItemIdRef.current)
                      }
                      onClose={() => setIsQuickTemplatePickerOpen(false)}
                    />
                  ) : null
                }
              />
            }
            activeLineBreadcrumbNode={
              <GridActiveRow navigation={spreadsheetNavigation}>
                {(activeClientKey) => {
                  const breadcrumb = resolveActiveLineBreadcrumb(activeClientKey, itemByClientKey, itemById);
                  return (
                    <div
                      className="mt-2 h-4 truncate text-xs leading-4 text-[var(--slate-500)]"
                      aria-hidden={!breadcrumb}
                      title={breadcrumb ? `Chemin actif: ${breadcrumb}` : undefined}
                    >
                      {breadcrumb ? `Chemin actif: ${breadcrumb}` : null}
                    </div>
                  );
                }}
              </GridActiveRow>
            }
            actionError={actionError ?? null}
            scrollContainerRef={scrollContainerRef}
            isLaborSplitEnabled={isLaborSplitEnabled}
            dynamicGridStyle={dynamicGridStyle}
            onColumnResizeStart={handleColumnResizeStart}
            onColumnResizeKeyDown={handleColumnResizeKeyDown}
            onColumnResizeReset={resetColumnWidth}
            superHeaderSpans={superHeaderSpans}
            visibleColumns={viewportVisibleColumns}
            allVisibleSelected={allVisibleSelected}
            onToggleAllVisibleLines={toggleAllVisibleLines}
            visibleLineIdCount={visibleLineIdList.length}
            items={items}
            hasVisibleRowsForRender={hasVisibleRowsForRender}
            isReadOnly={isReadOnly}
            isViewerMode={isViewerMode}
            onAddRootSection={() => onAddSection(null)}
            rootAddSectionLabel={formatAddSectionLabelForLevel(1)}
            onResetQualityFilter={() => onQualityFilterChange("all_lines")}
            sensors={sensors}
            onDragEnd={handleDragEnd}
            isVirtualized={isVirtualized}
            virtualizedSortableIds={virtualizedSortableIds}
            virtualTotalSize={virtualTotalSize}
            virtualItems={virtualItems}
            flattenedRows={flattenedRows}
            measureElement={measureElement}
            virtualScrollRef={virtualScrollRef}
            virtualBodyStyle={virtualBodyStyle}
            onBodyMouseDown={handleTableBodyMouseDown}
            spreadsheetRowCount={spreadsheetNavigationRows.length}
            renderVirtualRow={renderVirtualRow}
            renderList={() => renderList(null)}
            grandTotals={grandTotals}
            currency={currency}
          />

          {isMobileViewport && mobileEditorItem ? (
            <MobileEstimateLineEditor
              open
              item={mobileEditorItem}
              itemNumber={itemNumberById[mobileEditorItem.id] ?? null}
              estimateCurrency={currency}
              unitValue={mergedUnitDrafts[mobileEditorItem.id] ?? ""}
              supplyTypes={supplyTypes}
              laborRoles={laborRoles}
              isReadOnly={isReadOnly}
              isLaborSplitEnabled={isLaborSplitEnabled}
              canGoPrevious={mobileEditorLineIndex > 0}
              canGoNext={
                mobileEditorLineIndex >= 0 &&
                mobileEditorLineIndex < visibleLineIdList.length - 1
              }
              onOpenChange={(open) => !open && setMobileEditorItemId(null)}
              onGoPrevious={handleGoToPreviousMobileLine}
              onGoNext={handleGoToNextMobileLine}
            />
          ) : null}

          {sectionContextMenu ||
          duplicateSectionDialogSectionId ||
          saveAsAssemblyDialogSectionId ? (
            <EstimateEditorTableSectionDialogs
              isViewerMode={isViewerMode}
              isReadOnly={isReadOnly}
              isItemConversionPending={isItemConversionPending}
              sectionContextMenu={sectionContextMenu}
              sectionContextMeta={sectionContextMeta}
              onCloseSectionContextMenu={closeSectionContextMenu}
              onAddLine={onAddLine}
              onAddSection={onAddSection}
              onConvertSectionToLine={handleConvertSectionToLine}
              onDuplicateSectionInPlace={handleDuplicateSectionInPlace}
              onOpenDuplicateSectionDialog={handleOpenDuplicateSectionDialog}
              onOpenSaveAsAssemblyDialog={handleOpenSaveAsAssemblyDialog}
              onDeleteSection={requestDeleteItem}
              onDuplicateSection={onDuplicateSection}
              onDuplicateSectionToVersion={onDuplicateSectionToVersion}
              availableSectionDuplicateTargets={availableSectionDuplicateTargets}
              duplicateSectionDialogSectionId={duplicateSectionDialogSectionId}
              duplicateSectionTargetVersionId={duplicateSectionTargetVersionId}
              onDuplicateSectionTargetVersionIdChange={
                setDuplicateSectionTargetVersionId
              }
              isDuplicateSectionPending={isDuplicateSectionPending}
              onCloseDuplicateSectionDialog={closeDuplicateSectionDialog}
              onConfirmDuplicateSectionToVersion={
                handleConfirmDuplicateSectionToVersion
              }
              saveAsAssemblyDialogSectionId={saveAsAssemblyDialogSectionId}
              saveAsAssemblyName={saveAsAssemblyName}
              onSaveAsAssemblyNameChange={setSaveAsAssemblyName}
              saveAsAssemblyNameInputRef={saveAsAssemblyNameInputRef}
              isSaveAsAssemblyPending={isSaveAsAssemblyPending}
              onCloseSaveAsAssemblyDialog={closeSaveAsAssemblyDialog}
              onConfirmSaveAsAssembly={handleConfirmSaveAsAssembly}
            />
          ) : null}

      {supplierComparisonMenu ? (
        <EstimateEditorTableLineContextMenu
          itemId={supplierComparisonMenu.itemId}
          aid={itemById.get(supplierComparisonMenu.itemId)?.aid ?? null}
          hasAssociatedProduct={Boolean(
            itemById.get(supplierComparisonMenu.itemId)?.product_id
          )}
          x={supplierComparisonMenu.x}
          y={supplierComparisonMenu.y}
          isReadOnly={isReadOnly}
          isViewerMode={isViewerMode}
          isItemConversionPending={isItemConversionPending}
          onPatchAid={(itemId, aid, options) =>
            onPatchItem(itemId, { aid }, options)
          }
          onCompareSuppliers={(itemId) => {
            openSupplierComparisonPanel(itemId);
            closeSupplierComparisonContextMenu();
          }}
          onOpenArticle={(itemId) => openArticleSheet(itemId, "view")}
          onAssociateArticle={(itemId) => openArticleSheet(itemId, "associate")}
          onConvertToSection={(itemId) => {
            closeSupplierComparisonContextMenu();
            void handleConvertLineToSection(itemId);
          }}
        />
      ) : null}

      {articleSheet && activeArticleItem?.item_type === "line" ? (
        <EstimateArticleSheet
          isOpen
          mode={articleSheet.mode}
          versionId={versionId}
          lineTitle={activeArticleItem.title}
          {...resolveEstimateArticleSheetUnit(isV3Grid, activeArticleItem, mergedUnitDrafts[activeArticleItem.id])}
          productId={activeArticleItem.product_id ?? null}
          supplyTypeById={supplyTypeById}
          currency={currency}
          isReadOnly={isReadOnly}
          onClose={() => setArticleSheet(null)}
          onAssociate={handleAssociateArticle}
          onDetach={handleDetachArticle}
        />
      ) : null}

      {deleteConfirmation !== null ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !isDeletePending) {
              setDeleteConfirmation(null);
            }
          }}
        >
          <DialogContent size="sm" showCloseButton={!isDeletePending}>
            <DialogHeader>
              <DialogTitle>Confirmer la suppression</DialogTitle>
              <DialogDescription>{deleteConfirmation.message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={isDeletePending}
                onClick={() => setDeleteConfirmation(null)}
              >
                Annuler
              </Button>
              <Button
                type="button"
                variant="danger-solid"
                disabled={isDeletePending}
                onClick={() => void confirmDelete()}
              >
                {isDeletePending ? "Suppression..." : "Supprimer"}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}

      {activeSupplierComparisonItem ? (
        <SupplierComparisonPanel
          isOpen
          itemTitle={activeSupplierComparisonItem.title}
          quantity={activeSupplierComparisonItem.quantity}
          itemUnit={activeSupplierComparisonUnit}
          currentUnitPriceCents={activeSupplierComparisonItem.unit_price_ht_cents}
          stalePriceDays={activeSupplierComparison?.stale_price_days ?? null}
          alternatives={activeSupplierComparison?.alternatives ?? []}
          bestSupplierPriceId={
            activeSupplierComparison?.best_supplier_price_id ?? null
          }
          isLoading={isSupplierComparisonLoading}
          error={supplierComparisonError}
          isReadOnly={isReadOnly}
          estimateCurrency={currency}
          onClose={handleCloseSupplierComparisonPanel}
          onSelectAlternative={handleSelectSupplierComparisonAlternative}
        />
      ) : null}

      <datalist id="estimate-unit-options">
        {DEFAULT_UNITS.map((unit) => (
          <option key={unit} value={unit} />
        ))}
      </datalist>

      <datalist id="estimate-fo-type-options">
        {supplyTypes.map((supplyType) => (
          <option key={supplyType.id} value={supplyType.name} />
        ))}
      </datalist>

      {isAssemblyPickerOpen ? <EstimateOuvrageInsertionPicker isReadOnly={isReadOnly}
        anchorItemId={assemblyAnchorItemId} items={itemById} onInsert={onInsertAssembly}
        onClose={() => setIsAssemblyPickerOpen(false)} /> : null}

      {isPastePreviewOpen ? (
        <PastePreviewDialog
          isOpen
          detectedFormat={detectedClipboardFormatForDialog}
          mapping={pasteMappingEntries}
          rows={pasteDialogRows}
          errors={pasteErrors}
          onMappingChange={handlePasteMappingChange}
          onToggleRow={handleTogglePasteRow}
          onConfirm={() => void handleConfirmPastePreview()}
          onClose={closePastePreview}
          laborRole={pasteLaborRoleField ? { ...pasteLaborRoleField, onChange: handlePasteLaborRoleChange } : null}
        />
      ) : null}

        </EstimateSpreadsheetProvider>
      </EstimateEditorRowActionsProvider>
    </EstimateEditorProvider>
    </EstimateColumnOrderContext.Provider>
  );
}
