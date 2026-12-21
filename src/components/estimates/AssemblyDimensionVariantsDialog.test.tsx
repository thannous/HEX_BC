import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/assembly-dimension-variants-client", () => ({
  fetchDimensionVariantProposal: vi.fn(),
  createDimensionVariants: vi.fn(),
}));

import { AssemblyDimensionVariantsDialog } from "@/components/estimates/AssemblyDimensionVariantsDialog";
import {
  proposeDimensionVariants,
  type VariantArticle,
  type VariantModelLine,
} from "@/lib/estimates/assembly-dimension-variants";
import {
  createDimensionVariants,
  fetchDimensionVariantProposal,
} from "@/lib/estimates/assembly-dimension-variants-client";

// Fictional kit: a tube in DN20 (siblings in DN15 and DN25), a collar without sibling, a support without size.
function article(id: string, overrides: Partial<VariantArticle>): VariantArticle {
  return {
    id, reference: null, workbook_source_reference: null, designation: "Article fictif", material: "Acier fictif",
    dimensions: null, unit: "u", unit_price_cents: 100, reference_price_validation_id: "validation",
    labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null, ...overrides,
  };
}
const tube = (size: string, cents: number) => article(`tube-${size}`, {
  reference: `TUB-${size}`, workbook_source_reference: `Tub.FICT.${size}`, designation: `Tube fictif DN${size}`,
  dimensions: `DN${size}`, unit: "ml", unit_price_cents: cents,
});
const collar = article("collar", { designation: "Collier fictif DN20", dimensions: "DN20" });
const support = article("support", { designation: "Support fictif", unit_price_cents: 300 });

function line(id: string, overrides: Partial<VariantModelLine>): VariantModelLine {
  return {
    id, position: 1, title: "Ligne", unit: "u", cost_type: "material", default_quantity: 1, h_mo: 0, k_fo: 1, k_mo: 1,
    labor_role_id: null, supply_type_id: null, unit_cost_ht_cents: 0, loss_coeff_bp: 0, yield_value: null,
    yield_unit: null, source_metadata: {}, product_id: null, ...overrides,
  };
}
const lines = [
  line("line-tube", { position: 1, title: "Tube fictif DN20", product_id: "tube-20", default_quantity: 2, unit_cost_ht_cents: 200 }),
  line("line-collar", { position: 2, title: "Collier fictif DN20", product_id: "collar", unit_cost_ht_cents: 100 }),
  line("line-support", { position: 3, title: "Support fictif", product_id: "support", unit_cost_ht_cents: 300 }),
];
const proposal = proposeDimensionVariants({
  model: { id: "model", name: "Réseau fictif DN20" },
  lines,
  modelArticles: new Map([tube("20", 200), collar, support].map((entry) => [entry.id, entry])),
  pool: [tube("15", 150), tube("20", 200), tube("25", 250)],
  takenNames: new Set(["Réseau fictif DN25"]),
});

function renderDialog() {
  const onCreated = vi.fn();
  const onClose = vi.fn();
  render(
    <AssemblyDimensionVariantsDialog
      assembly={{ id: "model", name: "Réseau fictif DN20" }}
      laborRoles={[]}
      onClose={onClose}
      onCreated={onCreated}
    />
  );
  return { onCreated, onClose };
}

