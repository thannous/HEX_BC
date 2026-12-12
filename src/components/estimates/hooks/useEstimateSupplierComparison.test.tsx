// @vitest-environment jsdom

import { act, render, renderHook } from "@testing-library/react";
import { Activity } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import type { SupplierComparisonAlternative } from "@/components/estimates/SupplierComparisonPanel";
import type { Database } from "@/types/database";
import { useEstimateSupplierComparison } from "./useEstimateSupplierComparison";

type Line = Database["public"]["Tables"]["estimate_items"]["Row"];
type ReadComparison = Parameters<typeof useEstimateSupplierComparison>[0]["fetchSupplierComparison"];

const engine = vi.hoisted(() => ({ v3: false }));
vi.mock("@/components/estimates/v3/V3LineCells", () => ({ useEstimateV3IsActive: () => engine.v3 }));

const LINE = "line-1";
const offer = (id: string, price: number, unit: string) => ({
  supplier_price_id: id, supplier_name: id, unit, currency: "EUR", unit_price_cents: price, adjusted_unit_price_cents: price,
}) as SupplierComparisonAlternative;

async function hintFor(line: Partial<Line>, alternatives: SupplierComparisonAlternative[]) {
  const item = { id: LINE, item_type: "line", unit_code: null, description: null, ...line } as Line;
  const { result } = renderHook(() => useEstimateSupplierComparison({
    versionId: "version-1", estimateCurrency: "EUR", itemById: new Map([[LINE, item]]), isReadOnly: false,
    fetchSupplierComparison: async () => ({ item_id: LINE, best_supplier_price_id: null, selected_supplier_price_id: null, alternatives }),
    onPatchItemWithSuggestionTracking: vi.fn(),
  }));
  await act(async () => { result.current.openSupplierComparisonPanel(LINE); });
  return result.current.bestSupplierPriceIdByItemId[LINE] ?? null;
}

beforeEach(() => { engine.v3 = false; });

it("ne signale un meilleur prix que s’il coûte moins au centime du moteur du devis", async () => {
  // 0,5 × 2,01 € = 1,005 € : 1,00 € au pair, 1,01 € au demi supérieur, le coût retenu (0,5 × 2,02 €).
  const line = { quantity: 0.5, description: "m²", unit_price_ht_cents: 202, selected_supplier_price_id: "retenue" };
  expect(await hintFor(line, [offer("Nord", 201, "m²")])).toBe("Nord");
  engine.v3 = true;
  expect(await hintFor({ ...line, unit_code: "m2" }, [offer("Nord", 201, "m²")])).toBeNull();
});

it("reprend la comparaison si le routeur suspend l’éditeur pendant la lecture", async () => {
  const response = (id: string) => ({
    item_id: LINE, best_supplier_price_id: id, selected_supplier_price_id: null,
    alternatives: [offer(id, 4200, "u")],
  });
  const pending = Promise.withResolvers<ReturnType<typeof response>>();
  const read = vi.fn<ReadComparison>()
    .mockResolvedValue(response("actualisée"))
    .mockReturnValueOnce(pending.promise);
  const item = { id: LINE, item_type: "line", quantity: 2, description: "u" } as Line;
  const items = new Map([[LINE, item]]);
  const patch = vi.fn();
  function Editor() {
    const state = useEstimateSupplierComparison({
      versionId: "version-1", estimateCurrency: "EUR", itemById: items, isReadOnly: false,
      fetchSupplierComparison: read, onPatchItemWithSuggestionTracking: patch,
    });
    return <button onClick={() => state.openSupplierComparisonPanel(LINE)}>
      {state.isSupplierComparisonLoading ? "attente" : state.activeSupplierComparison?.best_supplier_price_id ?? "ouvrir"}
    </button>;
  }
  const display = (visible: boolean) => <Activity mode={visible ? "visible" : "hidden"}><Editor /></Activity>;
  const page = render(display(true));
  await act(async () => { page.getByText("ouvrir").click(); });
  expect(page.getByText("attente")).toBeTruthy();
  page.rerender(display(false));
  expect(read.mock.calls[0][2].aborted).toBe(true);
  await act(async () => { page.rerender(display(true)); });
  await act(async () => { pending.resolve(response("obsolète")); });
  expect(page.getByText("actualisée")).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(2);
  expect(patch).not.toHaveBeenCalled();
});

