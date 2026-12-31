import { createElement } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AssemblyFilters } from "@/components/estimates/AssemblyColumnFilter";
import { AssemblyLibraryTable } from "@/components/estimates/AssemblyLibraryTable";
import type {
  EstimateAssemblyDetail,
  EstimateAssemblyItem,
  EstimateAssemblySummary,
} from "@/lib/estimates/assemblies-client";

function createAssemblyItem(
  overrides: Partial<EstimateAssemblyItem> = {},
): EstimateAssemblyItem {
  return {
    id: overrides.id ?? "item-test",
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    tenant_id: "tenant-test",
    assembly_id: overrides.assembly_id ?? "assembly-test",
    title: overrides.title ?? "Ligne test",
    unit: overrides.unit ?? "u",
    k_fo: overrides.k_fo ?? 1,
    k_mo: overrides.k_mo ?? 1,
    labor_role_id: overrides.labor_role_id ?? null,
    default_quantity: overrides.default_quantity ?? 1,
    h_mo: overrides.h_mo ?? 0,
    supply_type_id: overrides.supply_type_id ?? null,
    position: overrides.position ?? 1,
    ...overrides,
    cost_type: overrides.cost_type ?? "material",
    unit_cost_ht_cents: overrides.unit_cost_ht_cents ?? 0,
    loss_coeff_bp: overrides.loss_coeff_bp ?? 0,
    yield_value: overrides.yield_value ?? null,
    yield_unit: overrides.yield_unit ?? null,
    source_metadata: overrides.source_metadata ?? {},
    product_id: overrides.product_id ?? null,
  };
}

function createAssemblySummary(): EstimateAssemblySummary {
  return {
    id: "assembly-test",
    name: "Faux plafond",
    description: "Ouvrage compose genere depuis un test",
    createdBy: null,
    createdAt: "2026-07-13T00:00:00.000Z",
    updatedAt: "2026-07-13T00:00:00.000Z",
    itemCount: 2,
  };
}

function createAssemblyDetail(
  summary: EstimateAssemblySummary,
): EstimateAssemblyDetail {
  return {
    ...summary,
    items: [
      createAssemblyItem({
        id: "item-2",
        title: "Materiel de pose - Pose de plaques",
        unit: "m²",
        k_fo: 1.1,
        k_mo: 1.2,
        default_quantity: 12,
        position: 2,
      }),
      createAssemblyItem({
        id: "item-1",
        title: "Main d'oeuvre - Ossature métallique",
        unit: "ml",
        cost_type: "labor",
        k_fo: 1,
        k_mo: 1.05,
        default_quantity: 1,
        h_mo: 10,
        position: 1,
      }),
    ],
  };
}

/** The text of a row's cells, by the header of their column. */
function cells(row: HTMLElement): Record<string, string> {
  const headers = within(row.closest("table")!).getAllByRole("columnheader");
  return Object.fromEntries(within(row).getAllByRole("cell")
    .map((cell, index) => [headers[index]!.textContent!, cell.textContent!.replace(/\s/g, " ")]));
}

