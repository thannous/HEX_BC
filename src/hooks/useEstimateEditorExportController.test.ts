import { act,renderHook } from "@testing-library/react";
import { afterEach,beforeEach,describe,expect,it,vi } from "vitest";

import { useEstimateEditorExportController } from "@/hooks/useEstimateEditorExportController";
import type { EstimateTotals } from "@/lib/estimate-calculations";
import type { EstimateQualityFlagCounts } from "@/lib/estimate-quality";
import type {
EstimateItem,
EstimateVersionRow,
} from "@/lib/estimates/editor-items";
import { type EstimateSettingsState } from "@/lib/estimates/editor-settings-state";

const mocks = vi.hoisted(() => ({
  exportEstimate: vi.fn(),
  exportToCSV: vi.fn(),
}));

vi.mock("@/lib/estimates/export-client", () => ({
  exportEstimate: mocks.exportEstimate,
}));

vi.mock("@/lib/export", () => ({
  exportToCSV: mocks.exportToCSV,
}));

type ControllerInput = Parameters<typeof useEstimateEditorExportController>[0];

const QUALITY_COUNTS: EstimateQualityFlagCounts = {
  linesCount: 1,
  linesWithAnomaliesCount: 0,
  totalFlagsCount: 0,
  byFlag: {
    missing_price: 0,
    missing_quantity: 0,
    missing_labor_time: 0,
    missing_labor_role: 0,
    line_nature_mismatch: 0,
    supplier_price_outdated: 0,
    labor_split_incomplete: 0,
    price_outlier: 0,
    quantity_outlier: 0,
    imposed_pu_below_computed: 0,
    imposed_pu_below_cost: 0,
  },
};

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((innerResolve, innerReject) => {
    resolve = innerResolve;
    reject = innerReject;
  });
  return { promise, resolve, reject };
}

function createJsonResponse(
  payload: unknown,
  options: { ok?: boolean; status?: number } = {}
): Response {
  return {
    ok: options.ok ?? true,
    status: options.status ?? 200,
    json: vi.fn(async () => payload),
  } as unknown as Response;
}

function createLine(id = "line-1"): EstimateItem {
  return {
    h_mo_atelier_per_unit: null,
    h_mo_chantier_per_unit: null,
    h_mo_per_unit: null,
    line_nature: null,
    pricing_status: "priced",
    product_id: null,
    snapshot_gross_fo_ht_cents: null,
    snapshot_gross_ht_cents: null,
    unit_code: null,
    id,
    created_at: "2026-07-01T08:00:00.000Z",
    updated_at: "2026-07-01T08:00:00.000Z",
    tenant_id: "tenant-1",
    version_id: "version-1",
    parent_id: null,
    item_type: "line",
    position: 1,
    title: `Line ${id}`,
    aid: null,
    description: null,
    quantity: 1,
    unit_price_ht_cents: 1000,
    tax_rate_bp: 2000,
    k_fo: 1,
    fo_price_origin: null, fo_provision: 1, status_reason: null, was_not_priced: false, offer_choice: null,
    h_mo: 0,
    h_mo_majoration: 1,
    k_mo: 1,
    h_mo_atelier: 0,
    k_mo_atelier: 1,
    labor_role_atelier_id: null,
    h_mo_chantier: 0,
    k_mo_chantier: 1,
    labor_role_chantier_id: null,
    pu_ht_cents: 1000,
    labor_role_id: null,
    category_id: null,
    supply_type_id: null,
    selected_supplier_price_id: null,
    source_provider: null,
    source_job_id: null,
    source_file_name: null,
    source_page: null,
    source_metadata: {},
    snapshot_pu_ht_cents: null,
    snapshot_fo_ht_cents: null,
    snapshot_mo_ht_cents: null,
    snapshot_mo_atelier_ht_cents: null,
    snapshot_mo_chantier_ht_cents: null,
    line_total_ht_cents: 1000,
    line_tax_cents: 200,
    line_total_ttc_cents: 1200,
  };
}

