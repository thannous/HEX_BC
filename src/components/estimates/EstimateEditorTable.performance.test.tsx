// @vitest-environment jsdom

import { useSortable } from "@dnd-kit/sortable";
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { memo, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EstimateEditorTable } from "@/components/estimates/EstimateEditorTable";
import { useEstimateEditorRowActions } from "@/components/estimates/context/EstimateEditorRowActionsContext";
import { useEstimateEditorSuggestions } from "@/components/estimates/hooks/useEstimateEditorSuggestions";
import {
  EstimateV3GridProvider,
  useEstimateV3IsActive,
  useEstimateV3Line,
} from "@/components/estimates/v3/V3LineCells";
import { UserProvider } from "@/lib/auth/user-context";
import type { EstimateV3LineResult } from "@/lib/estimates/engine-v3";
import type { EstimateV3GridModel } from "@/lib/estimates/v3-editor";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type SuggestionRule = Database["public"]["Tables"]["estimate_suggestion_rules"]["Row"];

const rowRenderCounts = new Map<string, number>();

const TrackedMemoRow = memo(function TrackedMemoRow({
  item,
  unitValue,
}: {
  item: EstimateItem;
  unitValue: string;
}) {
  rowRenderCounts.set(item.id, (rowRenderCounts.get(item.id) ?? 0) + 1);
  const { onDeleteItem } = useEstimateEditorRowActions();
  const v3Line = useEstimateV3Line(item.id);
  const { setNodeRef } = useSortable({ id: item.id });

  return (
    <div ref={setNodeRef} data-testid={`tracked-row-${item.id}`}>
      <span>{item.title}</span>
      <span>{unitValue}</span>
      <span data-testid={`tracked-pu-${item.id}`}>{v3Line?.pu_ht_cents ?? item.pu_ht_cents ?? 0}</span>
      <button type="button" onClick={() => onDeleteItem(item.id)}>
        Supprimer {item.id}
      </button>
    </div>
  );
});

vi.mock("@/components/estimates/PastePreviewDialog", () => ({
  PastePreviewDialog: () => null,
}));

vi.mock("@/components/estimates/AssemblyPicker", () => ({
  AssemblyPicker: () => null,
}));

vi.mock("@/components/estimates/SupplierComparisonPanel", () => ({
  SupplierComparisonPanel: () => null,
}));

vi.mock("@/components/estimates/components/EstimateSuggestionRow", () => ({
  EstimateSuggestionRow: () => null,
}));

vi.mock("@/components/estimates/components/EstimateEditorBody", () => ({
  EstimateEditorBody: ({ renderList }: { renderList: () => ReactNode }) => (
    <div data-testid="editor-body">{renderList()}</div>
  ),
}));

vi.mock("@/components/estimates/components/EstimateEditorRow", () => ({
  getSpreadsheetColumnKeys: () => ["title"],
  EstimateEditorRow: ({
    item,
    unitValue,
  }: {
    item: EstimateItem;
    unitValue: string;
  }) => <TrackedMemoRow item={item} unitValue={unitValue} />,
}));

vi.mock("@/components/estimates/hooks/useEstimateDndVirtualization", () => ({
  useEstimateDndVirtualization: () => ({
    sensors: [],
    handleDragEnd: vi.fn(),
    flattenedRows: [],
    virtualScrollRef: { current: null },
    virtualItems: [],
    virtualTotalSize: 0,
    measureElement: vi.fn(),
    isVirtualized: false,
    virtualizedSortableIds: [],
    virtualBodyStyle: undefined,
    handleNavigationCellNotMounted: vi.fn(),
  }),
}));

function createItem(partial: Partial<EstimateItem>): EstimateItem {
  return {
    id: "",
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    title: "",
    description: "u",
    quantity: 1,
    unit_price_ht_cents: 1000,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 1000,
    line_total_ht_cents: 1000,
    position: 0,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    h_mo_atelier: null,
    k_mo_atelier: null,
    labor_role_atelier_id: null,
    h_mo_chantier: null,
    k_mo_chantier: null,
    labor_role_chantier_id: null,
    created_at: "2026-11-30T10:00:00.000Z",
    ...partial,
  } as EstimateItem;
}