describe("AssemblyLibraryTable", () => {
  afterEach(cleanup);

  it("ouvre le même éditeur depuis le nom ou le code sans déplier la composition", async () => {
    const user = userEvent.setup();
    const kit = { ...createAssemblySummary(), referenceCode: "PLAF-10" };
    const onEdit = vi.fn();
    const loadAssembly = vi.fn();
    const props = {
      assemblies: [kit], laborRoles: [], onEdit, loadAssembly,
      onDelete: vi.fn(), onRename: vi.fn(), onDuplicate: vi.fn(),
    };
    const { rerender } = render(<AssemblyLibraryTable {...props} busyAssemblyId={null} />);
    const name = screen.getByRole("button", { name: "Modifier Faux plafond" });
    const code = screen.getByRole("button", { name: "Modifier PLAF-10" });
    await user.click(name);
    code.focus();
    await user.keyboard("{Enter}");
    expect(onEdit.mock.calls).toEqual([[kit], [kit]]);
    expect(loadAssembly).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Afficher le contenu/ })).toHaveAttribute("aria-expanded", "false");
    rerender(<AssemblyLibraryTable {...props} busyAssemblyId="autre-ouvrage" />);
    expect(name).toBeDisabled();
    expect(code).toBeDisabled();
    expect(screen.getByRole("button", { name: "Actions pour Faux plafond" })).toBeDisabled();
  });

  it("remplace immédiatement le détail déplié après une mise à jour", async () => {
    const assembly = createAssemblySummary();
    const initialDetail = createAssemblyDetail(assembly);
    const refreshedDetail: EstimateAssemblyDetail = {
      ...initialDetail,
      updatedAt: "2026-07-14T00:00:00.000Z",
      items: initialDetail.items.map((item) =>
        item.id === "item-1"
          ? { ...item, title: "Main d'oeuvre - Ligne actualisée", h_mo: 7 }
          : item,
      ),
    };
    const loadAssembly = vi.fn().mockResolvedValue(initialDetail);
    const sharedProps = {
      assemblies: [assembly],
      busyAssemblyId: null,
      onEdit: vi.fn(),
      onRename: vi.fn(),
      laborRoles: [],
      onDuplicate: vi.fn(),
      onDelete: vi.fn(),
      loadAssembly,
    };

    const { rerender } = render(
      createElement(AssemblyLibraryTable, sharedProps),
    );

    fireEvent.click(
      screen.getByRole("button", { name: /Afficher le contenu de Faux plafond/i }),
    );
    await screen.findByText("Main-d'œuvre - Ossature métallique");

    rerender(
      createElement(AssemblyLibraryTable, {
        ...sharedProps,
        refreshedAssemblies: {
          [refreshedDetail.id]: refreshedDetail,
        },
      }),
    );

    expect(await screen.findByText("Main-d'œuvre - Ligne actualisée")).toBeVisible();
    expect(screen.getByText("Temps MO total").parentElement).toHaveTextContent(
      "7 h",
    );
    expect(
      screen.queryByText("Main-d'œuvre - Ossature métallique"),
    ).not.toBeInTheDocument();
    expect(loadAssembly).toHaveBeenCalledOnce();
  });

  it("dit qu’un coût historique ne se retrouve pas dans les lignes, et rien pour un ouvrage complet (#1588)", async () => {
    const historic = { ...createAssemblySummary(), unit: "u", directCostCents: 3000, lineCostCents: 0 };
    const complete = { ...historic, id: "assembly-complete", name: "Ouvrage complet", lineCostCents: 3000 };
    render(createElement(AssemblyLibraryTable, {
      assemblies: [historic, complete], busyAssemblyId: null, laborRoles: [], onEdit: vi.fn(), onRename: vi.fn(),
      onDuplicate: vi.fn(), onDelete: vi.fn(),
      loadAssembly: async (id: string) => createAssemblyDetail(id === complete.id ? complete : historic),
    }));
    const cost = (name: string) => cells(screen.getByRole("button", { name: `Modifier ${name}` }).closest("tr")!)["Coût direct"];
    expect(cost("Faux plafond")).toBe("30,00 € / uLignes : 0,00 €");
    expect(cost("Ouvrage complet")).toBe("30,00 € / u");

    fireEvent.click(screen.getByRole("button", { name: "Afficher le contenu de Ouvrage complet" }));
    await screen.findByRole("region", { name: "Lignes de Ouvrage complet" });
    expect(screen.queryByText(/pas le coût enregistré/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Afficher le contenu de Faux plafond" }));
    expect(await screen.findByText(/^Les lignes donnent 0,00\s€, pas le coût enregistré\./)).toBeVisible();
  });

  it("signale les lignes liées à un article sans prix de référence", async () => {
    const assembly = { ...createAssemblySummary(), itemCount: 2, itemsWithoutReferencePrice: 1 };
    const article = {
      id: "product-1",
      reference: "COL-020",
      designation: "Collier fictif",
      unit: "u",
      unit_price_cents: 0,
      has_reference_price: false,
      is_active: true,
    };
    const detail: EstimateAssemblyDetail = {
      ...assembly,
      items: [
        createAssemblyItem({ id: "item-1", title: "Collier fictif", product_id: "product-1", linked_article: article }),
        createAssemblyItem({ id: "item-2", title: "Tube fictif", position: 2, unit_cost_ht_cents: 1234,
          product_id: "product-2", linked_article: { ...article, id: "product-2", reference: "TUB-020", unit_price_cents: 1234, has_reference_price: true } }),
      ],
    };

    render(createElement(AssemblyLibraryTable, {
      assemblies: [assembly],
      busyAssemblyId: null,
      onEdit: vi.fn(),
      onRename: vi.fn(),
      laborRoles: [],
      onDuplicate: vi.fn(),
      onDelete: vi.fn(),
      loadAssembly: vi.fn().mockResolvedValue(detail),
    }));

    expect(screen.getByText("1 sans prix")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Afficher le contenu de Faux plafond/i }));
    expect(await screen.findByText("Sans prix de référence")).toBeVisible();
    expect(screen.getByText("Sans prix")).toBeVisible();
    expect(screen.getByText("TUB-020").parentElement).toHaveTextContent("Prix de référence");
    for (const label of ["Collier fictif", "COL-020"]) {
      const link = screen.getByRole("link", { name: `Modifier l'article ${label} (nouvel onglet)` });
      expect(link).toHaveAttribute("href", "/dashboard/products?product_id=product-1");
      expect(link).toHaveAttribute("target", "_blank");
    }
  });

  it("marque dans le détail la ligne libre qu'une déclinaison a laissée « à choisir »", async () => {
    const assembly = { ...createAssemblySummary(), itemCount: 2, itemsWithoutReferencePrice: 1 };
    const detail: EstimateAssemblyDetail = {
      ...assembly,
      items: [
        createAssemblyItem({
          id: "item-free",
          title: "Collier fictif DN20 – DN25",
          source_metadata: { kind: "assembly_dimension_variant_line", dimension: "DN25", article_to_choose: true },
        }),
        createAssemblyItem({ id: "item-typed", title: "Joint fictif", position: 2, unit_cost_ht_cents: 0 }),
      ],
    };

    render(createElement(AssemblyLibraryTable, {
      assemblies: [assembly],
      busyAssemblyId: null,
      onEdit: vi.fn(),
      onRename: vi.fn(),
      laborRoles: [],
      onDuplicate: vi.fn(),
      onDelete: vi.fn(),
      loadAssembly: vi.fn().mockResolvedValue(detail),
    }));

    fireEvent.click(screen.getByRole("button", { name: /Afficher le contenu de Faux plafond/i }));
    const marker = await screen.findByText("Article à choisir");
    expect(marker).toBeVisible();
    expect(marker.closest("td")).toHaveTextContent("Collier fictif DN20 – DN25");
    expect(marker.closest("td")).toHaveTextContent("Sans prix de référence");
    expect(screen.getAllByText("Article à choisir")).toHaveLength(1);
    expect(screen.getByText("Sans prix")).toBeVisible();
  });

  it("propose de décliner un kit sur d'autres dimensions depuis le menu de la ligne", async () => {
    const user = userEvent.setup();
    const assembly = createAssemblySummary();
    const onDecline = vi.fn();
    render(createElement(AssemblyLibraryTable, {
      assemblies: [assembly],
      busyAssemblyId: null,
      onEdit: vi.fn(),
      onRename: vi.fn(),
      laborRoles: [],
      onDuplicate: vi.fn(),
      onDecline,
      onDelete: vi.fn(),
      loadAssembly: vi.fn(),
    }));

    await user.click(screen.getByRole("button", { name: "Actions pour Faux plafond" }));
    await user.click(await screen.findByRole("menuitem", { name: "Décliner sur d'autres dimensions" }));

    expect(onDecline).toHaveBeenCalledWith(assembly);
  });

  it("sépare les contrôles manuels des alertes et rend la note accessible au clavier et au toucher", async () => {
    const user = userEvent.setup();
    const onReview = vi.fn();
    const assembly: EstimateAssemblySummary = {
      ...createAssemblySummary(), review: {
        state: "review", score: 0, note: "Revoir le support", at: null, composition: true,
        prices: false, time: false, issues: ["Temps inconnu", "Prix manquant"], parents: [],
      },
    };
    render(<AssemblyLibraryTable assemblies={[assembly]} laborRoles={[]} busyAssemblyId={null} onEdit={vi.fn()}
      onRename={vi.fn()} onDuplicate={vi.fn()} onDelete={vi.fn()} onReview={onReview} loadAssembly={vi.fn()} />);
    expect(screen.getByText("À vérifier")).toBeVisible();
    expect(screen.getByText("0/10")).toBeVisible();
    const button = screen.getByRole("button", { name: "Fiabilité de Faux plafond" });
    expect(button).toHaveTextContent("1/3");
    await user.click(button);
    expect(onReview).toHaveBeenCalledWith(assembly);
    const bubble = screen.getByRole("button", { name: "Commentaire interne de Faux plafond" });
    await user.hover(bubble);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Revoir le support");
    await user.click(bubble);
    expect(await screen.findByRole("dialog")).toHaveTextContent("Revoir le support");
  });

  it("signale le coût direct d'un ouvrage auquel il manque un temps ou un prix, pas celui d'un ouvrage complet", () => {
    const review = { state: "draft" as const, score: null, note: "", at: null, composition: false, prices: false, time: false, parents: [] };
    render(<AssemblyLibraryTable laborRoles={[]} busyAssemblyId={null} onEdit={vi.fn()} onRename={vi.fn()} onDuplicate={vi.fn()}
      onDelete={vi.fn()} onReview={vi.fn()} loadAssembly={vi.fn()} assemblies={[
        { ...createAssemblySummary(), id: "partial", review: { ...review, issues: ["Pose · métier ou taux manquant"] } },
        { ...createAssemblySummary(), id: "complete", review: { ...review, issues: [] } },
      ]} />);
    const costs = screen.getAllByRole("button", { name: /^Fiabilité de/ }).map((button) => cells(button.closest("tr")!)["Coût direct"]);
    expect(costs).toEqual([expect.stringContaining("À compléter"), expect.not.stringContaining("À compléter")]);
  });

  it("combine les filtres entre colonnes et retire un intervalle sans effacer les autres", async () => {
    const user = userEvent.setup();
    const onFilter = vi.fn();
    render(<AssemblyLibraryTable assemblies={[]} laborRoles={[]} busyAssemblyId={null} onEdit={vi.fn()}
      onRename={vi.fn()} onDuplicate={vi.fn()} onDelete={vi.fn()} loadAssembly={vi.fn()}
      filters={{ states: ["review"], min: "3", max: "100" }} onFilter={onFilter} hasQuery />);
    await user.click(screen.getByRole("button", { name: "Filtrer par Coût direct" }));
    const min = screen.getByLabelText("Minimum HT (€)");
    await user.clear(min);
    await user.type(min, "110");
    await user.click(screen.getByRole("button", { name: "Appliquer" }));
    expect(screen.getByRole("alert")).toHaveTextContent("minimum dépasse");
    expect(onFilter).not.toHaveBeenCalled();
    await user.clear(min);
    await user.type(min, "12,80");
    await user.click(screen.getByRole("button", { name: "Appliquer" }));
    expect(onFilter).toHaveBeenCalledWith({ states: ["review"], min: "12.80", max: "100" });
    await user.click(screen.getByRole("button", { name: "Filtrer par Coût direct" }));
    await user.click(screen.getByRole("button", { name: "Effacer" }));
    expect(onFilter).toHaveBeenLastCalledWith({ states: ["review"] });
  });

  it("réunit sous « Filtres » la description et les colonnes repliées, et ne touche pas aux autres filtres", async () => {
    const user = userEvent.setup();
    const onFilter = vi.fn();
    render(<AssemblyFilters filters={{ states: ["review"], unit: "ml" }} onFilter={onFilter} />);
    await user.click(screen.getByRole("button", { name: "Filtres" }));
    await user.type(screen.getByLabelText("La description contient"), "cuivre");
    await user.selectOptions(screen.getByLabelText("Note"), "8");
    expect(screen.getByLabelText("Unité exacte")).toHaveValue("ml");
    expect(screen.getByLabelText("Créé du")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Appliquer" }));
    expect(onFilter).toHaveBeenLastCalledWith({ states: ["review"], unit: "ml", description: "cuivre", score: "8" });
    await user.click(screen.getByRole("button", { name: "Filtres" }));
    await user.click(screen.getByRole("button", { name: "Effacer" }));
    expect(onFilter).toHaveBeenLastCalledWith({ states: ["review"] });
  });

  it("montre le code, l'unité et le coût direct de chaque ouvrage", () => {
    const kit = { ...createAssemblySummary(), referenceCode: "K_Fictif_15", unit: "ml", directCostCents: 4714 };
    const bare = { ...createAssemblySummary(), id: "assembly-bare", name: "Ouvrage sans code", unit: null, directCostCents: 0 };
    render(createElement(AssemblyLibraryTable, {
      assemblies: [kit, bare],
      busyAssemblyId: null,
      onEdit: vi.fn(),
      onRename: vi.fn(),
      laborRoles: [],
      onDuplicate: vi.fn(),
      onDelete: vi.fn(),
      loadAssembly: vi.fn(),
    }));

    const [kitRow, bareRow] = screen.getAllByRole("row").slice(1);
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual(
      ["Nom", "Code", "Statut", "Fiabilité", "Note", "Unité", "Coût direct", "Contenu", "Créé le", "Actions"]
    );
    expect(cells(kitRow)).toMatchObject({ Code: "K_Fictif_15", "Unité": "ml", "Coût direct": "47,14 € / ml" });
    expect(cells(bareRow)).toMatchObject({ Code: "-", "Unité": "-", "Coût direct": "0,00 €" });
  });
});