it("annule la lecture à la fermeture ou au changement de version sans rouvrir le panneau", async () => {
  const late = Promise.withResolvers<Awaited<ReturnType<ReadComparison>>>();
  const read = vi.fn<ReadComparison>().mockReturnValue(late.promise);
  const item = { id: LINE, item_type: "line", quantity: 2, description: "u" } as Line;
  const { result, rerender } = renderHook((versionId: string) => useEstimateSupplierComparison({
    versionId, estimateCurrency: "EUR", itemById: new Map([[LINE, item]]), isReadOnly: false,
    fetchSupplierComparison: read, onPatchItemWithSuggestionTracking: vi.fn(),
  }), { initialProps: "v1" });
  act(() => result.current.openSupplierComparisonPanel(LINE));
  act(() => result.current.handleCloseSupplierComparisonPanel());
  expect(read.mock.calls[0][2].aborted).toBe(true);
  act(() => result.current.openSupplierComparisonPanel(LINE));
  rerender("v2");
  expect(read.mock.calls[1][2].aborted).toBe(true);
  await act(async () => { late.reject(new Error("ancienne version")); });
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.current.activeSupplierComparisonItem).toBeNull();
  expect(result.current.supplierComparisonError).toBeNull();
  expect(result.current.isSupplierComparisonLoading).toBe(false);
});

it("autorise seulement une offre de la dernière lecture aboutie du panneau", async () => {
  const old = offer("azur", 4200, "u");
  const refreshed = offer("azur", 4700, "u");
  const data = (choice: typeof old) => ({
    item_id: LINE, best_supplier_price_id: "azur", selected_supplier_price_id: null, alternatives: [choice],
  });
  const refresh = Promise.withResolvers<Awaited<ReturnType<ReadComparison>>>();
  const read = vi.fn<ReadComparison>().mockResolvedValueOnce(data(old))
    .mockReturnValueOnce(refresh.promise).mockResolvedValueOnce(data(refreshed));
  const patch = vi.fn();
  const item = { id: LINE, item_type: "line", quantity: 2, description: "u" } as Line;
  const { result } = renderHook(() => useEstimateSupplierComparison({
    versionId: "v1", estimateCurrency: "EUR", itemById: new Map([[LINE, item]]), isReadOnly: false,
    fetchSupplierComparison: read, onPatchItemWithSuggestionTracking: patch,
  }));
  await act(async () => result.current.openSupplierComparisonPanel(LINE));
  expect(result.current.activeSupplierComparison?.alternatives).toEqual([old]);
  act(() => result.current.handleCloseSupplierComparisonPanel());
  act(() => result.current.openSupplierComparisonPanel(LINE));
  act(() => result.current.handleSelectSupplierComparisonAlternative(old));
  expect(patch).not.toHaveBeenCalled();
  await act(async () => refresh.reject(new Error("Tarifs indisponibles")));
  expect(result.current.supplierComparisonError).toBe("Tarifs indisponibles");
  expect(result.current.activeSupplierComparison).toBeNull();
  act(() => result.current.handleSelectSupplierComparisonAlternative(old));
  expect(patch).not.toHaveBeenCalled();
  await act(async () => result.current.openSupplierComparisonPanel(LINE));
  act(() => result.current.handleSelectSupplierComparisonAlternative(old));
  expect(patch).not.toHaveBeenCalled();
  act(() => result.current.handleSelectSupplierComparisonAlternative(refreshed));
  expect(patch).toHaveBeenCalledExactlyOnceWith(
    LINE, expect.objectContaining({ unit_price_ht_cents: 4700 }), { persist: true }
  );
});
