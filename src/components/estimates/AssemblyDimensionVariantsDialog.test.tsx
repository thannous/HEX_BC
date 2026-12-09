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
      created: [{ id: "kit-15", name: "Réseau fictif DN15", dimension: "DN15" }],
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
      created: [{ id: "kit-15", name: "Réseau fictif DN15", dimension: "DN15" }],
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
});