function createV3Line(id: string, puHtCents: number): EstimateV3LineResult {
  return {
    id,
    pu_ht_cents: puHtCents,
    gross_ht_cents: puHtCents,
    gross_fo_ht_cents: puHtCents,
    gross_mo_ht_cents: 0,
    gross_mo_atelier_ht_cents: 0,
    gross_mo_chantier_ht_cents: 0,
    cost_ht_cents: Math.round(puHtCents * 0.8),
    reduction_cents: 0,
    line_total_ht_cents: puHtCents,
    snapshot_fo_ht_cents: puHtCents,
    snapshot_mo_ht_cents: 0,
    snapshot_mo_atelier_ht_cents: 0,
    snapshot_mo_chantier_ht_cents: 0,
    line_tax_cents: Math.round(puHtCents * 0.2),
    line_total_ttc_cents: Math.round(puHtCents * 1.2),
    h_mo: null,
    h_mo_atelier: null,
    h_mo_chantier: null,
    pricing_status: "priced",
    tax_rate_bp: 2000,
    labor_split: false,
    computed_pu_ht_cents: puHtCents,
    pu_imposed: false,
  };
}

function createV3Model(lines: EstimateV3LineResult[]): EstimateV3GridModel {
  return {
    lines: new Map(lines.map((line) => [line.id.toLowerCase(), line])),
    allowedTaxRatesBp: [2000, 1000],
    saleCoefficientFo: "1.2000",
  };
}

const EMPTY_CATEGORIES: Database["public"]["Tables"]["estimate_categories"]["Row"][] = [];
const EMPTY_SUPPLY_TYPES: Database["public"]["Tables"]["supply_types"]["Row"][] = [];
const EMPTY_LABOR_ROLES: Database["public"]["Tables"]["labor_roles"]["Row"][] = [];
const EMPTY_SUGGESTION_RULES: SuggestionRule[] = [];
const EMPTY_OUTLIERS = {};
const EMPTY_FLAGS = {};
const EMPTY_LABOR_RATE_BY_ID = new Map<string, number>();
const SECTION_CALC = {
  marginMode: "fixed" as const,
  marginTiers: [],
  globalCoefficient: 1,
  discountMode: "simple" as const,
  discountStepsBp: [],
  calcEngineVersion: 1 as const,
};
const QUALITY_COUNTS = {
  linesCount: 2,
  linesWithAnomaliesCount: 0,
  totalFlagsCount: 0,
  byFlag: {
    missing_price: 0,
    missing_quantity: 0,
    missing_labor_time: 0,
    missing_labor_role: 0,
    line_nature_mismatch: 0,
    price_outlier: 0,
    quantity_outlier: 0,
    imposed_pu_below_computed: 0,
    imposed_pu_below_cost: 0,
    supplier_price_outdated: 0,
    labor_split_incomplete: 0,
  },
};
const INITIAL_PROFILE = {
  id: "user-1",
  full_name: "Perf User",
  phone: null,
  job_title: null,
  work_email: "perf@test.local",
  role: "buyer" as const,
  ui_mode: "expert" as const,
  tenant_id: "tenant-1",
  tenant_role: "admin" as const,
};

function createStableCallbacks() {
  return {
    onQualityFilterChange: vi.fn(),
    onOutlierDetectionMethodChange: vi.fn(),
    onOutlierThresholdChange: vi.fn(),
    onToggleOutlierDismiss: vi.fn(),
    onAddSection: vi.fn(),
    onAddLine: vi.fn(),
    onDeleteItem: vi.fn(),
    onPatchItem: vi.fn(),
    onApplyBulkMajoration: vi.fn().mockResolvedValue(undefined),
    onBulkDeleteLines: vi.fn().mockResolvedValue(undefined),
    onBulkMoveLines: vi.fn().mockResolvedValue(undefined),
    onBulkSetCategory: vi.fn().mockResolvedValue(undefined),
    onBulkSetLaborRole: vi.fn().mockResolvedValue(undefined),
    onInsertAssembly: vi.fn().mockResolvedValue(undefined),
    onInsertTemplate: vi.fn().mockResolvedValue(undefined),
    onPasteRows: vi.fn().mockResolvedValue(undefined),
    onUndo: vi.fn().mockResolvedValue(undefined),
    onRedo: vi.fn().mockResolvedValue(undefined),
    onOpenBulkSuggestDialog: vi.fn(),
    onOpenSupplierPreselectionDialog: vi.fn(),
    onReorder: vi.fn(),
    onMoveItem: vi.fn(),
  };
}

