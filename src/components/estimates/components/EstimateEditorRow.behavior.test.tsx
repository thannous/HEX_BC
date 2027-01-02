import { type ComponentProps } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EstimateEditorRow,
} from "@/components/estimates/components/EstimateEditorRow";
import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import { getEstimateEditorItemClientKey } from "@/lib/estimates/editor-items";
import type { Database } from "@/types/database";

import { getQualityFlagCellTarget } from "./estimate-editor-row/shared";

it("dirige les contrôles vers les champs chantier si l’atelier est masqué", () => {
  const hidden = { isLaborSplitEnabled: true, isLaborRoleVisible: true, hideWorkshop: true };
  expect(getQualityFlagCellTarget("missing_labor_time", hidden)).toBe("h_mo_chantier");
  expect(getQualityFlagCellTarget("labor_split_incomplete", hidden)).toBe("h_mo_chantier");
  expect(getQualityFlagCellTarget("missing_labor_role", hidden)).toBe("labor_role_chantier");
  expect(getQualityFlagCellTarget("missing_labor_role", { ...hidden, hideWorkshop: false })).toBe("labor_role_atelier");
});

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];
type EditorEstimateItem = EstimateItem & { _clientKey?: string };

const rowActionSpies = {
  onDeleteItem: vi.fn(),
  onOpenArticle: vi.fn(),
  onAssociateArticle: vi.fn(),
  onOpenSupplierComparisonPanel: vi.fn(),
  onOpenSupplierComparisonContextMenu: vi.fn(),
  onOpenSectionContextMenu: vi.fn(),
  onPatchItem: vi.fn(),
  onUnitChange: vi.fn(),
  onUnitCommit: vi.fn(),
  onSupplyTypeChange: vi.fn(),
  onSupplyTypeCommit: vi.fn(),
  onAddLine: vi.fn(),
  onAddSection: vi.fn(),
  onConvertLineToSection: vi.fn(),
  onToggleOutlierDismiss: vi.fn(),
  onLineSelectionInteraction: vi.fn(),
  onFlushDraftSave: vi.fn(),
};

vi.mock("@dnd-kit/sortable", () => ({
  useSortable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    transition: null,
    isDragging: false,
  }),
}));

vi.mock("@/components/estimates/EditableCell", () => ({
  EditableCell: ({
    cell,
    className,
    type,
    inputMode,
    value,
  }: {
    cell: { rowId: string; columnKey: string };
    className?: string;
    type?: string;
    inputMode?: string;
    value?: string | number | null;
  }) => (
    <div
      role="gridcell"
      className={className}
      data-cell-id={`${cell.rowId}::${cell.columnKey}`}
      data-input-type={type}
      data-input-mode={inputMode}
      data-input-value={String(value ?? "")}
    />
  ),
}));

vi.mock("@/components/takeoff/TakeoffSourceBadge", () => ({
  TakeoffSourceBadge: () => null,
}));

vi.mock("@/components/estimates/context/EstimateSpreadsheetContext", () => ({
  useEstimateSpreadsheetNavigation: () => ({
    getCellProps: (cell: { rowId: string; columnKey: string }) => ({
      ref: vi.fn(),
      role: "gridcell" as const,
      tabIndex: -1,
      onFocus: vi.fn(),
      onBlur: vi.fn(),
      onKeyDown: vi.fn(),
      onMouseDown: vi.fn(),
      onClick: vi.fn(),
      onDoubleClick: vi.fn(),
      "data-testid": "estimate-cell" as const,
      "data-cell-id": `${cell.rowId}::${cell.columnKey}`,
      "data-cell-row-id": cell.rowId,
      "data-cell-column-key": cell.columnKey,
    }),
    getEditorProps: () => ({
      ref: vi.fn(),
      tabIndex: -1 as const,
      onFocus: vi.fn(),
      onBlur: vi.fn(),
      onKeyDown: vi.fn(),
    }),
    isCellActive: () => false,
    isCellEditing: () => false,
  }),
}));

