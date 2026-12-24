import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/price-proposal-client", () => ({ previewEstimatePriceProposals: vi.fn() }));
vi.mock("@/lib/browser-download", () => ({ downloadBlob: vi.fn() }));

import { PriceProposalDialog } from "@/components/estimates/PriceProposalDialog";
import { downloadBlob } from "@/lib/browser-download";
import { previewEstimatePriceProposals } from "@/lib/estimates/price-proposal-client";
import type { PriceProposalApplyInput, PriceProposalPreview, PriceProposalView } from "@/lib/estimates/price-proposal-contracts";

// L'écran de revue (TI-808), données fictives : seules les propositions de confiance élevée sont cochées d'office, jamais
// une fourniture seule qui ne compte aucune pose ; rien n'est envoyé avant « Appliquer », et ce qui est envoyé est le prix
// montré, sous une même clé tant que la demande ne change pas.

const UPDATED_AT = "2026-12-09T08:00:00Z";
const id = (index: number) => `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const offer = (patch: Partial<PriceProposalView>): PriceProposalView => ({
  proposal_id: `offer:${id(900)}`, source: "supplier_offer", confidence: "high", exact: true, score: 1, differences: [],
  designation: "Coude cuivre 90° DN 20", supply_cost_cents: 245, hours_per_unit: null, pu_ht_cents: 319, line_gross_ht_cents: 3828,
  scope: "supply_only", price_date: "2026-11-30T08:00:00Z", is_stale: false, supplier_name: "Négoce Fictif",
  supplier_reference: "NF-20", product_reference: "ART-001", transport_mode: null, origin_estimate: null,
  explicit_choice_required: false, ...patch,
});

const PREVIEW: PriceProposalPreview = {
  version: { id: id(1), updated_at: UPDATED_AT, total_ht_cents: 100000, currency: "EUR" },
  searched_line_count: 4,
  lines: [
    { line_id: id(11), title: "Coude cuivre 90° DN 20", unit_code: "u", quantity: 12, section_path: ["Chaufferie"],
      line_nature: "supply_only", current_gross_ht_cents: 0, proposals: [offer({})] },
    { line_id: id(14), title: "Vanne d'arrêt laiton DN 20", unit_code: "u", quantity: 3, section_path: ["Chaufferie"], line_nature: null,
      current_gross_ht_cents: 0, proposals: [offer({ proposal_id: `offer:${id(902)}`, designation: "Vanne d'arrêt laiton DN 20",
        supply_cost_cents: 1200, pu_ht_cents: 1560, line_gross_ht_cents: 4680, explicit_choice_required: true })] },
    { line_id: id(12), title: "Té égal cuivre DN 20", unit_code: "u", quantity: 4, section_path: ["Chaufferie"], line_nature: null,
      current_gross_ht_cents: 0, proposals: [offer({ proposal_id: `estimate-line:${id(901)}`, source: "previous_estimate",
        confidence: "medium", exact: false, score: 0.85, designation: "Té cuivre DN 20", supply_cost_cents: 410, hours_per_unit: 0.4,
        pu_ht_cents: 2650, line_gross_ht_cents: 10600, scope: "supply_and_labor", supplier_name: null,
        origin_estimate: { version_id: id(2), project_name: "Résidence Fictive", version_number: 3, status: "accepted", sold_pu_ht_cents: 2700 },
        differences: ["Mots absents de la référence : egal"] })] },
    { line_id: id(13), title: "Clapet anti-pollution EA DN 25", unit_code: "u", quantity: 2, section_path: ["Chaufferie"],
      line_nature: null, current_gross_ht_cents: 0, proposals: [] },
  ],
  sources: { catalogue_searches: 4, catalogue_failures: 0, unreadable_previous_estimates: 0, previous_estimates: [
    { version_id: id(2), project_name: "Résidence Fictive", version_number: 3, status: "accepted" },
  ] },
};

async function open(preview: PriceProposalPreview = PREVIEW) {
  const user = userEvent.setup();
  const onConfirm = vi.fn<(input: PriceProposalApplyInput) => Promise<void>>(async () => undefined);
  const onClose = vi.fn();
  vi.mocked(previewEstimatePriceProposals).mockResolvedValue(preview);
  render(<PriceProposalDialog isOpen targetVersionId={id(1)} onClose={onClose} prepareSearch={async () => true} onConfirm={onConfirm} />);
  await screen.findByTestId("price-proposal-summary");
  return { user, onConfirm, onClose };
}

beforeEach(() => {
  vi.mocked(previewEstimatePriceProposals).mockReset();
  vi.mocked(downloadBlob).mockReset();
});

describe("PriceProposalDialog", () => {
  it("offers a return to the grid instead of applying an empty proposal", async () => {
    const { user, onClose, onConfirm } = await open({ ...PREVIEW, searched_line_count: 1, lines: [PREVIEW.lines[3]!] });
    expect(screen.getByText("Aucune source de prix comparable")).toBeVisible();
    expect(screen.queryByTestId("price-proposal-apply")).toBeNull();
    expect(screen.queryByTestId("price-proposal-impact")).toBeNull();
    expect(screen.queryByRole("link", { name: "Créer une référence" })).toBeNull();
    expect(screen.getByTestId("price-proposal-export-csv")).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Saisir dans la grille" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("checks only high-confidence prices and shows their source, content and impact", async () => {
    const { onConfirm } = await open();
    expect(screen.getByTestId("price-proposal-summary")).toHaveTextContent("4 lignes sans prix · 3 avec un prix proposé · 1 sans prix comparable");
    expect(screen.getByRole("checkbox", { name: "Appliquer le prix proposé pour « Coude cuivre 90° DN 20 »" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Appliquer le prix proposé pour « Té égal cuivre DN 20 »" })).not.toBeChecked();
    expect(screen.getByTestId("price-proposal-impact")).toHaveTextContent("1 prix coché : +38,28 € HT");
    const elbow = screen.getAllByTestId("price-proposal-row").find((entry) => entry.dataset.lineId === id(11))!;
    expect(within(elbow).getByText(/Offre Négoce Fictif réf\. NF-20 du 30\/11\/2026/)).toBeInTheDocument();
    expect(screen.getByText(/Devis accepté « Résidence Fictive » v3/)).toBeInTheDocument();
    const unpriced = screen.getAllByTestId("price-proposal-group").find((group) => group.dataset.group === "none")!;
    expect(within(unpriced).getAllByText(/Aucun prix comparable/)).toHaveLength(1);
    expect(within(elbow).queryByText(/Confiance/)).toBeNull();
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
    expect(screen.getByRole("heading", { name: "Lignes à consulter (3 articles)" })).toBeInTheDocument();
    await user.click(screen.getByTestId("price-proposal-export-csv"));
    expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), "lignes-a-consulter.csv");
  });

  it("never checks a supply-only price that counts no installation, neither at opening nor with « Tout accepter »", async () => {
    const { user, onConfirm } = await open();
    const valve = screen.getByRole("checkbox", { name: "Appliquer le prix proposé pour « Vanne d'arrêt laiton DN 20 »" });
    expect(valve).not.toBeChecked();
    const row = screen.getAllByTestId("price-proposal-row").find((entry) => entry.dataset.lineId === id(14))!;
    expect(within(row).getByTestId("price-proposal-supply-only")).toHaveTextContent("Fourniture seule : aucune pose comptée");
    const high = screen.getAllByTestId("price-proposal-group").find((group) => group.dataset.group === "high")!;
    await user.click(within(high).getByRole("button", { name: "Tout accepter" }));
    expect(valve).not.toBeChecked();
    await user.click(valve);
    await user.click(screen.getByTestId("price-proposal-apply"));
    expect(onConfirm.mock.calls[0]![0].selections.map((selection) => selection.line_id)).toEqual([id(11), id(14)]);
  });

  it("keeps the same operation key while the request does not change", async () => {
    const { user, onConfirm } = await open();
    onConfirm.mockRejectedValueOnce(new Error("Réponse perdue.")).mockRejectedValueOnce(new Error("Réponse perdue."));
    await user.click(screen.getByTestId("price-proposal-apply"));
    await user.click(screen.getByTestId("price-proposal-apply"));
    const [first, second] = onConfirm.mock.calls.map(([input]) => input.operation_key);
    expect(second).toBe(first);
    await user.click(screen.getByRole("checkbox", { name: "Appliquer le prix proposé pour « Té égal cuivre DN 20 »" }));
    await user.click(screen.getByTestId("price-proposal-apply"));
    expect(onConfirm.mock.calls[2]![0].operation_key).not.toBe(first);
  });

  it("shows amounts in the draft's currency and says when the search is partial", async () => {
    await open({ ...PREVIEW, version: { ...PREVIEW.version, currency: "USD" },
      sources: { ...PREVIEW.sources, unreadable_previous_estimates: 2 } });
    expect(screen.getByTestId("price-proposal-impact")).toHaveTextContent("$38.28");
    expect(screen.getByTestId("price-proposal-impact")).not.toHaveTextContent("€");
    expect(screen.getByTestId("price-proposal-partial")).toHaveTextContent("Recherche partielle : 2 sources illisibles");
  });
});
