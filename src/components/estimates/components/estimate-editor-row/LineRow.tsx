"use client";

import { LineSalesButton } from "@/components/estimates/sale-references/LineSales";

import { usesStandardLabor } from "@/components/estimates/grid/standard-labor";
import { useWorkshopColumnsHidden } from "@/components/estimates/context/EstimateColumnOrderContext";
import { effectiveKfoValue } from "@/lib/estimates/unified-kfo";
import { useGridView } from "@/components/estimates/context/EstimateGridView";

import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import { selectedReferenceWarning } from "@/lib/estimates/reference-quantity";
import { renderLineDetailsTrigger } from "@/components/estimates/components/estimate-editor-row/LineDetailsTrigger";

import { formatDecimalInput } from "@/lib/numeric-input/parsers";

import { EstimateOrderedCells } from "@/components/estimates/context/EstimateColumnOrderContext";
import { selectedGridOffer } from "@/components/estimates/editor/selected-grid-offer";
import type { SupplierComparisonResult } from "@/components/estimates/hooks/useEstimateSupplierComparison";

import { EstimateTypeCombobox } from "@/components/estimates/EstimateTypeCombobox";
import type { EstimateTypeOption } from "@/lib/estimates/type-search";

import {
  useId,
  useMemo,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";

import { parsePurchasePriceCents, parseQuantityEntry, PURCHASE_PRICE_ERROR } from "@/lib/estimates/purchase-price-input";
import { EditableCell } from "@/components/estimates/EditableCell";
import { computeEstimateLineMargin, formatMarkupRatio } from "@/lib/estimates/line-margin";
import { verticalLineProof, verticalProofLinks } from "@/lib/takeoff/vertical-line-source";
import Link from "next/link";
import { Popover } from "@/components/ui-legacy/Popover";
import { DpgfPostNumber } from "@/components/estimates/components/estimate-editor-row/DpgfPostNumber";
import { LineStateBadges } from "@/components/estimates/components/estimate-editor-row/LineStateBadges";
import type { EstimateQualityFlagKey } from "@/lib/estimate-quality";
import { ESTIMATE_OUTLIER_FLAG_KEYS, type EstimateOutlierFlagKey } from "@/lib/estimates/outlier-detection";
import {
  buildTreeConnectorSegments,
  type TreeConnectorMeta,
} from "@/lib/estimates/tree-connectors";
import {
  formatCurrency,
  centsEditorValue,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import {
  type SpreadsheetCell,
  type SpreadsheetCellProps,
  type SpreadsheetEditorProps,
  type SpreadsheetNavigationResult,
} from "@/hooks/useSpreadsheetNavigation";
import { KfoDraftInput } from "@/components/estimates/components/estimate-editor-row/KfoDraftInput";
import { CatalogueSuggestionsPopover } from "@/components/estimates/components/estimate-editor-row/CatalogueSuggestionsPopover";
import { LaborSplitCells } from "@/components/estimates/components/estimate-editor-row/LaborSplitCells";
import { StandardMoCells } from "@/components/estimates/components/estimate-editor-row/StandardMoCells";
import { EstimateLineNatureSelect } from "@/components/estimates/components/estimate-editor-row/EstimateLineNatureSelect";
import { siteCostLabelOf, V3SiteCostDialog } from "@/components/estimates/v3/V3SiteCostControl";
import dynamic from "next/dynamic";
import { isKitArticleLine } from "@/lib/estimates/kit-price-sources";
import { V3PuCell } from "@/components/estimates/v3/V3PuCell";
import { isPoseOnlyLine, resolveEstimateLineNature } from "@/lib/estimates/line-nature";
import { documentLine } from "@/lib/estimates/document-mention";
import { designationText } from "@/components/estimate-document/DocumentDesignation";
import type { EstimateV3ShownLine } from "@/lib/estimates/v3-frozen-amounts";
import { isEstimateV3PricingStatus, readEstimateV3LineMargin } from "@/lib/estimates/v3-editor";
import {
  useEstimateV3IsActive,
  useEstimateV3IsFrozen,
  V3LineStateControls,
  V3UnitCell,
} from "@/components/estimates/v3/V3LineCells";
import { OpenEstimateTakeoffMenuItem } from "@/components/estimates/components/estimate-editor-row/OpenEstimateTakeoffMenuItem";
import { LineMoreMenuBody } from "@/components/estimates/components/estimate-editor-row/LineMoreMenuBody";
import {
  type CataloguePriceSuggestion,
  type ColumnVisibilitySet,
  type EstimateItem,
  type ItemPatch,
  type LaborRole,
  type SupplierAlternative,
  formatNumberDisplay,
  readLaborSplitFields,
  toCellClassName,
  toCellKeyDownHandler,
} from "@/components/estimates/components/estimate-editor-row/shared";
import { EllipsisVerticalIcon } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

// Only linked articles from a kit expose the tariff selector.
const KitLinePriceSource = dynamic(() => import("./KitLinePriceSource").then(module => module.KitLinePriceSource));

type LineRowProps = {
  projectId?: string;
  versionId: string;
  item: EstimateItem;
  v3Line: EstimateV3ShownLine | null;
  linePath?: string | null;
  titleValue: string;
  onTitleDraftChange: (value: string) => void;
  depth: number;
  estimateCurrency: SupportedEstimateCurrency;
  navigation: SpreadsheetNavigationResult;
  indentStyle: CSSProperties & { "--row-depth": string };
  style: CSSProperties;
  setNodeRef: (element: HTMLElement | null) => void;
  treeConnectorMeta: TreeConnectorMeta;
  titleCell: SpreadsheetCell;
  titleCellProps: SpreadsheetCellProps;
  titleEditorProps: SpreadsheetEditorProps<HTMLInputElement>;
  quantityCell: SpreadsheetCell;
  unitCell: SpreadsheetCell;
  unitCellProps: SpreadsheetCellProps;
  unitEditorProps: SpreadsheetEditorProps<HTMLInputElement>;
  unitPriceCell: SpreadsheetCell;
  supplyTypeCell: SpreadsheetCell;
  supplyTypeCellProps?: SpreadsheetCellProps;
  supplyTypeEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  supplierCell: SpreadsheetCell;
  supplierCellProps?: SpreadsheetCellProps;
  kFoCell: SpreadsheetCell;
  kFoCellProps?: SpreadsheetCellProps;
  kFoEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  hMoCell: SpreadsheetCell;
  hMoCellProps?: SpreadsheetCellProps;
  hMoEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  laborRoleCell: SpreadsheetCell;
  laborRoleCellProps?: SpreadsheetCellProps;
  laborRoleEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  kMoCell: SpreadsheetCell;
  kMoCellProps?: SpreadsheetCellProps;
  kMoEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  hMoAtelierCell: SpreadsheetCell;
  hMoAtelierCellProps?: SpreadsheetCellProps;
  hMoAtelierEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  laborRoleAtelierCell: SpreadsheetCell;
  laborRoleAtelierCellProps?: SpreadsheetCellProps;
  laborRoleAtelierEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  kMoAtelierCell: SpreadsheetCell;
  kMoAtelierCellProps?: SpreadsheetCellProps;
  kMoAtelierEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  hMoChantierCell: SpreadsheetCell;
  hMoChantierCellProps?: SpreadsheetCellProps;
  hMoChantierEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  laborRoleChantierCell: SpreadsheetCell;
  laborRoleChantierCellProps?: SpreadsheetCellProps;
  laborRoleChantierEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  kMoChantierCell: SpreadsheetCell;
  kMoChantierCellProps?: SpreadsheetCellProps;
  kMoChantierEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  puCell: SpreadsheetCell;
  puCellProps: SpreadsheetCellProps;
  puEditorProps?: SpreadsheetEditorProps<HTMLInputElement>;
  totalCell: SpreadsheetCell;
  totalCellProps: SpreadsheetCellProps;
  unitValue: string;
  supplyTypeOptions: readonly EstimateTypeOption[];
  qualityFlags: EstimateQualityFlagKey[];
  detectedOutlierFlags: EstimateOutlierFlagKey[];
  dismissedOutlierFlags: EstimateOutlierFlagKey[];
  laborRoles: LaborRole[];
  visibleColumns?: ColumnVisibilitySet;
  isLineSelected: boolean;
  hasSupplierComparisonMismatch: boolean;
  supplierComparison?: SupplierComparisonResult;
  isOutlierActionPending: boolean;
  isReadOnly: boolean;
  hideEditingActions: boolean;
  isLaborSplitEnabled: boolean;
  isPendingCreate: boolean;
  isHighlighted?: boolean;
  isSearchMatch?: boolean;
  /** Null when the frozen amounts of an issued version could not be read. */
  lineTotal: number | null;
  kFoValue: number;
  hMoValue: number;
  kMoValue: number;
  sourceLevel: string | null;
  sourceExtractedAt: string | null;
  sourceMetadata: unknown;
  showCatalogueSuggestions: boolean;
  catalogueListboxId: string;
  catalogueSuggestions: CataloguePriceSuggestion[];
  isCatalogueLoading: boolean;
  catalogueError: string | null;
  activeCatalogueSuggestionIndex: number;
  onApplyCatalogueSuggestion: (
    suggestion: CataloguePriceSuggestion,
    alternative?: SupplierAlternative,
  ) => void;
  handleLineTitleFocus: (event: FocusEvent<HTMLInputElement>) => void;
  handleLineTitleBlur: (event: FocusEvent<HTMLInputElement>) => void;
  handleLineTitleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  dragHandle: ReactNode;
  onPatchItem: (
    itemId: string,
    patch: ItemPatch,
    options?: { persist?: boolean },
  ) => void;
  onUnitChange: (itemId: string, value: string) => void;
  onUnitCommit: (itemId: string) => void;
  onDeleteItem: (itemId: string) => void;
  onOpenArticle?: (itemId: string) => void;
  onAssociateArticle?: (itemId: string) => void;
  onOpenSupplierComparisonPanel: (itemId: string) => void;
  onOpenSupplierComparisonContextMenu: (
    itemId: string,
    position: { x: number; y: number },
  ) => void;
  onInsertOuvrage?: (itemId: string) => void;
  onConvertLineToSection: (lineId: string) => void;
  onToggleOutlierDismiss: (
    itemId: string,
    flagKey: EstimateOutlierFlagKey,
    dismissed: boolean,
  ) => void;
  onLineSelectionInteraction: (interaction: {
    id: string;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
  }) => void;
  onOpenMobileEditor?: (itemId: string) => void;
};

export function LineRow({
  projectId,
  versionId,
  item,
  v3Line,
  linePath,
  titleValue,
  onTitleDraftChange,
  depth,
  estimateCurrency,
  navigation,
  indentStyle,
  style,
  setNodeRef,
  treeConnectorMeta,
  titleCell,
  titleCellProps,
  titleEditorProps,
  quantityCell,
  unitCell,
  unitCellProps,
  unitEditorProps,
  unitPriceCell,
  supplyTypeCell,
  supplyTypeCellProps,
  supplyTypeEditorProps,
  supplierCell,
  supplierCellProps,
  kFoCell,
  kFoCellProps,
  kFoEditorProps,
  hMoCell,
  hMoCellProps,
  hMoEditorProps,
  laborRoleCell,
  laborRoleCellProps,
  laborRoleEditorProps,
  kMoCell,
  kMoCellProps,
  kMoEditorProps,
  hMoAtelierCell,
  hMoAtelierCellProps,
  hMoAtelierEditorProps,
  laborRoleAtelierCell,
  laborRoleAtelierCellProps,
  laborRoleAtelierEditorProps,
  kMoAtelierCell,
  kMoAtelierCellProps,
  kMoAtelierEditorProps,
  hMoChantierCell,
  hMoChantierCellProps,
  hMoChantierEditorProps,
  laborRoleChantierCell,
  laborRoleChantierCellProps,
  laborRoleChantierEditorProps,
  kMoChantierCell,
  kMoChantierCellProps,
  kMoChantierEditorProps,
  puCell,
  puCellProps,
  puEditorProps,
  totalCell,
  totalCellProps,
  unitValue,
  supplyTypeOptions,
  qualityFlags,
  detectedOutlierFlags,
  dismissedOutlierFlags,
  laborRoles,
  visibleColumns,
  isLineSelected,
  hasSupplierComparisonMismatch,
  supplierComparison,
  isOutlierActionPending,
  isReadOnly,
  hideEditingActions,
  isLaborSplitEnabled,
  isPendingCreate,
  isHighlighted = false,
  isSearchMatch,
  lineTotal,
  kFoValue,
  hMoValue,
  kMoValue,
  sourceLevel,
  sourceExtractedAt,
  sourceMetadata,
  showCatalogueSuggestions,
  catalogueListboxId,
  catalogueSuggestions,
  isCatalogueLoading,
  catalogueError,
  activeCatalogueSuggestionIndex,
  onApplyCatalogueSuggestion,
  handleLineTitleFocus,
  handleLineTitleBlur,
  handleLineTitleKeyDown,
  dragHandle,
  onPatchItem,
  onUnitChange,
  onUnitCommit,
  onDeleteItem,
  onOpenArticle = () => undefined,
  onAssociateArticle = () => undefined,
  onOpenSupplierComparisonPanel,
  onOpenSupplierComparisonContextMenu,
  onInsertOuvrage,
  onConvertLineToSection,
  onToggleOutlierDismiss,
  onLineSelectionInteraction,
  onOpenMobileEditor,
}: LineRowProps) {
  const [catalogueSuggestionsAnchor, setCatalogueSuggestionsAnchor] =
    useState<HTMLDivElement | null>(null);
  const [siteCostOpen, setSiteCostOpen] = useState(false); // TI-541 : formulaire du coût chantier, hors du menu « … ».
  const isV3 = useEstimateV3IsActive(); // Lot 2, sous-lot 2.6 : cellules v3 déléguées (V3LineCells).
  const isV3Frozen = useEstimateV3IsFrozen();
  const status = isV3 && isEstimateV3PricingStatus(item.pricing_status) ? item.pricing_status : undefined;
  const presentedTitle = documentLine(titleValue, status, isPoseOnlyLine(item));
  const note = status === "for_memory" || status === "out_of_scope";
  // Après ajout d’heures, la nature peut passer automatiquement à « Fournitures + pose ».
  // Une mention contradictoire du titre doit alors rester visible et modifiable.
  const conflict = presentedTitle.mention === "supply_only" && resolveEstimateLineNature(item) !== "supply_only";
  const displayTitle = designationText(conflict ? titleValue : presentedTitle.title);
  const showTitleOverlay = displayTitle !== titleValue && !!presentedTitle.title;

  const referenceWarning = selectedReferenceWarning(item, isV3 ? 3 : 1, item.selected_reference_price);
  const treeConnectorSegments = buildTreeConnectorSegments(treeConnectorMeta);
  const hasTreeConnectors =
    treeConnectorSegments.verticalSegments.length > 0 ||
    treeConnectorSegments.horizontalSegment !== null;
  const splitFields = readLaborSplitFields(item);
  const { hideK, hideTax } = useGridView();
  const hideWorkshop = useWorkshopColumnsHidden();
  const useStandard = hideWorkshop && usesStandardLabor(item, isV3);
  const atelierHours = (isV3 ? item.h_mo_atelier_per_unit : splitFields.h_mo_atelier) ?? 0;
  const workshopUsed = hideWorkshop && (atelierHours > 0 || splitFields.k_mo_atelier !== 1 || !!splitFields.labor_role_atelier_id);
  const majoration = item.h_mo_majoration ?? 1;
  const adjustedK = hideK && ((isV3 ? effectiveKfoValue(kFoValue, item.fo_provision) : kFoValue) !== 1 ||
    (isLaborSplitEnabled && !useStandard ? splitFields.k_mo_chantier : kMoValue) !== 1);
  const markerId = useId();
  const detailMarker = majoration !== 1
    ? `Maj. MO ${majoration.toLocaleString("fr-FR", { style: "percent", maximumFractionDigits: 6 })}`
    : workshopUsed ? "Détail MO" : adjustedK ? "K" : null;
  const isSupplierColumnVisible = visibleColumns?.has("supplier") === true;
  const { name: selectedSupplierName, reference: selectedSupplierReference } = selectedGridOffer(item, supplierComparison);
  const selectedSupplierLabel = selectedSupplierName
    ? `Offre retenue : ${selectedSupplierName}${selectedSupplierReference ? ` - ${selectedSupplierReference}` : ""}`
    : "Offre fournisseur retenue";
  const selectedSupplierText = isSupplierColumnVisible && selectedSupplierName
    ? `${selectedSupplierName}${selectedSupplierReference ? ` - ${selectedSupplierReference}` : ""}`
    : selectedSupplierLabel;
  const siteCostLabel = isV3 ? siteCostLabelOf(item) : null; // TI-541 : un coût chantier tient la place de l'offre du catalogue, avec sa source.
  const supplierOfferContent = (
    <div className="flex min-w-0 items-center gap-2 text-xs" data-testid={item.selected_supplier_price_id ? "estimate-line-selected-supplier" : "estimate-line-supplier-empty"}>
      <span className="min-w-0 flex-1 truncate text-slate-600" aria-label={item.selected_supplier_price_id ? selectedSupplierLabel : siteCostLabel ?? "Aucune offre retenue"} title={item.selected_supplier_price_id ? selectedSupplierLabel : siteCostLabel ?? "Aucune offre retenue"}>
        {item.selected_supplier_price_id ? selectedSupplierText : siteCostLabel ?? "Aucune offre retenue"}
      </span>
      {!hideEditingActions ? (
        <button
          type="button"
          className="shrink-0 font-medium text-brand-blue underline underline-offset-2"
          aria-label={`${item.selected_supplier_price_id ? "Changer d'offre" : "Choisir une offre"} pour ${item.title || "sans titre"}`}
          disabled={isReadOnly || isPendingCreate}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onFocus={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            onOpenSupplierComparisonPanel(item.id);
          }}
        >
          {item.selected_supplier_price_id ? "Changer d'offre" : "Choisir une offre"}
        </button>
      ) : null}
    </div>
  );
  // EST-E15 increment 1 : les trois colonnes de sous-detail sont optionnelles et
  // masquees par defaut ; on ne calcule que si l'une d'elles est affichee.
  const isPriceBreakdownVisible = (column: "ds" | "marge" | "marque") =>
    visibleColumns?.has(column) === true;
  const lineMargin = useMemo(
    () =>
      isPriceBreakdownVisible("ds") ||
      isPriceBreakdownVisible("marge") ||
      isPriceBreakdownVisible("marque")
        ? isV3 ? readEstimateV3LineMargin(v3Line, isV3Frozen) : computeEstimateLineMargin({
            item,
            laborRoles,
            isLaborSplitEnabled,
          })
        : { costCents: 0, saleCents: 0, marginCents: 0, markupRatio: null },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [item, laborRoles, isLaborSplitEnabled, visibleColumns, isV3, isV3Frozen, v3Line]
  );
  const isSoldAtLoss = lineMargin !== null && lineMargin.marginCents < 0;
  const dismissedOutlierSet = new Set(dismissedOutlierFlags);
  const quantityOutlierActive =
    detectedOutlierFlags.includes("quantity_outlier") &&
    !dismissedOutlierSet.has("quantity_outlier");
  const readUnitCost = (value: string) => parsePurchasePriceCents(value, estimateCurrency);
  const priceOutlierActive =
    detectedOutlierFlags.includes("price_outlier") &&
    !dismissedOutlierSet.has("price_outlier");
  const dismissedOutlierBadges = detectedOutlierFlags.filter(
    (flag, index, flags) => {
      return dismissedOutlierSet.has(flag) && flags.indexOf(flag) === index;
    },
  );
  const actionableOutlierFlags = detectedOutlierFlags.filter(
    (flag, index, flags) => {
      return (
        ESTIMATE_OUTLIER_FLAG_KEYS.includes(flag) &&
        flags.indexOf(flag) === index
      );
    },
  );
  const isLaborRoleVisible =
    isLaborSplitEnabled || !visibleColumns || visibleColumns.has("labor_role");
  const isFoColumnVisible = (column: "supply_type" | "k_fo") =>
    isLaborSplitEnabled ? column !== "k_fo" || !hideK : !visibleColumns || visibleColumns.has(column);

  const dispatchLineSelection = (
    modifiers: Pick<
      ReactMouseEvent<HTMLInputElement>,
      "shiftKey" | "ctrlKey" | "metaKey"
    >,
  ) => {
    if (isReadOnly) {
      return;
    }

    onLineSelectionInteraction({
      id: item.id,
      shiftKey: modifiers.shiftKey,
      ctrlKey:
        modifiers.ctrlKey || modifiers.metaKey || !modifiers.shiftKey,
      metaKey: modifiers.metaKey,
    });
  };

  const handleLineSelectionCheckboxChange = (
    event: ChangeEvent<HTMLInputElement>,
  ) => {
    const nativeEvent = event.nativeEvent as MouseEvent;
    dispatchLineSelection({
      shiftKey: nativeEvent.shiftKey ?? false,
      ctrlKey: nativeEvent.ctrlKey ?? false,
      metaKey: nativeEvent.metaKey ?? false,
    });
  };

  // La barre d'espace suit le comportement natif de la case. Entrée reste un
  // raccourci explicite pour préserver le contrat clavier historique.
  const handleLineSelectionCheckboxKeyDown = (
    event: KeyboardEvent<HTMLInputElement>,
  ) => {
    if (isReadOnly) {
      return;
    }
    if (event.key !== "Enter") {
      return;
    }
    event.preventDefault();
    dispatchLineSelection({
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
  };

  const handleRowModifierSelection = (
    event: ReactMouseEvent<HTMLDivElement>,
  ) => {
    if (isReadOnly) {
      return;
    }
    if (!event.shiftKey && !event.ctrlKey && !event.metaKey) {
      return;
    }

    const target = event.target as HTMLElement;
    if (
      target.closest(
        "input,select,textarea,button,a,[contenteditable=''],[contenteditable='true'],[contenteditable='plaintext-only']",
      )
    ) {
      return;
    }

    event.preventDefault();
    // No text selection, so no native focus either: the clicked cell, made
    // active by its mousedown, takes focus here (TI-668).
    target.closest<HTMLElement>("[data-cell-id]")?.focus({ preventScroll: true });
    onLineSelectionInteraction({
      id: item.id,
      shiftKey: event.shiftKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
    });
  };

  const handleLineContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    onOpenSupplierComparisonContextMenu(item.id, {
      x: event.clientX,
      y: event.clientY,
    });
  };

  const badgeProps = {
    item, rowId: titleCell.rowId, isV3, siteCostLabel, qualityFlags,
    dismissedOutlierBadges, isLaborSplitEnabled, isLaborRoleVisible,
  };

  // Contenus longs ou rares : ils vivent dans le menu « … » de la ligne au lieu
  // d'ajouter un rang de badges et de messages sous le titre.
  const vertical = verticalLineProof(sourceMetadata);
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`estimate-row${
        isLineSelected ? " estimate-row--selected" : ""
      }${isHighlighted ? " animate-pulse ring-2 ring-success rounded-tag" : ""}${isSearchMatch ? " ring-2 ring-highlight rounded-tag" : ""}`}
      data-estimate-item-id={item.id}
      data-testid="estimate-line-row"
      data-highlighted={isHighlighted ? "true" : undefined}
      data-depth={depth}
      role="row"
      onMouseDown={handleRowModifierSelection}
      onContextMenu={handleLineContextMenu}
    >
      <EstimateOrderedCells>
      <div
        {...titleCellProps}
        data-estimate-column="designation"
        title={linePath ?? undefined}
        role="gridcell"
        onKeyDown={toCellKeyDownHandler(titleCellProps.onKeyDown)}
        className={toCellClassName(
          navigation,
          titleCell,
          `estimate-cell estimate-cell--designation${
            !titleValue.trim() && !showCatalogueSuggestions
              ? " estimate-cell--required-empty"
              : ""
          }`,
        )}
        style={indentStyle}
      >
        {hasTreeConnectors ? (
          <span className="estimate-tree-connectors" aria-hidden="true">
            {treeConnectorSegments.verticalSegments.map((segment) => (
              <span
                key={`line-v-${segment.column}-${segment.from}-${segment.to}`}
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
        ) : null}
        <div className="estimate-cell__content">
          <input
            type="checkbox"
            className="estimate-line-checkbox"
            checked={isLineSelected}
            onChange={handleLineSelectionCheckboxChange}
            onKeyDown={handleLineSelectionCheckboxKeyDown}
            disabled={isReadOnly}
            aria-label={`Sélectionner la ligne ${item.title || "sans titre"}`}
            data-testid="estimate-line-checkbox"
          />
          {!hideEditingActions ? dragHandle : null}
          <DpgfPostNumber sourceMetadata={sourceMetadata} />
          <div className="estimate-line-designation">
            <div
              ref={setCatalogueSuggestionsAnchor}
              className="estimate-line-designation__primary"
              style={referenceWarning || (item.selected_supplier_price_id && !isSupplierColumnVisible)
                ? { flexDirection: "column", alignItems: "stretch" } : undefined}
            >
              <div className="estimate-line-title">
                <input
                  className="estimate-input estimate-input--title text-ellipsis focus:text-clip"
                  ref={titleEditorProps.ref}
                  tabIndex={titleEditorProps.tabIndex}
                  value={titleValue}
                  title={titleValue}
                  aria-describedby={linePath ? catalogueListboxId + "-path" : undefined}
                  disabled={isReadOnly}
                  data-testid="estimate-line-title-input"
                  placeholder="Obligatoire"
                  onFocus={(event) => {
                    handleLineTitleFocus(event);
                    if (titleValue === "Nouvelle ligne") {
                      event.currentTarget.select();
                    }
                  }}
                  onClick={(event) => {
                    if (titleValue === "Nouvelle ligne") {
                      event.currentTarget.select();
                    }
                  }}
                  onKeyDown={handleLineTitleKeyDown}
                  onChange={(event) => onTitleDraftChange(event.target.value)}
                  onBlur={handleLineTitleBlur}
                  role="combobox"
                  aria-autocomplete="list"
                  aria-expanded={showCatalogueSuggestions}
                  aria-controls={
                    showCatalogueSuggestions ? catalogueListboxId : undefined
                  }
                  aria-activedescendant={
                    showCatalogueSuggestions &&
                    catalogueSuggestions[activeCatalogueSuggestionIndex]
                      ? `${catalogueListboxId}-option-${activeCatalogueSuggestionIndex}`
                      : undefined
                  }
                />
                {showTitleOverlay ? (
                  <span aria-hidden="true" className="estimate-line-title__preview">{displayTitle}</span>
                ) : null}
              </div>
              <LineSalesButton item={item} />
              {linePath && <span hidden id={catalogueListboxId + "-path"}>{linePath}</span>}
              {vertical && <Link href={verticalProofLinks(vertical).rubrique} className="text-xs underline">Liaisons verticales</Link>}
              {isV3 ? <V3LineStateControls hideTax={hideTax} item={item} isReadOnly={isReadOnly} onPatchItem={onPatchItem} /> : null}
              {item.selected_supplier_price_id && !isSupplierColumnVisible ? supplierOfferContent : null}
              {referenceWarning && <span role="status" className="whitespace-normal text-xs font-medium text-warning">{referenceWarning}</span>}
              {isKitArticleLine(item) ? (
                <KitLinePriceSource item={item} isV3={isV3} isReadOnly={isReadOnly || isPendingCreate}
                  hideEditingActions={hideEditingActions} onPatchItem={onPatchItem} />
              ) : null}
              {showCatalogueSuggestions && catalogueSuggestionsAnchor ? (
                <CatalogueSuggestionsPopover
                  anchor={catalogueSuggestionsAnchor}
                  itemId={item.id}
                  query={titleValue}
                  lineUnit={estimateLineUnit(item, isV3 ? 3 : 1)}
                  lineQuantity={item.quantity}
                  estimateCurrency={estimateCurrency}
                  catalogueListboxId={catalogueListboxId}
                  isCatalogueLoading={isCatalogueLoading}
                  catalogueError={catalogueError}
                  catalogueSuggestions={catalogueSuggestions}
                  activeCatalogueSuggestionIndex={
                    activeCatalogueSuggestionIndex
                  }
                  isReadOnly={isReadOnly}
                  onApplySuggestion={onApplyCatalogueSuggestion}
                />
              ) : null}
              {onOpenMobileEditor ? (
                <button
                  className="btn btn-secondary min-h-11 shrink-0 px-4 text-sm"
                  type="button"
                  data-testid="estimate-mobile-line-editor-trigger"
                  onPointerDown={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onOpenMobileEditor(item.id);
                  }}
                  onClick={(event) => {
                    event.stopPropagation();
                    onOpenMobileEditor(item.id);
                  }}
                >
                  Modifier
                </button>
              ) : null}
            </div>
            {!note && <EstimateLineNatureSelect
              item={item}
              navigationRowId={titleCell.rowId}
              isReadOnly={isReadOnly}
              onPatchItem={onPatchItem}
            />}
            <div className="estimate-line-designation__support">
              <LineStateBadges {...badgeProps} compact />
            </div>
            <Popover
              placement="bottom"
              fitEditor
              portal
              className="estimate-line-more"
              contentClassName="estimate-line-more__menu"
              trigger={renderLineDetailsTrigger(item.title, detailMarker, markerId)}
            >
              <LineMoreMenuBody
                split={isLaborSplitEnabled && !useStandard}
                pending={isPendingCreate}
                projectId={projectId}
                versionId={versionId}
                item={item}
                isV3={isV3}
                isReadOnly={isReadOnly}
                isOutlierActionPending={isOutlierActionPending}
                hasSupplierComparisonMismatch={hasSupplierComparisonMismatch}
                actionableOutlierFlags={actionableOutlierFlags}
                dismissedOutlierSet={dismissedOutlierSet}
                sourceLevel={sourceLevel}
                sourceExtractedAt={sourceExtractedAt}
                sourceMetadata={sourceMetadata}
                lineStateNodes={<LineStateBadges {...badgeProps} />}
                onInsertOuvrage={onInsertOuvrage}
                onEditSiteCost={() => setSiteCostOpen(true)}
                onPatchItem={onPatchItem}
                onToggleOutlierDismiss={onToggleOutlierDismiss}
              />
            </Popover>
            {isV3 && siteCostOpen ? (
              <V3SiteCostDialog
                item={item}
                open
                isReadOnly={isReadOnly}
                onClose={() => setSiteCostOpen(false)}
                onPatchItem={onPatchItem}
              />
            ) : null}
          </div>
        </div>
      </div>
      <EditableCell
        cell={quantityCell}
        formulaCell={{ item, field: "quantity" }}
        navigation={navigation}
        value={formatDecimalInput(item.quantity ?? 0)}
        readOnly={isReadOnly}
        className={toCellClassName(
          navigation,
          quantityCell,
          `estimate-cell estimate-editable-cell estimate-cell--number${
            quantityOutlierActive
              ? " bg-warning-subtle ring-1 ring-inset ring-warning-border"
              : ""
          }${!item.quantity ? " estimate-cell--required-empty" : ""}`,
        )}
        inputClassName="estimate-input"
        type="text"
        inputMode="text"
        placeholder="Obligatoire"
        ariaLabel={`Quantité pour ${item.title || "sans titre"}`}
        formatDisplayValue={(value) =>
          formatNumberDisplay(Number(String(value ?? "0").replace(",", ".")), {
            minDecimals: 0,
            maxDecimals: 3,
          })
        }
        // 2.3 review : même lecture qu'à l'import et au collage, trois décimales au plus.
        isValidInput={(value) => parseQuantityEntry(value) !== null}
        onChange={() => undefined}
        onCommit={(value) => {
          const quantity = parseQuantityEntry(value);
          if (quantity === null) return;
          onPatchItem(item.id, { quantity }, { persist: true });
        }}
      />
      {isV3 ? <V3UnitCell cell={unitCell} cellProps={unitCellProps} editorProps={unitEditorProps} navigation={navigation}
        item={item} isReadOnly={isReadOnly} onPatchItem={onPatchItem} /> : <div
        {...unitCellProps}
        data-estimate-column="unit"
        role="gridcell"
        onKeyDown={toCellKeyDownHandler(unitCellProps.onKeyDown)}
        className={toCellClassName(
          navigation,
          unitCell,
          `estimate-cell${!unitValue.trim() ? " estimate-cell--required-empty" : ""}`,
        )}
      >
        <input
          className="estimate-input"
          ref={unitEditorProps.ref}
          tabIndex={unitEditorProps.tabIndex}
          list="estimate-unit-options"
          value={unitValue}
          onFocus={unitEditorProps.onFocus}
          onKeyDown={unitEditorProps.onKeyDown}
          onChange={(event) => onUnitChange(item.id, event.target.value)}
          onBlur={(event) => {
            unitEditorProps.onBlur(event);
            onUnitCommit(item.id);
          }}
          placeholder="Obligatoire" aria-label={`Unité pour ${item.title || "sans titre"}`}
          disabled={isReadOnly}
        />
      </div>}
      <EditableCell
        cell={unitPriceCell}
        formulaCell={{ item, field: "unit_price_ht_cents" }}
        navigation={navigation}
        value={centsEditorValue(item.unit_price_ht_cents, estimateCurrency)}
        readOnly={isReadOnly}
        className={toCellClassName(
          navigation,
          unitPriceCell,
          `estimate-cell estimate-editable-cell estimate-cell--number estimate-col--fo${
            priceOutlierActive
              ? " bg-warning-subtle ring-1 ring-inset ring-warning-border"
              : ""
          }${!item.unit_price_ht_cents && !isPoseOnlyLine(item) ? " estimate-cell--required-empty" : ""}`,
        )}
        inputClassName="estimate-input"
        type="text"
        inputMode="text"
        placeholder="Obligatoire"
        ariaLabel={`Prix d'achat unitaire HT pour ${item.title || "sans titre"}`}
        // An emptied price is 0 €, as Suppr on the cell and the mobile field: the line shows what it stores.
        isValidInput={(value) => readUnitCost(value) !== null}
        invalidInputMessage={PURCHASE_PRICE_ERROR}
        formatDisplayValue={(value) =>
          formatNumberDisplay(Number(String(value ?? "0").replace(",", ".")), {
            minDecimals: 2,
            maxDecimals: 2,
          })
        }
        onChange={(value) => {
          const unitPriceCents = readUnitCost(value);
          if (unitPriceCents === null) return;
          onPatchItem(
            item.id,
            { unit_price_ht_cents: unitPriceCents },
            { persist: false },
          );
        }}
        onCommit={(value) => {
          const unitPriceCents = readUnitCost(value);
          if (unitPriceCents === null) return;
          onPatchItem(
            item.id,
            { unit_price_ht_cents: unitPriceCents },
            { persist: true },
          );
        }}
      />
      {isFoColumnVisible("supply_type") && supplyTypeCellProps && supplyTypeEditorProps ? (
        <div
          {...supplyTypeCellProps}
        data-estimate-column="supply_type"
          role="gridcell"
          onKeyDown={toCellKeyDownHandler(supplyTypeCellProps.onKeyDown)}
          className={toCellClassName(
            navigation,
            supplyTypeCell,
            "estimate-cell estimate-col--fo",
          )}
        >
          <EstimateTypeCombobox
            value={item.supply_type_id}
            options={supplyTypeOptions}
            label={`Famille FO pour ${item.title || "sans titre"}`}
            emptyLabel="Aucune famille"
            editorProps={supplyTypeEditorProps}
            onCommit={(id) => onPatchItem(item.id, { supply_type_id: id }, { persist: true })}
            disabled={isReadOnly}
          />
        </div>
      ) : null}
      {isFoColumnVisible("k_fo") && kFoCellProps && kFoEditorProps ? (
        <div
          {...kFoCellProps}
        data-estimate-column="k_fo"
          role="gridcell"
          onKeyDown={toCellKeyDownHandler(kFoCellProps.onKeyDown)}
          className={toCellClassName(
            navigation,
            kFoCell,
            "estimate-cell estimate-col--fo",
          )}
        >
          <KfoDraftInput
            className="estimate-input estimate-input--compact-number"
            ref={kFoEditorProps.ref}
            tabIndex={kFoEditorProps.tabIndex}
            value={kFoValue}
            isV3={isV3}
            foProvision={item.fo_provision}
            aria-label={`Coefficient fourniture K FO pour ${item.title || "sans titre"}`}
            onFocus={kFoEditorProps.onFocus}
            onKeyDown={kFoEditorProps.onKeyDown}
            onBlur={kFoEditorProps.onBlur}
            onValueCommit={(value) => onPatchItem(item.id, { k_fo: value, ...(isV3 ? { k_fo_manual: true } : {}) }, { persist: true })}
            placeholder="1.00"
            disabled={isReadOnly}
          />
        </div>
      ) : null}
      {isSupplierColumnVisible && supplierCellProps ? (
        <div
          {...supplierCellProps}
          data-estimate-column="supplier"
          role="gridcell"
          aria-readonly="true"
          className={toCellClassName(navigation, supplierCell, "estimate-cell estimate-col--fo")}
          onKeyDown={(event) => {
            if (event.target === event.currentTarget && event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              event.stopPropagation();
              if (!isReadOnly && !isPendingCreate && !hideEditingActions) onOpenSupplierComparisonPanel(item.id);
              return;
            }
            toCellKeyDownHandler(supplierCellProps.onKeyDown)(event);
          }}
          onDoubleClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (!isReadOnly && !isPendingCreate && !hideEditingActions) onOpenSupplierComparisonPanel(item.id);
          }}
        >
          {supplierOfferContent}
        </div>
      ) : null}
      {isLaborSplitEnabled ? (
        hMoAtelierCellProps &&
        hMoAtelierEditorProps &&
        laborRoleAtelierCellProps &&
        laborRoleAtelierEditorProps &&
        kMoAtelierCellProps &&
        kMoAtelierEditorProps &&
        hMoChantierCellProps &&
        hMoChantierEditorProps &&
        laborRoleChantierCellProps &&
        laborRoleChantierEditorProps &&
        kMoChantierCellProps &&
        kMoChantierEditorProps ? (
          <LaborSplitCells
            navigation={navigation}
            item={item}
            splitFields={splitFields}
            qualityFlags={qualityFlags}
            laborRoles={laborRoles}
            isReadOnly={isReadOnly}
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
            onPatchItem={onPatchItem}
          />
        ) : null
      ) : hMoCellProps && hMoEditorProps ? (
        <StandardMoCells
          navigation={navigation}
          item={item}
          qualityFlags={qualityFlags}
          laborRoles={laborRoles}
          visibleColumns={visibleColumns}
          isReadOnly={isReadOnly}
          hMoValue={hMoValue}
          kMoValue={kMoValue}
          hMoCell={hMoCell}
          hMoCellProps={hMoCellProps}
          hMoEditorProps={hMoEditorProps}
          laborRoleCell={laborRoleCell}
          laborRoleCellProps={laborRoleCellProps}
          laborRoleEditorProps={laborRoleEditorProps}
          kMoCell={kMoCell}
          kMoCellProps={kMoCellProps}
          kMoEditorProps={kMoEditorProps}
          onPatchItem={onPatchItem}
        />
      ) : null}
      {/*
        EST-E15 increment 1 — le sous-detail de prix, en lecture seule.
        Le deboursé sec etait deja calcule par le moteur a chaque mutation puis
        jete : sans lui le chiffreur ne voyait jamais sa marge ligne a ligne.
        La marge affichee est BRUTE (avant remise et coefficient de version, qui
        sont des grandeurs du pied) ; la marge nette par ligne arrivera avec le
        breakdown en phase D de T6.
      */}
      {isPriceBreakdownVisible("ds") ? (
        <div
          data-estimate-column="ds"
          role="gridcell"
          className="estimate-cell estimate-cell--readonly estimate-col--margin"
        >
          <span>{lineMargin ? formatCurrency(lineMargin.costCents, estimateCurrency) : "-"}</span>
        </div>
      ) : null}
      {isPriceBreakdownVisible("marge") ? (
        <div
          data-estimate-column="marge"
          role="gridcell"
          className={`estimate-cell estimate-cell--readonly estimate-col--margin${
            isSoldAtLoss ? " estimate-cell--margin-negative" : ""
          }`}
          title={
            isSoldAtLoss
              ? "Ligne vendue en dessous de son deboursé sec."
              : undefined
          }
        >
          <span>{lineMargin ? formatCurrency(lineMargin.marginCents, estimateCurrency) : "-"}</span>
        </div>
      ) : null}
      {isPriceBreakdownVisible("marque") ? (
        <div
          data-estimate-column="marque"
          role="gridcell"
          className={`estimate-cell estimate-cell--readonly estimate-col--margin${
            isSoldAtLoss ? " estimate-cell--margin-negative" : ""
          }`}
          title="Taux de marque : marge / prix de vente."
        >
          <span>{formatMarkupRatio(lineMargin?.markupRatio ?? null)}</span>
        </div>
      ) : null}
      {isV3 && puEditorProps ? <V3PuCell cell={puCell} cellProps={puCellProps} editorProps={puEditorProps} navigation={navigation}
        showSupplyFactors={!isFoColumnVisible("k_fo")}
        item={item} isReadOnly={isReadOnly} onPatchItem={onPatchItem} /> : <div
        {...puCellProps}
        data-estimate-column="unit_price"
        role="gridcell"
        onKeyDown={toCellKeyDownHandler(puCellProps.onKeyDown)}
        className={toCellClassName(
          navigation,
          puCell,
          "estimate-cell estimate-cell--readonly estimate-cell--pu-separator estimate-col--sale",
        )}
      >
        <input
          className="estimate-input"
          type="text"
          value={isV3 && item.pu_ht_cents === null ? "" : formatNumberDisplay((item.pu_ht_cents ?? 0) / 100, {
            minDecimals: 2,
            maxDecimals: 2,
          })}
          placeholder="0.00"
          readOnly tabIndex={-1} aria-readonly aria-label={`Prix de vente unitaire HT pour ${item.title || "sans titre"}`}
        />
      </div>}
      <div
        {...totalCellProps}
        data-estimate-column="total_price"
        role="gridcell"
        onKeyDown={toCellKeyDownHandler(totalCellProps.onKeyDown)}
        className={toCellClassName(
          navigation,
          totalCell,
          "estimate-cell estimate-cell--total estimate-cell--readonly estimate-col--sale",
        )}
      >
        <span>{lineTotal === null ? "-" : formatCurrency(lineTotal, estimateCurrency)}</span>
      </div>
      <div className="estimate-cell estimate-cell--actions">
          <DropdownMenu>
            <DropdownMenuTrigger
              className="btn btn-ghost btn-sm"
              data-estimate-line-menu={item.id}
              aria-label={`Plus d'actions pour ${item.title || "la ligne"}`}
            >
              <EllipsisVerticalIcon aria-hidden="true" className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[230px] p-2">
              {projectId && item.source_provider === "dpgf" && <OpenEstimateTakeoffMenuItem versionId={versionId} lineId={item.id} />}
              <DropdownMenuItem className="px-2 py-2" disabled={!item.product_id} onSelect={() => onOpenArticle(item.id)}>
                Fiche article
              </DropdownMenuItem>
              {!hideEditingActions ? (
                <DropdownMenuItem
                  className="px-2 py-2"
                  disabled={isReadOnly || isPendingCreate}
                  onSelect={() => onAssociateArticle(item.id)}
                >
                  Associer ou remplacer l&apos;article
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem className="px-2 py-2" onSelect={() => onOpenSupplierComparisonPanel(item.id)}>
                Comparer les fournisseurs
              </DropdownMenuItem>
              {!hideEditingActions ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="px-2 py-2"
                    disabled={isReadOnly || isPendingCreate}
                    onSelect={() => onConvertLineToSection(item.id)}
                  >
                    Convertir en section
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="px-2 py-2"
                    variant="destructive"
                    disabled={isReadOnly}
                    onSelect={() => onDeleteItem(item.id)}
                  >
                    Supprimer
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
      </div>
      </EstimateOrderedCells>
    </div>
  );
}
