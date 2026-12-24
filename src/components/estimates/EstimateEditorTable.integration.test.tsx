// Failure cases written before the TI-675 fix:
// 1. The window keydown listener of the editor shortcuts is registered again by a
//    passive effect after every render. Lines that arrive outside a discrete event
//    (a server answer) are shown one task before that effect runs: Ctrl+A pressed
//    then selected the previous lines and left the new one unselected.
// 2. In the same window, Ctrl+C copied the selected line as it was before the
//    update now shown.
// A browser journey cannot press a key between that commit and its effects;
// beforePassiveEffectsOf replays that ordering on every run.
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type ComponentProps, type ReactNode, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EstimateV3GridProvider } from "./v3/V3LineCells";
import { EstimateSettingsSummaryBar } from "./EstimateSettingsSummaryBar";
import { UserProvider } from "@/lib/auth/user-context";
import { EstimateEditorTable } from "@/components/estimates/EstimateEditorTable";
import { useEstimateEditorRowActions } from "@/components/estimates/context/EstimateEditorRowActionsContext";
import { DEFAULT_ESTIMATE_COLUMN_ORDER } from "@/hooks/useEstimateColumnOrder";
import type { EstimateColumnId } from "@/hooks/useEstimateColumnWidths";
import { beforePassiveEffectsOf } from "@/test/before-passive-effects";
import type { EstimateV3GridModel } from "@/lib/estimates/v3-editor";
import type { EstimateV3ShownLine } from "@/lib/estimates/v3-frozen-amounts";
import type { Database } from "@/types/database";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type EditorEstimateItem = EstimateItem & { _clientKey?: string };

vi.mock("@/components/estimates/PastePreviewDialog", () => ({
  PastePreviewDialog: () => null,
}));

vi.mock("@/components/estimates/AssemblyPicker", () => ({
  AssemblyPicker: () => null,
}));

vi.mock("@/components/estimates/components/EstimateSuggestionRow", () => ({
  EstimateSuggestionRow: () => null,
}));

vi.mock("@/components/estimates/components/EstimateEditorBody", () => ({
  EstimateEditorBody: ({ renderList }: { renderList: () => ReactNode }) => (
    <div data-testid="editor-body">{renderList()}</div>
  ),
}));

const rowMode = vi.hoisted(() => ({ real: false }));
vi.mock("@/components/estimates/components/EstimateEditorRow", async importOriginal => {
  const { EstimateEditorRow, getSpreadsheetColumnKeys } = await importOriginal<typeof import("@/components/estimates/components/EstimateEditorRow")>();
  return {
    getSpreadsheetColumnKeys: (...args: Parameters<typeof getSpreadsheetColumnKeys>) =>
      rowMode.real ? getSpreadsheetColumnKeys(...args) : ["title"],
    EstimateEditorRow: (props: ComponentProps<typeof EstimateEditorRow>) => rowMode.real
      ? <EstimateEditorRow {...props} /> : <MockRow item={props.item} unitValue={props.unitValue} />,
  };
});

function MockRow({
  item,
  unitValue,
}: {
  item: EstimateItem;
  unitValue?: string;
}) {
  const { onUnitChange, onUnitCommit } = useEstimateEditorRowActions();

  return (
    <div data-estimate-item-id={item.id}>
      <input aria-label={`Title ${item.id}`} value={item.title} readOnly />
      {unitValue === undefined ? null : (
        <input
          aria-label={`Unit ${item.id}`}
          value={unitValue}
          onChange={(event) => onUnitChange(item.id, event.target.value)}
          onBlur={() => onUnitCommit(item.id)}
        />
      )}
    </div>
  );
}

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

function createItem(partial: Partial<EditorEstimateItem>): EditorEstimateItem {
  return {
    id: "",
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    title: "",
    description: null,
    quantity: 1,
    unit_price_ht_cents: 100,
    tax_rate_bp: 2000,
    k_fo: 1,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    pu_ht_cents: 100,
    line_total_ht_cents: 100,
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
    created_at: new Date().toISOString(),
    ...partial,
  } as EstimateItem;
}

