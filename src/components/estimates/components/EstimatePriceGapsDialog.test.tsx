import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import EstimatePriceGapsDialog from "@/components/estimates/components/EstimatePriceGapsDialog";
import { EstimateV3GridProvider } from "@/components/estimates/v3/V3LineCells";
import type { PriceGapItem } from "@/lib/estimates/price-gaps";

vi.mock("@/lib/estimates/price-gap-actions", () => ({
  readPriceGapReasons: vi.fn(async () => ({ data: [], error: null })),
  savePriceGapReason: vi.fn(),
}));

afterEach(() => cleanup());

function line(id: string, patch: Partial<PriceGapItem> = {}): PriceGapItem {
  return { id, version_id: "devis", item_type: "line", title: "Tube PVC DN 40", unit_code: "ml",
    parent_id: null, line_nature: "supply_only", product_id: null, quantity: 3, pricing_status: "priced",
    unit_price_ht_cents: 1500, pu_ht_cents: 1800, ...patch } as PriceGapItem;
}

function renderSummary(items: PriceGapItem[]) {
  render(<EstimatePriceGapsDialog items={items} versionId="devis" currency="EUR" v3 readOnly={false} numbers={{}} onClose={vi.fn()} />);
  const summary = screen.getByTestId("estimate-price-gap-summary");
  return { summary, text: (summary.textContent ?? "").replace(/\s+/gu, " ") };
}

// TI-855: « Aucun écart de prix » read as a passed control on a quote where nothing could be compared.
describe("EstimatePriceGapsDialog", () => {
  it("says a single-line quote has nothing to compare, never that it has no gap", () => {
    const { summary, text } = renderSummary([line("a")]);

    expect(summary.dataset.comparisons).toBe("0");
    expect(text).toBe("Aucun poste comparable1 poste chiffré");
    expect(screen.queryByText(/Aucun écart/u)).toBeNull();
  });

  it("counts the comparisons made, the lines they read and their gaps", async () => {
    const { summary, text } = renderSummary([line("a"), line("b", { pu_ht_cents: 2400 }),
      line("c", { title: "Collier DN 40", unit_code: "u" }), line("d", { title: "Collier DN 40", unit_code: "u" }),
      line("e", { title: "Tube PVC DN 50" })]);

    expect(summary.dataset.comparisons).toBe("2");
    expect(text).toBe("Rapprochements2Postes comparés4/5Écarts1");
    // The gap itself keeps its two lines under the counts.
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    // The saved reasons are read after the first paint: let that read settle before the test ends.
    await waitFor(() => expect(screen.queryByText("Lecture du motif…")).toBeNull());
  });

  it("flags the lines left out for want of data beside the comparisons made", () => {
    const { summary, text } = renderSummary([line("a"), line("b"), line("c", { unit_price_ht_cents: 0 }), line("d", { unit_code: null })]);

    expect(text).toContain("Rapprochements1Postes comparés2/4Écarts0");
    const shortfalls = within(summary).getByTestId("estimate-price-gap-shortfalls");
    expect(shortfalls.textContent).toBe("Données insuffisantes1 sans coût de fourniture1 sans unité");
  });

  it("does not call the sale prices missing when the frozen amounts of an issued version are unavailable", () => {
    const dialog = <EstimatePriceGapsDialog items={[line("a", { pu_ht_cents: null })]} versionId="devis" currency="EUR" v3 readOnly numbers={{}} onClose={vi.fn()} />;
    const { rerender } = render(<EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [] }}>{dialog}</EstimateV3GridProvider>);
    expect(screen.getByText("1 sans prix de vente")).toBeInTheDocument();
    rerender(<EstimateV3GridProvider value={{ lines: new Map(), allowedTaxRatesBp: [], isFrozen: true, amountsUnavailable: true }}>{dialog}</EstimateV3GridProvider>);
    expect(screen.queryByText("1 sans prix de vente")).toBeNull();
  });
});