vi.mock("@/components/estimates/context/EstimateEditorRowActionsContext", () => ({
  useEstimateEditorRowActions: () => rowActionSpies,
}));

function createItem(partial: Partial<EditorEstimateItem>): EditorEstimateItem {
  return {
    id: "line-1",
    version_id: "version-1",
    parent_id: "parent-1",
    item_type: "line",
    title: "Ligne test",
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
    position: 1,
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

function createRowNode(
  item: EditorEstimateItem,
  overrides?: Partial<ComponentProps<typeof EstimateEditorRow>>
) {
  return (
    <EstimateEditorRow
      key={getEstimateEditorItemClientKey(item)}
      versionId="version-1"
      estimateCurrency="EUR"
      item={item}
      depth={1}
      unitValue="u"
      supplyTypeValue=""
      qualityFlags={[]}
      detectedOutlierFlags={[]}
      dismissedOutlierFlags={[]}
      supplyTypeById={new Map()}
      laborRoles={[
        {
          id: "role-1",
          name: "Main d'oeuvre",
          is_active: true,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          tenant_id: "tenant-1",
          user_id: "user-1",
          hourly_rate_cents: 4200,
          position: 1,
        },
      ]}
      isLineSelected={false}
      hasSupplierComparisonMismatch={false}
      sectionTotals={null}
      isDragDisabled
      isOutlierActionPending={false}
      isReadOnly={false}
      hideEditingActions={false}
      isLaborSplitEnabled={false}
      {...overrides}
    />
  );
}

function renderRow(
  item: EditorEstimateItem,
  overrides?: Partial<ComponentProps<typeof EstimateEditorRow>>
) {
  return render(createRowNode(item, overrides));
}

describe("EstimateEditorRow behavior", () => {
  beforeEach(() => {
    Object.values(rowActionSpies).forEach((spy) => spy.mockReset());
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("keeps the section path on the designation and refreshes it after a rename", () => {
    const item = createItem({ title: "Pose de matériel" });
    const { rerender } = renderRow(item, { linePath: "Hall > Niveau 2" });
    const input = screen.getByTestId("estimate-line-title-input");
    expect(input).toHaveAttribute("title", "Pose de matériel");
    expect(input.closest('[data-estimate-column="designation"]')).toHaveAttribute("title", "Hall > Niveau 2");
    expect(input).toHaveAccessibleDescription("Hall > Niveau 2");
    rerender(createRowNode(item, { linePath: "Hall > Étage" }));
    expect(input).toHaveAccessibleDescription("Hall > Étage");
  });

  it("keeps the title editor mounted and focused when the server id replaces the temp id", () => {
    const clientKey = "tmp:line-client";
    const optimisticItem = createItem({
      id: clientKey,
      _clientKey: clientKey,
      title: "Nouvelle ligne",
    });
    const { rerender } = renderRow(optimisticItem);
    const titleInput = screen.getByTestId(
      "estimate-line-title-input",
    ) as HTMLInputElement;

    titleInput.focus();
    expect(titleInput).toHaveFocus();

    rerender(
      createRowNode(
        createItem({
          id: "line-real",
          _clientKey: clientKey,
          title: "Nouvelle ligne",
        }),
      ),
    );

    expect(screen.getByTestId("estimate-line-title-input")).toBe(titleInput);
    expect(titleInput).toHaveFocus();
    expect(titleInput.closest("[data-estimate-item-id]")).toHaveAttribute(
      "data-estimate-item-id",
      "line-real",
    );
    expect(titleInput.closest("[data-cell-id]")).toHaveAttribute(
      "data-cell-id",
      `${clientKey}::title`,
    );
  });

  it("persists an explicit line nature and exposes contextual labels", () => {
    const { container } = renderRow(
      createItem({
        id: "line-nature",
        title: "Litière sur mesure",
        line_nature: "supply_only",
      }),
    );

    const natureSelect = screen.getByRole("combobox", {
      name: "Fournitures seules - nature de ligne pour Litière sur mesure",
    });
    expect(natureSelect.closest("label")).toHaveTextContent("Fournitures seules");
    expect(natureSelect).toHaveAttribute(
      "data-cell-id",
      "line-nature::line_nature",
    );
    fireEvent.change(natureSelect, {
      target: { value: "supply_and_labor" },
    });

    expect(rowActionSpies.onPatchItem).toHaveBeenCalledWith(
      "line-nature",
      { line_nature: "supply_and_labor" },
      { persist: true },
    );
    expect(
      screen.getByRole("combobox", {
        name: "Unité pour Litière sur mesure",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", {
        name: "Heures de main-d'œuvre pour Litière sur mesure",
      }),
    ).toBeInTheDocument();
    expect(
      container.querySelector(
        'input[aria-label="Prix de vente unitaire HT pour Litière sur mesure"]',
      ),
    ).not.toBeNull();
  });

  // TI-539 : un coût de fourniture nul voulu (POSE SEULE) n'est pas présenté comme une saisie manquante.
  it("does not mark the zero supply cost of a POSE SEULE line as a missing entry", () => {
    const priceCell = (title: string, lineNature: "pose_only" | "supply_and_labor") => {
      const { container } = renderRow(createItem({ id: `line-${lineNature}`, title, line_nature: lineNature, unit_price_ht_cents: 0, h_mo: 2 }));
      return container.querySelector(`[data-cell-id="line-${lineNature}::unit_price"]`);
    };

    expect(priceCell("Radiateur fourni posé", "supply_and_labor")).toHaveClass("estimate-cell--required-empty");
    expect(priceCell("Pose radiateur client", "pose_only")).not.toHaveClass("estimate-cell--required-empty");
  });

  // TI-539 : hors moteur 3, le devis émis n'imprime pas la mention ; la nature n'y est donc pas proposée.
  it("does not offer POSE SEULE on a quote whose issued document could not print it", () => {
    renderRow(createItem({ id: "line-legacy", title: "Ligne historique", line_nature: "labor_only", unit_price_ht_cents: 0, h_mo: 2 }));
    const options = [...screen.getByRole("combobox", { name: /nature de ligne pour Ligne historique$/ }).querySelectorAll("option")];

    expect(options.map((option) => option.value)).toEqual(["supply_only", "supply_and_labor", "labor_only"]);
  });

  it("signale une famille manquante sans changer la désignation ni le prix", () => {
    const title = "Sol PVC acoustique en lés, pose collée";
    const row = (family: string | null) => (
      <EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [2000] }}>
        {createRowNode(createItem({ title, pricing_status: "priced", supply_type_id: family }))}
      </EstimateV3GridProvider>
    );
    const { rerender } = render(row(null));
    const familyHint = { name: "Famille FO à préciser" };
    const indicator = screen.getByRole("button", familyHint);
    expect(indicator).toHaveTextContent("FO ?");
    expect(screen.getByTestId("estimate-line-title-input")).toHaveValue(title);
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();
    rerender(row("type-pvc"));
    expect(screen.queryByRole("button", familyHint)).toBeNull();
  });

  it("distingue la fourniture explicite du choix interne et conserve le titre quand la pose est ajoutée", () => {
    const marked = "FOURNITURE SEULE - Cartouche";
    const row = (title: string, nature: "supply_only" | "supply_and_labor") => (
      <EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [2000] }}>
        {createRowNode(createItem({ title, line_nature: nature, pricing_status: "priced" }))}
      </EstimateV3GridProvider>
    );
    const { container, rerender } = render(row("Cartouche", "supply_only"));
    const picker = () => container.querySelector(".estimate-line-nature-picker");
    expect(picker()).not.toHaveAttribute("data-nature");
    rerender(row(marked, "supply_only"));
    expect(picker()).toHaveAttribute("data-nature", "supply_only");
    expect(container.querySelector(".estimate-line-title__preview")).toHaveTextContent("Cartouche");
    expect(screen.getByTestId("estimate-line-title-input")).toHaveValue(marked);
    rerender(row(marked, "supply_and_labor"));
    expect(picker()).toHaveAttribute("data-conflict", "true");
    expect(container.querySelector(".estimate-line-title__preview")).toBeNull();
    expect(screen.getByTestId("estimate-line-title-input")).toHaveValue(marked);
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();
  });

  it.each(["for_memory", "out_of_scope"] as const)("privilégie le statut %s devant la nature", (status) => {
    const { container } = render(
      <EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [2000] }}>
        {createRowNode(createItem({ title: "Réservation", pricing_status: status, line_nature: "pose_only" }))}
      </EstimateV3GridProvider>,
    );
    expect(screen.getByTestId("estimate-v3-line-state")).toHaveAttribute("data-note", status);
    expect(container.querySelector(".estimate-line-nature-picker")).toBeNull();
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();
  });

  it("commits FO by UUID after explicit selection and preserves it on an unknown prefix", () => {
    const type = {
      id: "type-tube", code: "TUB", name: "Tube", default_fo_provision: 1.03, transport_fo_coefficient: null, preferred_supplier_id: null, tenant_id: "tenant-1", created_at: "", updated_at: "",
    };
    renderRow(createItem({ supply_type_id: type.id }), { supplyTypeById: new Map([[type.id, type]]) });
    const input = screen.getByRole("combobox", { name: /Famille FO/ });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "inconnu" } });
    fireEvent.blur(input);
    expect(input).toHaveValue("Tube");
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();
    fireEvent.focus(input);
    fireEvent.click(screen.getByRole("option", { name: "Aucune famille" }));
    expect(rowActionSpies.onPatchItem).toHaveBeenCalledExactlyOnceWith("line-1", { supply_type_id: null }, { persist: true });
  });

  it("commits buffered line title on Ctrl+S and flushes save immediately without reacting to AltGr+S", () => {
    renderRow(createItem({ id: "line-ctrl-s", title: "Ancien titre" }));
    const titleInput = screen.getByTestId("estimate-line-title-input");

    fireEvent.change(titleInput, { target: { value: "Nouveau titre" } });
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();

    // AltGr+S (Ctrl+Alt+S on Windows) must never trigger save.
    fireEvent.keyDown(titleInput, { key: "s", ctrlKey: true, altKey: true });
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();
    expect(rowActionSpies.onFlushDraftSave).not.toHaveBeenCalled();

    fireEvent.keyDown(titleInput, { key: "s", ctrlKey: true });
    expect(rowActionSpies.onPatchItem).toHaveBeenCalledWith(
      "line-ctrl-s",
      { title: "Nouveau titre" },
      { persist: true },
    );
    expect(rowActionSpies.onFlushDraftSave).toHaveBeenCalledTimes(1);
  });

  it("commits buffered section title and AID on Ctrl+S and flushes save immediately", () => {
    renderRow(
      createItem({
        id: "section-ctrl-s",
        item_type: "section",
        title: "Lot 1",
        aid: "A01",
      }),
    );

    const sectionTitleInput = screen.getByTestId("estimate-section-title-input");
    fireEvent.change(sectionTitleInput, { target: { value: "Lot 1 — Plomberie" } });
    expect(rowActionSpies.onPatchItem).not.toHaveBeenCalled();

    fireEvent.keyDown(sectionTitleInput, { key: "s", ctrlKey: true });
    expect(rowActionSpies.onPatchItem).toHaveBeenCalledWith(
      "section-ctrl-s",
      { title: "Lot 1 — Plomberie" },
      { persist: true },
    );
    expect(rowActionSpies.onFlushDraftSave).toHaveBeenCalledTimes(1);

    const aidInput = screen.getByPlaceholderText("AID");
    fireEvent.change(aidInput, { target: { value: "B02" } });
    fireEvent.keyDown(aidInput, { key: "s", ctrlKey: true, altKey: true });
    expect(rowActionSpies.onFlushDraftSave).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(aidInput, { key: "s", metaKey: true });
    expect(rowActionSpies.onPatchItem).toHaveBeenCalledWith(
      "section-ctrl-s",
      { aid: "B02" },
      { persist: true },
    );
    expect(rowActionSpies.onFlushDraftSave).toHaveBeenCalledTimes(2);
  });
});