describe("EstimateEditorTable render isolation and perf regressions", () => {
  beforeEach(() => {
    rowRenderCounts.clear();
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("does not re-render unchanged sibling rows when editing one row and updating its V3 result", () => {
    const callbacks = createStableCallbacks();
    const line1 = createItem({ id: "line-1", title: "Tube acier", position: 1, pu_ht_cents: 1000 });
    const line2 = createItem({ id: "line-2", title: "Coude cuivre", position: 2, pu_ht_cents: 2500 });

    const renderTree = (items: EstimateItem[], v3Grid: EstimateV3GridModel) => (
      <UserProvider initialUserEmail="perf@test.local" initialProfile={INITIAL_PROFILE}>
        <EstimateV3GridProvider value={v3Grid}>
          <EstimateEditorTable
            versionId="version-1"
            currency="EUR"
            items={items}
            categories={EMPTY_CATEGORIES}
            supplyTypes={EMPTY_SUPPLY_TYPES}
            laborRoles={EMPTY_LABOR_ROLES}
            suggestionRules={EMPTY_SUGGESTION_RULES}
            detectedOutlierFlagsByItemId={EMPTY_OUTLIERS}
            dismissedOutlierFlagsByItemId={EMPTY_OUTLIERS}
            outlierActionPendingByItemId={EMPTY_OUTLIERS}
            outlierDetectionMethod="iqr"
            outlierThreshold={1.5}
            qualityFlagsByItemId={EMPTY_FLAGS}
            qualityCounts={QUALITY_COUNTS}
            qualityFilter="all_lines"
            actionError={null}
            marginMultiplier={1}
            discountCents={0}
            taxRateBp={2000}
            sectionCalculation={SECTION_CALC}
            laborRateById={EMPTY_LABOR_RATE_BY_ID}
            isReadOnly={false}
            canUndo={false}
            canRedo={false}
            isUndoRedoBusy={false}
            bulkSuggestionEligibleCount={0}
            supplierPreselectionEligibleCount={2}
            {...callbacks}
          />
        </EstimateV3GridProvider>
      </UserProvider>
    );

    const { rerender } = render(
      renderTree(
        [line1, line2],
        createV3Model([createV3Line("line-1", 1000), createV3Line("line-2", 2500)])
      )
    );

    expect(rowRenderCounts.get("line-1")).toBe(1);
    expect(rowRenderCounts.get("line-2")).toBe(1);
    expect(screen.getByTestId("tracked-pu-line-1")).toHaveTextContent("1000");

    const editedLine1 = { ...line1, unit_price_ht_cents: 1800, pu_ht_cents: 1800 };
    rerender(
      renderTree(
        [editedLine1, line2],
        createV3Model([createV3Line("line-1", 1800), createV3Line("line-2", 2500)])
      )
    );

    expect(rowRenderCounts.get("line-1")).toBe(2);
    expect(rowRenderCounts.get("line-2")).toBe(1);
    expect(screen.getByTestId("tracked-pu-line-1")).toHaveTextContent("1800");
    expect(screen.getByTestId("tracked-pu-line-2")).toHaveTextContent("2500");
  });

  it("isolates useEstimateV3Line and useEstimateV3IsActive subscribers from unrelated line updates", () => {
    let line1Renders = 0;
    let line2Renders = 0;
    let isActiveRenders = 0;

    const Line1Cell = memo(function Line1Cell() {
      line1Renders += 1;
      const line = useEstimateV3Line("line-1");
      return <span data-testid="v3-cell-1">{line?.pu_ht_cents ?? 0}</span>;
    });
    const Line2Cell = memo(function Line2Cell() {
      line2Renders += 1;
      const line = useEstimateV3Line("line-2");
      return <span data-testid="v3-cell-2">{line?.pu_ht_cents ?? 0}</span>;
    });
    const ActiveFlag = memo(function ActiveFlag() {
      isActiveRenders += 1;
      const active = useEstimateV3IsActive();
      return <span data-testid="v3-active">{active ? "on" : "off"}</span>;
    });

    const { rerender } = render(
      <EstimateV3GridProvider
        value={createV3Model([createV3Line("line-1", 1000), createV3Line("line-2", 2000)])}
      >
        <Line1Cell />
        <Line2Cell />
        <ActiveFlag />
      </EstimateV3GridProvider>
    );

    expect(line1Renders).toBe(1);
    expect(line2Renders).toBe(1);
    expect(isActiveRenders).toBe(1);

    rerender(
      <EstimateV3GridProvider
        value={createV3Model([createV3Line("line-1", 1450), createV3Line("line-2", 2000)])}
      >
        <Line1Cell />
        <Line2Cell />
        <ActiveFlag />
      </EstimateV3GridProvider>
    );

    expect(line1Renders).toBe(2);
    expect(line2Renders).toBe(1);
    expect(isActiveRenders).toBe(1);
    expect(screen.getByTestId("v3-cell-1")).toHaveTextContent("1450");
    expect(screen.getByTestId("v3-cell-2")).toHaveTextContent("2000");
  });

  it("keeps suggestionsByItemId reference stable when only quantity or unit price changes", () => {
    const rule = {
      id: "rule-1",
      tenant_id: "tenant-1",
      name: "Tube acier",
      match_type: "keyword",
      match_value: "tube",
      unit: "ml",
      category_id: null,
      k_fo: 1.15,
      k_mo: 1.1,
      labor_role_id: null,
      position: 1,
      is_active: true,
      usage_count: 5,
      last_used_at: null,
      created_at: "2026-11-30T10:00:00.000Z",
      updated_at: "2026-11-30T10:00:00.000Z",
    } as unknown as SuggestionRule;

    const line1 = createItem({ id: "line-1", title: "Tube acier DN50", quantity: 2, unit_price_ht_cents: 1200 });
    const line2 = createItem({ id: "line-2", title: "Vanne laiton", quantity: 1, unit_price_ht_cents: 500 });
    const visibleLineIds = new Set(["line-1", "line-2"]);
    const categoryById = new Map();
    const supplyTypeById = new Map();
    const supplyTypeByLowerName = new Map();
    const roleById = new Map();
    const setUnitDrafts = vi.fn();
    const setSupplyTypeDrafts = vi.fn();
    const rules = [rule];

    const { result, rerender } = renderHook(
      ({ items }: { items: EstimateItem[] }) =>
        useEstimateEditorSuggestions({
          items,
          visibleLineIds,
          isReadOnly: false,
          suggestionRules: rules,
          categoryById,
          supplyTypeById,
          supplyTypeByLowerName,
          roleById,
          setUnitDrafts,
          setSupplyTypeDrafts,
        }),
      { initialProps: { items: [line1, line2] } }
    );

    const initialMap = result.current.suggestionsByItemId;
    expect(initialMap.get("line-1")?.length).toBeGreaterThan(0);

    // Price and quantity edits must not recompute Levenshtein suggestions or replace the Map.
    rerender({
      items: [{ ...line1, quantity: 10, unit_price_ht_cents: 2400 }, line2],
    });
    expect(result.current.suggestionsByItemId).toBe(initialMap);

    // Changing a line title updates suggestions for that line.
    rerender({
      items: [{ ...line1, title: "Sans correspondance" }, line2],
    });
    expect(result.current.suggestionsByItemId).not.toBe(initialMap);
    expect(result.current.suggestionsByItemId.get("line-1")).toBeUndefined();
  });

  it("opens the accessible delete confirmation dialog and invokes onDeleteItem on confirm", () => {
    const callbacks = createStableCallbacks();
    const line1 = createItem({ id: "line-1", title: "Tube acier", position: 1 });

    render(
      <UserProvider initialUserEmail="perf@test.local" initialProfile={INITIAL_PROFILE}>
        <EstimateEditorTable
          versionId="version-1"
          currency="EUR"
          items={[line1]}
          categories={EMPTY_CATEGORIES}
          supplyTypes={EMPTY_SUPPLY_TYPES}
          laborRoles={EMPTY_LABOR_ROLES}
          suggestionRules={EMPTY_SUGGESTION_RULES}
          detectedOutlierFlagsByItemId={EMPTY_OUTLIERS}
          dismissedOutlierFlagsByItemId={EMPTY_OUTLIERS}
          outlierActionPendingByItemId={EMPTY_OUTLIERS}
          outlierDetectionMethod="iqr"
          outlierThreshold={1.5}
          qualityFlagsByItemId={EMPTY_FLAGS}
          qualityCounts={{ ...QUALITY_COUNTS, linesCount: 1 }}
          qualityFilter="all_lines"
          actionError={null}
          marginMultiplier={1}
          discountCents={0}
          taxRateBp={2000}
          sectionCalculation={SECTION_CALC}
          laborRateById={EMPTY_LABOR_RATE_BY_ID}
          isReadOnly={false}
          canUndo={false}
          canRedo={false}
          isUndoRedoBusy={false}
          bulkSuggestionEligibleCount={0}
          supplierPreselectionEligibleCount={1}
          {...callbacks}
        />
      </UserProvider>
    );

    expect(screen.queryByRole("dialog", { name: "Confirmer la suppression" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Supprimer line-1" }));

    const dialog = screen.getByRole("dialog", { name: "Confirmer la suppression" });
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent("Supprimer la ligne « Tube acier » ?");

    fireEvent.click(screen.getByRole("button", { name: "Supprimer" }));
    expect(callbacks.onDeleteItem).toHaveBeenCalledWith("line-1");
  });
});