function createSettings(): EstimateSettingsState {
  return {
    title: "Devis principal",
    exclusions: "",
    date_devis: "2026-07-15",
    validite_jours: 30,
    currency: "EUR",
    margin_multiplier: 1.2,
    discount_cents: 0,
    tax_rate_bp: 2000,
    rounding_mode: "none",
    rounding_step_cents: 1,
  };
}

function createTotals(): EstimateTotals {
  return {
    costSubtotalCents: 1000,
    saleSubtotalBeforeCoefficientCents: 1000,
    saleSubtotalCents: 1000,
    discountCents: 0,
    appliedMarginMultiplier: 1.2,
    globalCoefficient: 1,
    discountMode: "simple",
    discountStepTotals: [],
    saleTotalCents: 1000,
    taxCents: 200,
    ttcCents: 1200,
    roundedTtcCents: 1200,
    roundingAdjustmentCents: 0,
    adjustedTaxCents: 200,
  };
}

function createInput(overrides: Partial<ControllerInput> = {}): ControllerInput {
  return {
    versionId: "version-1",
    projectName: "Projet Alpha",
    version: {
      id: "version-1",
      version_number: 2,
      status: "draft",
    } as EstimateVersionRow,
    settings: createSettings(),
    totals: createTotals(),
    items: [createLine()],
    supplyTypeById: new Map(),
    laborRoleById: new Map(),
    qualityFlagsByItemId: {},
    qualityCounts: QUALITY_COUNTS,
    isLaborSplitEnabled: false,
    reportError: vi.fn(),
    resolveErrorMessage: (message) => `resolved:${message}`,
    ...overrides,
  };
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  mocks.exportEstimate.mockReset();
  mocks.exportToCSV.mockReset();
  mocks.exportEstimate.mockResolvedValue({ filename: "export.xlsx", size: 1 });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("useEstimateEditorExportController CSV export", () => {
  it("loads supplier comparisons in chunks of 200 and exports split columns", async () => {
    const lineItems = Array.from({ length: 401 }, (_, index) =>
      createLine(`line-${index}`)
    );
    const firstResponse = createDeferred<Response>();
    fetchMock.mockImplementation(
      (_input: RequestInfo | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body)) as { item_ids: string[] };
        const response = createJsonResponse({
          comparisons: [
            {
              item_id: body.item_ids[0],
              alternatives: [
                {
                  supplier_name: `Supplier ${body.item_ids[0]}`,
                  unit_price_cents: 1000,
                },
              ],
            },
          ],
        });
        return fetchMock.mock.calls.length === 1
          ? firstResponse.promise
          : Promise.resolve(response);
      }
    );
    const { result } = renderHook(() =>
      useEstimateEditorExportController(
        createInput({
          items: lineItems,
          isLaborSplitEnabled: true,
        })
      )
    );

    let exportPromise!: Promise<void>;
    act(() => {
      exportPromise = result.current.actions.exportCsv();
    });

    expect(result.current.state).toEqual({
      isExporting: true,
      activeMode: "csv",
    });
    expect(result.current.meta.loadingLabel).toBe("Export CSV...");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      firstResponse.resolve(
        createJsonResponse({
          comparisons: [
            {
              item_id: "line-0",
              alternatives: [
                { supplier_name: "Supplier line-0", unit_price_cents: 1000 },
              ],
            },
          ],
        })
      );
      await exportPromise;
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const chunks = fetchMock.mock.calls.map(([, init]) => {
      const body = JSON.parse(String((init as RequestInit | undefined)?.body)) as {
        item_ids: string[];
      };
      return body.item_ids;
    });
    expect(chunks.map((chunk) => chunk.length)).toEqual([200, 200, 1]);
    expect(chunks.flat()).toEqual(lineItems.map((item) => item.id));

    expect(mocks.exportToCSV).toHaveBeenCalledTimes(1);
    const [rows, columns, options] = mocks.exportToCSV.mock.calls[0];
    expect(rows).toHaveLength(401);
    expect(rows[0].supplier_1).toContain("Supplier line-0");
    expect(columns.map((column: { key: string }) => column.key)).toEqual(
      expect.arrayContaining([
        "section_path",
        "supplier_1",
        "h_mo_atelier",
        "labor_role_chantier",
      ])
    );
    expect(options.filename).toMatch(/^Projet_Alpha_V2_\d{4}-\d{2}-\d{2}$/);
    expect(result.current.state).toEqual({
      isExporting: false,
      activeMode: null,
    });
  });
});