function renderEstimateEditorTable(options: { items: EstimateItem[]; serverItems?: Promise<EstimateItem[]>; laborSplit?: boolean; reverseCharge?: boolean;
  grid?: Partial<EstimateV3GridModel>; laborRoles?: ComponentProps<typeof EstimateEditorTable>["laborRoles"]; totalsFooterNode?: ReactNode }) {
  const onPatchItem = vi.fn();
  const createNode = (nextItems: EstimateItem[]) => {
    const lineCount = nextItems.filter((item) => item.item_type === "line").length;
    return (
      <UserProvider
      initialUserEmail="integration@test.local"
      initialProfile={{
        id: "user-1",
        full_name: "Integration User",
        phone: null,
        job_title: null,
        work_email: "integration@test.local",
        role: "buyer",
        ui_mode: "expert",
        tenant_id: "tenant-1",
        tenant_role: "admin",
      }}
    >
      <EstimateV3GridProvider value={options.reverseCharge === undefined && !options.grid ? null : {
        reverseCharge: options.reverseCharge, allowedTaxRatesBp: [2000, 1000], lines: new Map(), ...options.grid,
      }}>
      <EstimateEditorTable
        versionId="version-1"
        currency="EUR"
        isLaborSplitEnabled={options.laborSplit}
        items={nextItems}
        categories={[]}
        supplyTypes={[]}
        laborRoles={options.laborRoles ?? []}
        totalsFooterNode={options.totalsFooterNode}
        suggestionRules={[]}
        detectedOutlierFlagsByItemId={{}}
        dismissedOutlierFlagsByItemId={{}}
        outlierActionPendingByItemId={{}}
        outlierDetectionMethod="iqr"
        outlierThreshold={1.5}
        qualityFlagsByItemId={{}}
        qualityCounts={{
          linesCount: lineCount,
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
        }}
        qualityFilter="all_lines"
        marginMultiplier={1}
        discountCents={0}
        taxRateBp={2000}
        sectionCalculation={{
          marginMode: "fixed",
        }}
        laborRateById={new Map()}
        isReadOnly={false}
        onQualityFilterChange={vi.fn()}
        onOutlierDetectionMethodChange={vi.fn()}
        onOutlierThresholdChange={vi.fn()}
        onToggleOutlierDismiss={vi.fn()}
        onAddSection={vi.fn()}
        onAddLine={vi.fn()}
        onDeleteItem={vi.fn()}
        onPatchItem={onPatchItem}
        onApplyBulkMajoration={vi.fn().mockResolvedValue(undefined)}
        onBulkDeleteLines={vi.fn().mockResolvedValue(undefined)}
        onBulkMoveLines={vi.fn().mockResolvedValue(undefined)}
        onBulkSetCategory={vi.fn().mockResolvedValue(undefined)}
        onBulkSetLaborRole={vi.fn().mockResolvedValue(undefined)}
        onInsertAssembly={vi.fn().mockResolvedValue(undefined)}
        onInsertTemplate={vi.fn().mockResolvedValue(undefined)}
        onPasteRows={vi.fn().mockResolvedValue(undefined)}
        onUndo={vi.fn().mockResolvedValue(undefined)}
        onRedo={vi.fn().mockResolvedValue(undefined)}
        canUndo={false}
        canRedo={false}
        isUndoRedoBusy={false}
        bulkSuggestionEligibleCount={0}
        supplierPreselectionEligibleCount={lineCount}
        onOpenBulkSuggestDialog={vi.fn()}
        onOpenSupplierPreselectionDialog={vi.fn()}
        onReorder={vi.fn()}
        onMoveItem={vi.fn()}
      />
      </EstimateV3GridProvider>
      </UserProvider>
    );
  };
  // Lines a server answer replaces, rendered outside any discrete event like the editor page does.
  function ServerItems({ answer }: { answer: Promise<EstimateItem[]> }) {
    const [items, setItems] = useState(options.items);
    useEffect(() => { void answer.then(setItems); }, [answer]);
    return createNode(items);
  }
  const renderResult = render(options.serverItems ? <ServerItems answer={options.serverItems} /> : createNode(options.items));

  return {
    onPatchItem,
    rerenderItems: (nextItems: EstimateItem[]) =>
      renderResult.rerender(createNode(nextItems)),
  };
}

