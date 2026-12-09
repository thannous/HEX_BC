import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/price-proposal-client", () => ({ previewEstimatePriceProposals: vi.fn() }));
vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

import { PriceProposalDialog } from "@/components/estimates/PriceProposalDialog";
import { downloadBlob } from "@/lib/browser-download";
import { previewEstimatePriceProposals } from "@/lib/estimates/price-proposal-client";
import type { PriceProposalPreview, PriceProposalView } from "@/lib/estimates/price-proposal-contracts";

// L'écran de revue (TI-808), données fictives : seules les propositions de confiance élevée sont cochées d'office,
// rien n'est envoyé avant « Appliquer », et ce qui est envoyé est le prix montré.

const UPDATED_AT = "2026-12-09T08:00:00Z";
const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const offer = (patch: Partial<PriceProposalView>): PriceProposalView => ({
  proposal_id: `offer:${id(900)}`, source: "supplier_offer", confidence: "high", exact: true, score: 1, differences: [],
  designation: "Coude cuivre 90° DN 20", supply_cost_cents: 245, hours_per_unit: null, pu_ht_cents: 319, line_gross_ht_cents: 3828,
  scope: "supply_only", price_date: "2026-11-30T08:00:00Z", is_stale: false, supplier_name: "Négoce Fictif",
  supplier_reference: "NF-20", product_reference: "ART-001", transport_mode: null, origin_estimate: null, ...patch,
});

const PREVIEW: PriceProposalPreview = {
  version: { id: id(1), updated_at: UPDATED_AT, total_ht_cents: 100000, currency: "EUR" },
  searched_line_count: 3,
  lines: [
    { line_id: id(11), title: "Coude cuivre 90° DN 20", unit_code: "u", quantity: 12, section_path: ["Chaufferie"], line_nature: null,
      current_gross_ht_cents: 0, proposals: [offer({})] },
    { line_id: id(12), title: "Té égal cuivre DN 20", unit_code: "u", quantity: 4, section_path: ["Chaufferie"], line_nature: null,
      current_gross_ht_cents: 0, proposals: [offer({ proposal_id: `estimate-line:${id(901)}`, source: "previous_estimate",
        confidence: "medium", exact: false, score: 0.85, designation: "Té cuivre DN 20", supply_cost_cents: 410, hours_per_unit: 0.4,
        pu_ht_cents: 2650, line_gross_ht_cents: 10600, scope: "supply_and_labor", supplier_name: null,
        origin_estimate: { version_id: id(2), project_name: "Résidence Fictive", version_number: 3, status: "accepted", sold_pu_ht_cents: 2700 },
        differences: ["Mots absents de la référence : egal"] })] },
    { line_id: id(13), title: "Clapet anti-pollution EA DN 25", unit_code: "u", quantity: 2, section_path: ["Chaufferie"],
      line_nature: null, current_gross_ht_cents: 0, proposals: [] },
  ],
  sources: { catalogue_searches: 3, catalogue_failures: 0, previous_estimates: [
    { version_id: id(2), project_name: "Résidence Fictive", version_number: 3, status: "accepted" },
  ] },
};

async function open() {
  const user = userEvent.setup();
  const onConfirm = vi.fn(async () => undefined);
  const onClose = vi.fn();
  vi.mocked(previewEstimatePriceProposals).mockResolvedValue(PREVIEW);
  render(<PriceProposalDialog isOpen targetVersionId={id(1)} onClose={onClose} prepareSearch={async () => true} onConfirm={onConfirm} />);
  await screen.findByTestId("price-proposal-summary");
  return { user, onConfirm, onClose };
}

beforeEach(() => {
  vi.mocked(previewEstimatePriceProposals).mockReset();
  vi.mocked(downloadBlob).mockReset();
});

describe("PriceProposalDialog", () => {
  it("checks only high-confidence prices and shows their source, content and impact", async () => {
    const { onConfirm } = await open();
    expect(screen.getByTestId("price-proposal-summary")).toHaveTextContent("3 lignes sans prix · 2 avec un prix proposé · 1 sans prix comparable");
    expect(screen.getByRole("checkbox", { name: "Appliquer le prix proposé pour « Coude cuivre 90° DN 20 »" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Appliquer le prix proposé pour « Té égal cuivre DN 20 »" })).not.toBeChecked();
    expect(screen.getByTestId("price-proposal-impact")).toHaveTextContent("1 prix coché : +38,28 € HT");
    expect(screen.getByText(/Offre Négoce Fictif réf\. NF-20 du 30\/11\/2026/)).toBeInTheDocument();
    expect(screen.getByText(/Devis accepté « Résidence Fictive » v3/)).toBeInTheDocument();
    expect(screen.getByText("Aucun prix comparable", { selector: "span, div" })).toBeInTheDocument();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("accepts a whole group and sends exactly the prices shown", async () => {
    const { user, onConfirm, onClose } = await open();
    const medium = screen.getAllByTestId("price-proposal-group").find((group) => group.dataset.group === "medium")!;
    await user.click(within(medium).getByRole("button", { name: "Tout accepter" }));
    expect(screen.getByTestId("price-proposal-impact")).toHaveTextContent("2 prix cochés : +144,28 € HT");
    await user.click(screen.getByTestId("price-proposal-apply"));
    expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({
      target_updated_at: UPDATED_AT,
      selections: [
        { line_id: id(11), proposal_id: `offer:${id(900)}`, expected_supply_cost_cents: 245, expected_pu_ht_cents: 319 },
        { line_id: id(12), proposal_id: `estimate-line:${id(901)}`, expected_supply_cost_cents: 410, expected_pu_ht_cents: 2650 },
      ],
    }));
    expect(onClose).toHaveBeenCalled();
  });

  it("exports the lines left without price, grouped by article", async () => {
    const { user } = await open();
    expect(screen.getByRole("heading", { name: "Lignes à consulter (2 articles)" })).toBeInTheDocument();
    await user.click(screen.getByTestId("price-proposal-export-csv"));
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "lignes-a-consulter.csv");
  });
});