describe("useEstimateEditorExportController client DPGF export", () => {
  it("saves pending changes, then requests the client DPGF", async () => {
    const order: string[] = [];
    const flushBeforeClientExport = vi.fn(async () => { order.push("flush"); return true; });
    mocks.exportEstimate.mockImplementation(async () => { order.push("export"); return { filename: "DPGF.xlsx", size: 1 }; });
    const { result } = renderHook(() => useEstimateEditorExportController(createInput({ isV3: true, flushBeforeClientExport })));

    await act(async () => { await result.current.actions.exportDpgfClient(); });

    expect(order).toEqual(["flush", "export"]);
    expect(mocks.exportEstimate).toHaveBeenCalledWith("version-1", "xlsx", { mode: "dpgf_client" });
  });

  it("does not export when the pending changes could not be saved", async () => {
    const reportError = vi.fn();
    const { result } = renderHook(() => useEstimateEditorExportController(createInput({
      isV3: true, reportError, flushBeforeClientExport: async () => false,
    })));

    await act(async () => { await result.current.actions.exportDpgfClient(); });

    expect(mocks.exportEstimate).not.toHaveBeenCalled();
    expect(reportError).toHaveBeenCalledWith("Enregistrez les modifications du devis avant d'exporter le DPGF client.");
  });

  it("exports an issued version's frozen document without saving first", async () => {
    for (const status of ["sent", "accepted", "archived"]) {
      mocks.exportEstimate.mockClear();
      const flushBeforeClientExport = vi.fn(async () => false);
      const reportError = vi.fn();
      const { result } = renderHook(() => useEstimateEditorExportController(createInput({
        isV3: true, reportError, flushBeforeClientExport,
        version: { id: "version-1", version_number: 2, status } as EstimateVersionRow,
      })));

      await act(async () => { await result.current.actions.exportDpgfClient(); });

      expect(flushBeforeClientExport).not.toHaveBeenCalled();
      expect(reportError).not.toHaveBeenCalled();
      expect(mocks.exportEstimate).toHaveBeenCalledWith("version-1", "xlsx", { mode: "dpgf_client" });
    }
  });

  it("keeps the entry inactive on an engine 1 version, with the reason shown in it", async () => {
    const flushBeforeClientExport = vi.fn(async () => true);
    const engine1 = renderHook(() => useEstimateEditorExportController(createInput({ isV3: false, flushBeforeClientExport })));

    expect(engine1.result.current.meta.isDpgfClientDisabled).toBe(true);
    expect(engine1.result.current.meta.dpgfClientUnavailableReason).toBe("Disponible pour les devis moteur 3");
    await act(async () => { await engine1.result.current.actions.exportDpgfClient(); });
    expect(flushBeforeClientExport).not.toHaveBeenCalled();
    expect(mocks.exportEstimate).not.toHaveBeenCalled();

    const engine3 = renderHook(() => useEstimateEditorExportController(createInput({ isV3: true })));
    expect(engine3.result.current.meta.isDpgfClientDisabled).toBe(false);
    expect(engine3.result.current.meta.dpgfClientUnavailableReason).toBeNull();
  });
});