describe("EstimateEditorTable integration", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    rowMode.real = false;
    vi.unstubAllGlobals();
  });

  describe("on an issued engine 3 version", () => {
    const FITTER = { id: "fitter", name: "Plombier", hourly_rate_cents: 0, is_active: true } as
      ComponentProps<typeof EstimateEditorTable>["laborRoles"][number];
    const lot = createItem({ id: "lot", title: "Lot", item_type: "section" });
    // The columns still hold what an earlier save stored: 73.00 € × 2.
    const line = createItem({ id: "pose", parent_id: lot.id, title: "Pose", item_type: "line", quantity: 7, h_mo: 2, h_mo_per_unit: 1,
      unit_price_ht_cents: 0, pu_ht_cents: 7300, line_total_ht_cents: 14600, snapshot_fo_ht_cents: 5600, snapshot_mo_ht_cents: 9000 });
    const status = () => screen.getByLabelText("Statut de chiffrage pour Pose");

    beforeEach(() => { rowMode.real = true; });

    it.each([false, true])("reads « - » for every amount when the frozen ones are unavailable (workshop split %s)", (laborSplit) => {
      renderEstimateEditorTable({ items: [lot, line], laborSplit, grid: { isFrozen: true, amountsUnavailable: true },
        totalsFooterNode: <span>Total</span> });
      const row = document.querySelector('[data-estimate-item-id="pose"]')!;
      expect(screen.getByLabelText("Prix de vente unitaire HT pour Pose")).toHaveValue("-");
      expect(row.querySelector('[data-estimate-column="total_price"]')).toHaveTextContent(/^-$/);
      if (!laborSplit) expect(screen.getByLabelText("Heures de main-d’œuvre totales pour Pose")).toHaveTextContent(/^-$/);
      const section = document.querySelector(".estimate-row--section")!;
      expect(section).toHaveTextContent(/FO -/);
      expect(section).toHaveTextContent(laborSplit ? /MO ch\. -/ : /MO -/);
      expect(section.querySelector('[data-estimate-column="total_price"]')).toHaveTextContent(/^HT -$/);
      expect(section.querySelector('[data-estimate-column="total_price"]')).toHaveAttribute("title", "TTC -");
      expect(screen.getByLabelText("Répartition du total HT")).toHaveTextContent("Fournitures-Main d’œuvre-");
      for (const part of [section, screen.getByTestId("estimate-editor-table-footer"), screen.getByTestId("estimate-editor-totals-footer")]) {
        expect(part.textContent).not.toMatch(/\d,\d\d/);
      }
    });

    it("keeps the amounts of a draft whose preview is refused", () => {
      renderEstimateEditorTable({ items: [lot, line], grid: {} });
      expect(screen.getByLabelText("Prix de vente unitaire HT pour Pose")).toHaveValue("73,00");
      expect(document.querySelector('[data-estimate-item-id="pose"] [data-estimate-column="total_price"]')).toHaveTextContent("146,00");
    });

    it("does not ask for the hourly rate or the labour role of today", () => {
      const posed = { ...line, labor_role_id: FITTER.id };
      const warning = () => screen.queryAllByText(/est à 0 €\/h/).length + document.querySelectorAll('[title*="est à 0 €/h"]').length;
      renderEstimateEditorTable({ items: [lot, posed], laborRoles: [FITTER], grid: {} });
      expect(warning()).toBeGreaterThan(0);
      cleanup();
      renderEstimateEditorTable({ items: [lot, posed], laborRoles: [FITTER], grid: { isFrozen: true } });
      expect(warning()).toBe(0);
    });

    it("says « Pose à chiffrer » only when the labour is known not to be split", () => {
      const shown = (labor_split: boolean | null) => new Map([["pose", { id: "pose", pu_ht_cents: 7300, labor_split } as EstimateV3ShownLine]]);
      renderEstimateEditorTable({ items: [lot, line], grid: { isFrozen: true, lines: shown(null) } });
      expect(status()).not.toHaveTextContent("Pose à chiffrer");
      cleanup();
      renderEstimateEditorTable({ items: [lot, line], grid: { isFrozen: true, lines: shown(false) } });
      expect(status()).toHaveTextContent("Pose à chiffrer");
      cleanup();
      renderEstimateEditorTable({ items: [lot, line], grid: {} });
      expect(status()).toHaveTextContent("Pose à chiffrer");
    });
  });

  it("ignore une ancienne colonne de majoration personnalisée et signale uniquement les écarts", () => {
    rowMode.real = true;
    localStorage.setItem("est-col-vis:user-1", "custom");
    localStorage.setItem("est-col-custom:user-1", JSON.stringify(["h_mo_majoration", "k_mo"]));
    localStorage.setItem("est-col-order-v1:user-1", JSON.stringify(["h_mo_majoration", "k_mo"]));
    const items = [undefined, 1, 0, 1.125].map((value, i) => createItem({
      id: "pose-" + i, title: "Pose " + i, item_type: "line", h_mo_majoration: value,
    }));
    const { onPatchItem } = renderEstimateEditorTable({ items, laborSplit: false });
    expect(screen.queryByTestId("estimate-column-resize-h_mo_majoration")).toBeNull();
    expect(screen.queryByLabelText(/Majoration de main-d’œuvre/)).toBeNull();
    const details = (i: number) => screen.getByRole("button", { name: "Details de la ligne Pose " + i });
    expect(details(0)).not.toHaveTextContent("Maj. MO");
    expect(details(1)).not.toHaveTextContent("Maj. MO");
    expect(details(2)).toHaveTextContent("Maj. MO 0 %");
    expect(details(3)).toHaveTextContent("Maj. MO 112,5 %");
    expect(details(3)).toHaveAccessibleDescription(/Maj\. MO 112,5\s%/);
    expect(onPatchItem).not.toHaveBeenCalled();
  });

  it.each([false, true])("change de vue sans recalculer les lignes et édite le bon coefficient (atelier %s)", async (laborSplit) => {
    rowMode.real = true;
    const user = userEvent.setup();
    const lot = createItem({ id: "lot", title: "Lot", item_type: "section" });
    const line = createItem({ id: "pose", parent_id: lot.id, title: "Pose", item_type: "line",
      h_mo_atelier: 2, k_fo: 1.05, k_mo_chantier: 1.4, k_mo: 1.2, h_mo_majoration: 1.1 });
    const { onPatchItem } = renderEstimateEditorTable({ items: [lot, line], laborSplit });
    const head = screen.getByTestId("estimate-editor-table-head");
    const display = screen.getByTestId("estimate-editor-display-button");
    const col = (id: string) => head.querySelector('[data-testid="estimate-column-resize-' + id + '"]');
    const checkColumns = () => {
      expect(col("h_mo_majoration")).toBeNull();
      expect(document.querySelector('[data-estimate-column="h_mo_majoration"]')).toBeNull();
      expect(screen.getByRole("button", { name: "Details de la ligne Pose" })).toHaveTextContent("Maj. MO 110 %");
    };
    checkColumns();
    const choose = async (name: string) => {
      await user.click(screen.getByRole("button", { name }));
      checkColumns();
      expect(document.querySelector(".estimate-row--section")!.children.length).toBe(head.children.length);
      expect(document.querySelector('[data-estimate-item-id="pose"]')!.children.length).toBe(head.children.length);
    };
    const picker = { name: "Vue du chiffrage", hidden: true };
    expect(screen.queryByRole("group", picker)).toBeNull();
    await user.click(display);
    expect(screen.getByRole("group", picker)).toBeVisible();
    const own = screen.getByRole("button", { name: "Autres réglages de colonnes" });
    expect(own).toHaveAttribute("aria-expanded", "true");
    await choose("Compacte");
    // A view decides for the columns: the member's own settings fold, one press away.
    expect(own).toHaveAttribute("aria-expanded", "false");
    expect(col("k_fo")).toBeTruthy();
    expect(col(laborSplit ? "k_mo_site" : "k_mo")).toBeTruthy();
    expect(col("labor_hours_workshop")).toBeNull();
    await choose("Détaillée");
    expect(Boolean(col("labor_hours_workshop"))).toBe(laborSplit);
    await choose("Essentielle");
    expect(col("k_fo")).toBeNull();
    expect(col(laborSplit ? "k_mo_site" : "k_mo")).toBeNull();
    expect(col("supply_type")).toBeTruthy();
    expect(localStorage.getItem("est-grid-view:version-1:user-1")).toBe("essential");
    await user.click(display);
    await user.click(screen.getByRole("button", { name: "Details de la ligne Pose" }));
    const factor = await screen.findByLabelText("K MO de la ligne");
    expect(screen.getByLabelText("K FO de la ligne")).toBeVisible();
    expect(screen.getByLabelText("Majoration MO de la ligne")).toHaveValue("110");
    expect(onPatchItem).not.toHaveBeenCalled();
    await user.clear(factor);
    await user.type(factor, "1,35");
    await user.tab();
    expect(onPatchItem).toHaveBeenCalledTimes(1);
    expect(onPatchItem).toHaveBeenCalledWith("pose", laborSplit ? { k_mo_chantier: 1.35 } : { k_mo: 1.35 }, { persist: true });
  });

  it("conserve la main-d’œuvre non ventilée dans un devis mixte, y compris au clic extérieur", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    localStorage.setItem("est-grid-view:version-1:user-1", "compact");
    const line = createItem({ id: "pose", title: "Pose", item_type: "line",
      h_mo: 1, k_mo: 1.2, k_mo_chantier: 1, h_mo_chantier: 0 });
    const { onPatchItem } = renderEstimateEditorTable({ items: [line], laborSplit: true });
    const coefficient = screen.getByLabelText("Coefficient de main-d’œuvre pour Pose");
    await user.clear(coefficient);
    await user.type(coefficient, "1,25");
    const display = screen.getByTestId("estimate-editor-display-button");
    await user.click(display);
    expect(onPatchItem).toHaveBeenLastCalledWith("pose", { k_mo: 1.25 }, { persist: true });
    await user.click(screen.getByRole("button", { name: "Essentielle" }));
    await user.click(display);
    await user.click(screen.getByRole("button", { name: "Details de la ligne Pose" }));
    const detail = await screen.findByLabelText("K MO de la ligne");
    await user.clear(detail);
    await user.type(detail, "1,35");
    await user.click(document.body);
    expect(onPatchItem).toHaveBeenLastCalledWith("pose", { k_mo: 1.35 }, { persist: true });
  });

  it("regroupe la TVA en autoliquidation uniquement, y compris avec des taux historiques différents", () => {
    const summary = {
      totalHtCents: 20000, grossHtCents: 20000, totalTaxCents: 0, payableTtcCents: 20000,
      discountAppliedCents: 0, commercialRoundingCents: 0, costSubtotalCents: null,
      taxByRate: [0, 2000].map(rateBp => ({ rateBp, baseCents: 10000, taxCents: 0 })),
    };
    const bar = (reverseCharge: boolean) => (
      <EstimateSettingsSummaryBar totals={null} currency="EUR" taxRateBp={0} isExpert
        onOpenSettings={vi.fn()} v3Summary={{ ...summary, reverseCharge }} />
    );
    const { rerender } = render(bar(true));
    expect(screen.getAllByRole("button", { name: /^TVA/ })).toHaveLength(1);
    expect(screen.getByRole("button", { name: /TVA en autoliquidation.*0,00/ })).toBeInTheDocument();
    rerender(bar(false));
    expect(screen.getByText("TVA 20 %")).toBeInTheDocument();
    expect(screen.getByText("TVA 0 %")).toBeInTheDocument();
    expect(screen.queryByText("TVA en autoliquidation")).toBeNull();
  });

  it.each([false, true])("affiche la TVA effective et mémorise la visibilité sans modifier les taux (autoliquidation %s)", async (reverseCharge) => {
    rowMode.real = true;
    const user = userEvent.setup();
    const lot = createItem({ id: "lot", title: "Lot", item_type: "section" });
    const line = createItem({ id: "pose", parent_id: lot.id, title: "Pose", item_type: "line", tax_rate_bp: 2000 });
    const { onPatchItem } = renderEstimateEditorTable({ items: [lot, line], reverseCharge });
    const tax = () => screen.queryByLabelText("Taux de TVA pour Pose");
    const toggle = () => screen.getByRole("checkbox", { name: "Afficher la TVA par ligne" });
    expect(Boolean(tax())).toBe(!reverseCharge);
    expect(screen.queryByText("TVA 0 %")).toBeNull();
    await user.click(screen.getByTestId("estimate-editor-display-button"));
    expect(toggle()).toHaveProperty("checked", !reverseCharge);
    await user.click(toggle());
    expect(localStorage.getItem("est-show-tax:version-1:user-1")).toBe(String(reverseCharge));
    expect(tax()).toBeNull();
    expect(Boolean(screen.queryByText("TVA 0 %"))).toBe(reverseCharge);
    expect(screen.getByLabelText("Statut de chiffrage pour Pose")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Réinitialiser les colonnes et leurs largeurs" }));
    expect(localStorage.getItem("est-show-tax:version-1:user-1")).toBeNull();
    expect(Boolean(tax())).toBe(!reverseCharge);
    expect(screen.queryByText("TVA 0 %")).toBeNull();
    expect(onPatchItem).not.toHaveBeenCalled();
    if (!reverseCharge) {
      await user.selectOptions(tax()!, "1000");
      expect(onPatchItem).toHaveBeenCalledWith("pose", { tax_rate_bp: 1000 }, { persist: true });
    }
  });

  it("masque les trois colonnes atelier par version sans modifier les lignes", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    localStorage.setItem("est-col-vis:user-1", "full");
    localStorage.setItem("est-col-schema-v2:user-1", "2");
    localStorage.setItem("est-col-override:user-1", "true");
    const lot = createItem({ id: "lot", title: "Lot", item_type: "section" });
    const line = createItem({ id: "pose", parent_id: lot.id, title: "Pose", item_type: "line", h_mo_atelier: 2 });
    const { onPatchItem } = renderEstimateEditorTable({ items: [lot, line], laborSplit: true });
    const head = screen.getByTestId("estimate-editor-table-head");
    const workshops = () => head.querySelectorAll('[data-testid$="_workshop"]');
    expect(workshops()).toHaveLength(3);
    expect(head.querySelector('[title="Famille FO"]')?.firstElementChild).toHaveTextContent("Type");
    expect(head.querySelector('[title="Type MO chantier"]')?.firstElementChild).toHaveTextContent("Type");
    await user.click(screen.getByTestId("estimate-editor-display-button"));
    const toggle = screen.getByRole("checkbox", { name: "Afficher les colonnes atelier" });
    await user.click(toggle);
    expect(workshops()).toHaveLength(0);
    const section = document.querySelector(".estimate-row--section")!;
    expect(section.querySelector('[data-estimate-column="supplier"]')).toBeTruthy();
    expect(section.children.length).toBe(head.children.length);
    expect(document.querySelector('[data-estimate-column="labor_hours_workshop"]')).toBeNull();
    expect(head.querySelector('[data-testid="estimate-column-resize-labor_hours_site"]')).toBeTruthy();
    expect(localStorage.getItem("est-hide-workshop:version-1:user-1")).toBe("true");
    await user.click(toggle);
    expect(workshops()).toHaveLength(3);
    expect(onPatchItem).not.toHaveBeenCalled();
  });

  it("signale dans les détails de la ligne uniquement une offre applicable qui coûte moins cher", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const line = createItem({ id: "sol", title: "Sol", quantity: 80, description: "m²",
      unit_price_ht_cents: 300, selected_supplier_price_id: "retenue" });
    const offer = (id: string, price: number, min_quantity: number) => ({
      supplier_name: id, supplier_price_id: id, unit: "m²", currency: "EUR", min_quantity,
      unit_price_cents: price, adjusted_unit_price_cents: price,
    });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ data: { comparisons: [{
      item_id: line.id, best_supplier_price_id: "Lot", selected_supplier_price_id: "retenue",
      alternatives: [offer("Lot", 200, 150), offer("retenue", 300, 1)],
    }] } })));
    const { rerenderItems } = renderEstimateEditorTable({ items: [line] });
    await user.click(screen.getByRole("button", { name: "Plus d'actions pour Sol" }));
    await user.click(await screen.findByText("Comparer les fournisseurs"));
    expect(await screen.findByText("Minimum 150 m²")).toBeVisible();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Details de la ligne Sol" }));
    const hint = "Meilleur prix fournisseur disponible";
    expect(screen.queryByText(hint)).toBeNull();
    rerenderItems([{ ...line, quantity: 150 }]);
    expect(await screen.findByText(hint)).toBeVisible();
    rerenderItems([{ ...line, quantity: 150, unit_price_ht_cents: 200 }]);
    expect(screen.queryByText(hint)).toBeNull();
    // Same cost, but typed by hand: no offer is retained, so the applicable one is signalled.
    rerenderItems([{ ...line, quantity: 150, unit_price_ht_cents: 200, selected_supplier_price_id: null }]);
    expect(await screen.findByText(hint)).toBeVisible();
  });

  it.each([
    ["Quantité", "quantity", "=10/3", 3.333, false, false],
    ["Prix d’achat unitaire HT", "unit_price_ht_cents", "=24*3+1", 7300, false, true],
    ["Heures de main-d’œuvre", "h_mo", "=2/3", 0.667, false, false],
    ["Heures de main-d’œuvre par unité", "h_mo_per_unit", "=1/3", 0.3333, false, true],
    ["Heures de main-d’œuvre sur chantier par unité", "h_mo_chantier_per_unit", "=0,27+0,2", 0.47, true, true],
    ["Heures de main-d’œuvre en atelier par unité", "h_mo_atelier_per_unit", "=3/4", 0.75, true, true],
  ] as const)("reprend %s au double-clic après réouverture, annule et remplace la formule", async (label, field, raw, result, split, v3) => {
    rowMode.real = true;
    const user = userEvent.setup();
    localStorage.setItem("est-grid-view:version-1:user-1", "detailed");
    const line = createItem({ id: "ligne", title: "Exemple" });
    const options = { laborSplit: split, reverseCharge: v3 ? false : undefined };
    const cell = () => screen.getByLabelText(label + " pour Exemple").closest<HTMLElement>("[data-cell-id]")!;
    const input = () => screen.getByLabelText(label + " pour Exemple");
    const { onPatchItem } = renderEstimateEditorTable({ items: [line], ...options });
    await user.dblClick(cell());
    await user.clear(input());
    await user.paste(raw);
    expect(onPatchItem).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onPatchItem).toHaveBeenCalledWith(line.id, { [field]: result }, { persist: true });
    cleanup();
    const saved = { ...line, [field]: result };
    const reopened = renderEstimateEditorTable({ items: [saved], ...options });
    expect(input().closest("[data-estimate-formula]")).toHaveAttribute("title", raw);
    await user.dblClick(cell());
    expect(input()).toHaveValue(raw);
    await user.clear(input());
    await user.paste("=10/0");
    await user.keyboard("{Escape}");
    expect(reopened.onPatchItem).not.toHaveBeenCalled();
    await user.dblClick(cell());
    expect(input()).toHaveValue(raw);
    await user.clear(input());
    await user.paste("=4+1");
    await user.keyboard("{Tab}");
    expect(reopened.onPatchItem).toHaveBeenCalledWith(line.id,
      { [field]: field === "unit_price_ht_cents" ? 500 : 5 }, { persist: true });
    reopened.rerenderItems([{ ...line, [field]: field === "unit_price_ht_cents" ? 500 : 5 }]);
    expect(input().closest("[data-estimate-formula]")).toHaveAttribute("title", "=4+1");
    await user.dblClick(cell());
    await user.clear(input());
    await user.paste("5");
    await user.keyboard("{Enter}");
    expect(input().closest("[data-estimate-formula]")).toBeNull();
  });

  it("réouvre une formule de PU au double-clic, la modifie et rétablit le calcul par Suppr", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const line = createItem({ id: "pose", title: "Pose", pricing_status: "priced", pu_ht_cents: 1400 });
    const options = { laborSplit: true, reverseCharge: false };
    const input = () => screen.getByLabelText("Prix de vente unitaire HT pour Pose");
    const cell = () => input().closest<HTMLElement>("[data-cell-id]")!;
    const first = renderEstimateEditorTable({ items: [line], ...options });
    await user.dblClick(cell());
    await user.clear(input());
    await user.paste("=3*5");
    await user.keyboard("{Enter}");
    expect(first.onPatchItem).toHaveBeenCalledExactlyOnceWith("pose", { imposed_pu_ht_cents: 1500 }, { persist: true });
    cleanup();
    const saved = { ...line, imposed_pu_ht_cents: 1500, pu_ht_cents: 1500 };
    const reopened = renderEstimateEditorTable({ items: [saved], ...options });
    expect(input()).toHaveAttribute("data-estimate-formula");
    expect(input().getAttribute("title")).toContain("=3*5");
    expect(input()).toHaveValue("15,00");
    await user.dblClick(cell());
    expect(input()).toHaveValue("=3*5");
    await user.clear(input());
    await user.paste("=1/0");
    await user.keyboard("{Escape}");
    expect(reopened.onPatchItem).not.toHaveBeenCalled();
    await user.dblClick(cell());
    expect(input()).toHaveValue("=3*5");
    await user.clear(input());
    await user.paste("=4*4");
    await user.keyboard("{Tab}");
    expect(reopened.onPatchItem).toHaveBeenCalledWith("pose", { imposed_pu_ht_cents: 1600 }, { persist: true });
    reopened.rerenderItems([{ ...saved, imposed_pu_ht_cents: 1600, pu_ht_cents: 1600 }]);
    expect(input().getAttribute("title")).toContain("=4*4");
    await user.click(cell());
    await user.keyboard("{Delete}");
    expect(reopened.onPatchItem).toHaveBeenLastCalledWith("pose", { imposed_pu_ht_cents: null }, { persist: true });
    expect(input()).not.toHaveAttribute("data-estimate-formula");
  });

  it("ne réécrit pas un ancien calcul consulté si la valeur change en cours de lecture", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const line = createItem({ id: "ligne", title: "Exemple", quantity: 6 });
    localStorage.setItem("est-formulas:v1:tenant-1:user-1:version-1", JSON.stringify({ "ligne:quantity": "=3*2" }));
    const { onPatchItem, rerenderItems } = renderEstimateEditorTable({ items: [line] });
    const input = screen.getByLabelText("Quantité pour Exemple");
    await user.dblClick(input.closest<HTMLElement>("[data-cell-id]")!);
    expect(input).toHaveValue("=3*2");
    rerenderItems([{ ...line, quantity: 8 }]);
    await user.click(document.body);
    expect(input).toHaveValue("8");
    expect(input.closest("[data-estimate-formula]")).toBeNull();
    expect(onPatchItem).not.toHaveBeenCalled();
  });

  it("calcule le PR FO à la validation, avant la quantité, sans enregistrer les étapes du calcul", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const line = createItem({ id: "loc", title: "Location", quantity: 2, unit_price_ht_cents: 4700 });
    const { onPatchItem, rerenderItems } = renderEstimateEditorTable({ items: [line], laborSplit: true });
    const price = screen.getByLabelText("Prix d’achat unitaire HT pour Location");
    await user.click(price.closest<HTMLElement>("[data-cell-id]")!);
    await user.keyboard("=48*20*3+165");
    expect(price).toHaveValue("=48*20*3+165");
    expect(onPatchItem).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onPatchItem).toHaveBeenCalledTimes(1);
    expect(onPatchItem).toHaveBeenCalledWith("loc", { unit_price_ht_cents: 304500 }, { persist: true });
    rerenderItems([{ ...line, unit_price_ht_cents: 304500 }]);
    expect(price).toHaveValue("3045");
  });

  it("garde le prix précédent si la formule échoue, puis accepte une correction avec Tab", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const line = createItem({ id: "tube", title: "Tube", unit_price_ht_cents: 1250 });
    const { onPatchItem } = renderEstimateEditorTable({ items: [line] });
    const price = screen.getByLabelText("Prix d’achat unitaire HT pour Tube");
    const cell = price.closest<HTMLElement>("[data-cell-id]")!;
    await user.dblClick(cell);
    await user.clear(price);
    await user.paste("=10/0");
    await user.click(document.body);
    expect(price).toHaveValue("=10/0");
    expect(price).toHaveAccessibleDescription(/Prix invalide/);
    expect(onPatchItem).not.toHaveBeenCalled();
    await user.dblClick(cell);
    await user.clear(price);
    await user.keyboard("=(10+0,50)/2{Tab}");
    expect(onPatchItem).toHaveBeenCalledTimes(1);
    expect(onPatchItem).toHaveBeenCalledWith("tube", { unit_price_ht_cents: 525 }, { persist: true });
  });

  it("annule avec Échap même après avoir rouvert une formule refusée", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const line = createItem({ id: "loc", title: "Location", unit_price_ht_cents: 4700 });
    const { onPatchItem } = renderEstimateEditorTable({ items: [line] });
    const price = screen.getByLabelText("Prix d’achat unitaire HT pour Location");
    const cell = price.closest<HTMLElement>("[data-cell-id]")!;
    await user.click(cell);
    await user.keyboard("=48*{Tab}");
    expect(price).toBeInvalid();
    await user.dblClick(cell);
    await user.keyboard("{Escape}");
    expect(price).toBeValid();
    expect(price).toHaveValue("47");
    expect(onPatchItem).not.toHaveBeenCalled();
  });

  // A double-click edits the price where it stands, like a spreadsheet: the editor holds the stored amount as typed
  // (« 0 », « 12,5 »), not the two decimals of the display, so digits typed after it extend the amount.
  it("adds the digits typed after a double-click to the price, not to its decimals", async () => {
    rowMode.real = true;
    const user = userEvent.setup();
    const { onPatchItem } = renderEstimateEditorTable({ items: [
      createItem({ id: "neuve", title: "Ligne neuve", unit_price_ht_cents: 0, position: 0 }),
      createItem({ id: "chiffree", title: "Ligne chiffrée", unit_price_ht_cents: 1250, position: 1 }),
    ] });
    const price = (title: string) => screen.getByRole("textbox", { name: `Prix d’achat unitaire HT pour ${title}` });
    const cellOf = (title: string) => price(title).closest<HTMLElement>("[data-cell-id]")!;

    await user.dblClick(cellOf("Ligne neuve"));
    expect(price("Ligne neuve")).toHaveValue("0");
    await user.keyboard("350{Tab}");
    expect(onPatchItem).toHaveBeenLastCalledWith("neuve", { unit_price_ht_cents: 35000 }, { persist: true });

    await user.dblClick(cellOf("Ligne chiffrée"));
    expect(price("Ligne chiffrée")).toHaveValue("12,5");
    await user.keyboard("5{Tab}");
    expect(onPatchItem).toHaveBeenLastCalledWith("chiffree", { unit_price_ht_cents: 1255 }, { persist: true });
  });

  // The cells of a row and the grid's tracks follow the default order of the columns; the header's cells are only moved
  // when the member chose another order. In « Complet » the supplier sits with the supply columns, before the labour ones.
  it.each([
    ["Complet", "full", false],
    ["Complet, la main-d’œuvre éclatée", "full", true],
    ["Standard", "standard", false],
  ])("orders the header of « %s » as the grid orders its columns", (_label, preset, laborSplit) => {
    localStorage.setItem("est-col-vis:user-1", preset);
    localStorage.setItem("est-col-schema-v2:user-1", "2");
    localStorage.setItem("est-col-override:user-1", "true");
    renderEstimateEditorTable({ items: [createItem({ id: "line-1", item_type: "line", title: "Ligne fictive" })], laborSplit });
    const head = screen.getByTestId("estimate-editor-table-head");
    const shown = [...head.querySelectorAll("[data-testid^='estimate-column-resize-']")]
      .map((handle) => handle.getAttribute("data-testid")!.replace("estimate-column-resize-", "") as EstimateColumnId);
    expect(shown.includes("supplier")).toBe(preset === "full");
    expect(shown).toEqual(DEFAULT_ESTIMATE_COLUMN_ORDER.filter((id) => shown.includes(id)));
  });

  it("keeps the focused row mounted when an optimistic id is reconciled", () => {
    const clientKey = "tmp:line-client";
    const optimisticItem = createItem({
      id: clientKey,
      _clientKey: clientKey,
      title: "Nouvelle ligne",
    });
    const { rerenderItems } = renderEstimateEditorTable({
      items: [optimisticItem],
    });
    const titleInput = screen.getByRole("textbox", {
      name: `Title ${clientKey}`,
    });

    titleInput.focus();
    expect(titleInput).toHaveFocus();

    rerenderItems([
      createItem({
        id: "line-real",
        _clientKey: clientKey,
        title: "Nouvelle ligne",
      }),
    ]);

    expect(
      screen.getByRole("textbox", { name: "Title line-real" }),
    ).toBe(titleInput);
    expect(titleInput).toHaveFocus();
  });

  it("keeps a unit typed on an optimistic line once its id is reconciled", () => {
    const clientKey = "tmp:line-client";
    const { onPatchItem, rerenderItems } = renderEstimateEditorTable({
      items: [createItem({ id: clientKey, _clientKey: clientKey, description: null })],
    });

    fireEvent.change(screen.getByRole("textbox", { name: `Unit ${clientKey}` }), { target: { value: "u" } });
    rerenderItems([createItem({ id: "line-real", _clientKey: clientKey, description: null })]);
    const unitInput = screen.getByRole("textbox", { name: "Unit line-real" });
    fireEvent.blur(unitInput);

    expect(unitInput).toHaveValue("u");
    expect(onPatchItem).toHaveBeenCalledWith("line-real", { description: "u" }, { persist: true });
  });

  it("selects every line shown when Ctrl+A follows a line added by the server", async () => {
    const lines = [createItem({ id: "line-a", title: "Ligne A" }), createItem({ id: "line-b", title: "Ligne B", position: 1 })];
    let answer!: (items: EstimateItem[]) => void;
    renderEstimateEditorTable({ items: lines, serverItems: new Promise((resolve) => { answer = resolve; }) });
    await screen.findByRole("textbox", { name: "Title line-b" });

    const pressed = beforePassiveEffectsOf(
      () => screen.queryByRole("textbox", { name: "Title line-c" }) !== null,
      () => fireEvent.keyDown(screen.getByTestId("editor-body"), { key: "a", ctrlKey: true }),
    );
    answer([...lines, createItem({ id: "line-c", title: "Ligne C", position: 2 })]);
    await pressed.done();

    expect(screen.getByText(/^\d+ lignes? sélectionnées?$/)).toHaveTextContent("3 lignes sélectionnées");
  });

  it("copies the selected line as shown when Ctrl+C follows its update by the server", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      const line = createItem({ id: "line-a", title: "Titre saisi" });
      let answer!: (items: EstimateItem[]) => void;
      renderEstimateEditorTable({ items: [line], serverItems: new Promise((resolve) => { answer = resolve; }) });
      const title = await screen.findByRole("textbox", { name: "Title line-a" });
      fireEvent.keyDown(screen.getByTestId("editor-body"), { key: "a", ctrlKey: true });
      expect(screen.getByText(/^\d+ lignes? sélectionnées?$/)).toHaveTextContent("1 ligne sélectionnée");

      const pressed = beforePassiveEffectsOf(
        () => title.getAttribute("value") === "Titre enregistré",
        () => fireEvent.keyDown(screen.getByTestId("editor-body"), { key: "c", ctrlKey: true }),
      );
      answer([{ ...line, title: "Titre enregistré" }]);
      await pressed.done();

      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0][0]).toContain("Titre enregistré");
    } finally {
      Reflect.deleteProperty(navigator, "clipboard");
    }
  });
});