beforeEach(() => {
  vi.mocked(fetchDimensionVariantProposal).mockResolvedValue(proposal);
  vi.mocked(createDimensionVariants).mockResolvedValue({ created: [], not_created: [] });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AssemblyDimensionVariantsDialog", () => {
  it("uses the transport of the replacement article for automatic K FO in each size", async () => {
    vi.mocked(fetchDimensionVariantProposal).mockResolvedValue({
      ...proposal,
      model_lines: proposal.model_lines.map(row => row.id !== "line-tube" ? row : {
        ...row, supply_type_id: "family", k_fo: 1.2, source_metadata: { k_fo_manual: false },
      }),
      articles: proposal.articles.map(a => ({ ...a, reference_transport_mode: "included" })),
    });
    render(<AssemblyDimensionVariantsDialog assembly={{ id: "model", name: "Réseau fictif DN20" }}
      laborRoles={[]} onClose={vi.fn()} onCreated={vi.fn()}
      supplyTypes={[{ id: "family", name: "Tube", default_fo_provision: 1.2, transport_fo_coefficient: 1.05 }]} />);
    const grid = await screen.findByRole("table", { name: /Lignes du kit par dimension/ });
    expect(within(grid).getByText(/6,15\s€/)).toBeTruthy();
  });

  it("shows one column per size with the article found, the cells to choose and each kit's cost", async () => {
    renderDialog();
    const grid = await screen.findByRole("table", { name: /Lignes du kit par dimension/ });

    expect(within(grid).getByRole("columnheader", { name: /DN15/ })).toBeTruthy();
    expect(within(grid).getByText("TUB-25")).toBeTruthy();
    expect(within(grid).getAllByText("À choisir")).toHaveLength(2);
    expect(within(grid).getAllByText("Identique au modèle")).toHaveLength(2);
    // DN15: 2 × 1,50 € + 1 free line at 0 + 3,00 € = 6,00 €.
    expect(within(grid).getByText(/6,00\s€/)).toBeTruthy();
    expect(screen.getByText("Un ouvrage porte déjà ce nom : ce kit ne sera pas créé.")).toBeTruthy();
    expect(within(grid).getAllByText("à compléter")).toHaveLength(2);
    expect(screen.getByText("2 cases sans article, 0 quantité modifiée dans les kits à créer.")).toBeTruthy();
  });

  it("sends the kits kept, a modified quantity and a cell left to choose", async () => {
    const user = userEvent.setup();
    vi.mocked(createDimensionVariants).mockResolvedValue({
      created: [{ id: "kit-15", name: "Réseau fictif DN15", dimension: "DN15", rounded_hours: [] }],
      not_created: [],
    });
    const { onCreated } = renderDialog();
    await screen.findByRole("table", { name: /Lignes du kit par dimension/ });

    await user.click(screen.getByRole("checkbox", { name: "Créer le kit DN25" }));
    const quantity = screen.getByRole("textbox", { name: "Quantité, ligne 1, DN15" });
    await user.clear(quantity);
    await user.type(quantity, "3,5");
    expect(quantity.closest("td")?.getAttribute("data-modified")).toBe("true");

    await user.click(screen.getByRole("button", { name: "Créer 1 kit" }));

    await waitFor(() => expect(createDimensionVariants).toHaveBeenCalledTimes(1));
    expect(createDimensionVariants).toHaveBeenCalledWith("model", {
      kits: [{
        dimension: "DN15",
        name: "Réseau fictif DN15",
        lines: [
          { model_item_id: "line-tube", product_id: "tube-15", quantity: 3.5 },
          { model_item_id: "line-collar", product_id: null, quantity: 1 },
          { model_item_id: "line-support", product_id: "support", quantity: 1 },
        ],
      }],
    });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({
      created: [{ id: "kit-15", name: "Réseau fictif DN15", dimension: "DN15", rounded_hours: [] }],
      not_created: [],
    }));
  });

  it("lets a cell to choose keep the model's article", async () => {
    const user = userEvent.setup();
    renderDialog();
    await screen.findByRole("table", { name: /Lignes du kit par dimension/ });

    await user.click(screen.getByRole("button", { name: "Choisir l’article, ligne 2, DN15" }));
    await user.click(screen.getByRole("button", { name: /Garder l’article du modèle/ }));
    await user.click(screen.getByRole("checkbox", { name: "Créer le kit DN25" }));
    await user.click(screen.getByRole("button", { name: "Créer 1 kit" }));

    await waitFor(() => expect(createDimensionVariants).toHaveBeenCalledTimes(1));
    const [, input] = vi.mocked(createDimensionVariants).mock.calls[0];
    expect(input.kits[0].lines[1]).toEqual({ model_item_id: "line-collar", product_id: "collar", quantity: 1 });
  });

  it("explains why the kit cannot be declined", async () => {
    vi.mocked(fetchDimensionVariantProposal).mockResolvedValue({
      ...proposal,
      dimensions: [],
      unavailable_reason: "La dimension du kit ne se déduit pas : aucune ligne n’est liée à un article qui porte une dimension.",
    });
    renderDialog();
    expect(await screen.findByText(/aucune ligne n’est liée à un article/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Créer/ })).toBeNull();
  });

  describe("after review: a false sibling is worse than a cell to choose", () => {
    const valve = (size: string) => article(`valve-${size}`, {
      reference: `ROB-${size}`, workbook_source_reference: `Rob.FICT.${size}`, designation: `Robinet fictif DN${size}`, dimensions: `DN${size}`,
    });
    const withValve = [...lines, line("line-valve", { position: 4, title: "Robinet fictif DN15", product_id: "valve-15", unit_cost_ht_cents: 100 })];
    const valveProposal = proposeDimensionVariants({
      model: { id: "model", name: "Réseau fictif DN20" },
      lines: withValve,
      modelArticles: new Map([tube("20", 200), collar, support, valve("15")].map((entry) => [entry.id, entry])),
      pool: [tube("15", 150), tube("20", 200), tube("25", 250), valve("15"), valve("20"), valve("25")],
      takenNames: new Set(),
    });

    it("keeps the model's article of another size by default, flags it and counts it to check", async () => {
      const user = userEvent.setup();
      vi.mocked(fetchDimensionVariantProposal).mockResolvedValue(valveProposal);
      renderDialog();
      const grid = await screen.findByRole("table", { name: /Lignes du kit par dimension/ });

      expect(within(grid).getAllByText("Article du modèle, autre dimension")).toHaveLength(2);
      expect(within(grid).getAllByText("ROB-15")).toHaveLength(2);
      // Not a cell to choose: only the collar's are.
      expect(within(grid).getAllByText("À choisir")).toHaveLength(2);
      expect(screen.getByText("2 cases sans article, 2 cases à vérifier (article du modèle, autre dimension), 0 quantité modifiée dans les kits à créer.")).toBeTruthy();

      await user.click(screen.getByRole("button", { name: "Changer l’article, ligne 4, DN25" }));
      await user.click(screen.getByRole("button", { name: /Robinet fictif DN25 \(ROB-25\)/ }));
      expect(within(grid).getAllByText("Article du modèle, autre dimension")).toHaveLength(1);

      await user.click(screen.getByRole("button", { name: "Créer 2 kits" }));
      await waitFor(() => expect(createDimensionVariants).toHaveBeenCalledTimes(1));
      const [, input] = vi.mocked(createDimensionVariants).mock.calls[0];
      expect(input.kits.map((kit) => kit.lines[3])).toEqual([
        { model_item_id: "line-valve", product_id: "valve-15", quantity: 1 },
        { model_item_id: "line-valve", product_id: "valve-25", quantity: 1 },
      ]);
    });

    it("says the sub-ouvrages are repeated as they are and left out of the cost, and explains the zero hours in the cell", async () => {
      const user = userEvent.setup();
      vi.mocked(fetchDimensionVariantProposal).mockResolvedValue({
        ...proposal,
        articles: proposal.articles.map((entry) => (entry.id === "tube-25" ? { ...entry, labor_hours_per_unit: 0.3333 } : entry)),
        members: [{ child_assembly_id: "child", name: "Calorifuge fictif DN20", quantity: 2 }],
      });
      renderDialog();
      await screen.findByRole("table", { name: /Lignes du kit par dimension/ });

      expect(screen.getByText("Sous-ouvrages repris tels quels dans chaque kit : Calorifuge fictif DN20 (× 2). Le déboursé affiché ne les compte pas.")).toBeTruthy();
      const note = "Avec une quantité nulle, le temps de pose total est de 0 h. Les heures par unité sont conservées.";
      const quantity = screen.getByRole("textbox", { name: "Quantité, ligne 1, DN25" });
      // Rounded for 2,5, the hours keep their hours per unit: nothing to say. At 0 the total is zero and the rate is kept.
      await user.clear(quantity);
      await user.type(quantity, "2,5");
      expect(quantity.closest("td")?.textContent).not.toContain("Temps MO");
      expect(screen.queryByText(note)).toBeNull();
      await user.clear(quantity);
      await user.type(quantity, "0");
      expect(quantity.closest("td")?.textContent).toContain(note);
    });

    it("leaves to choose again a line a previous variant left to choose", async () => {
      const variantLines = [
        line("line-tube", { position: 1, title: "Tube fictif DN25", product_id: "tube-25", default_quantity: 2 }),
        line("line-free", {
          position: 2, title: "Collier fictif DN20 – DN25", product_id: null, unit_cost_ht_cents: 0,
          source_metadata: { kind: "assembly_dimension_variant_line", dimension: "DN25", article_to_choose: true },
        }),
      ];
      vi.mocked(fetchDimensionVariantProposal).mockResolvedValue(proposeDimensionVariants({
        model: { id: "variant", name: "Réseau fictif DN25" },
        lines: variantLines,
        modelArticles: new Map([["tube-25", tube("25", 250)]]),
        pool: [tube("20", 200), tube("25", 250)],
        takenNames: new Set(),
      }));
      renderDialog();
      const grid = await screen.findByRole("table", { name: /Lignes du kit par dimension/ });
      expect(within(grid).getAllByText("À choisir")).toHaveLength(1);
      expect(screen.getByText("1 case sans article, 0 quantité modifiée dans les kits à créer.")).toBeTruthy();
    });
  });
});
