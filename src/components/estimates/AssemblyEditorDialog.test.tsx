import {
act,
cleanup,
fireEvent,
render,
screen,
within,
waitFor
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach,describe,expect,it,vi } from "vitest";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";
import {
AssemblyEditorDialog,
type AssemblyEditorInput,
} from "@/components/estimates/AssemblyEditorDialog";
import * as client from "@/lib/estimates/assemblies-client";
import { parseAssemblyReview } from "@/lib/estimates/assembly-review";
import type { EstimateAssemblyDetail } from "@/lib/estimates/assemblies-client";

const LABOR_ROLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SUPPLY_TYPE_ID = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const SUPPLY_TYPES = [
  {
    id: SUPPLY_TYPE_ID,
    tenant_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    code: "TUBE",
    name: "Tube",
    default_fo_provision: 1.03,
    transport_fo_coefficient: null,
    preferred_supplier_id: null,
    created_at: "2026-07-14T08:00:00.000Z",
    updated_at: "2026-07-14T08:00:00.000Z",
  },
];

const ASSEMBLY: EstimateAssemblyDetail = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  name: "Pose de cloison",
  description: "Ouvrage avec main-d'œuvre",
  referenceCode: "ASM-CLOISON",
  unit: "m²",
  pricingSource: "manual",
  directCostCents: 9000,
  targetPriceCents: 0,
  averageOutputRate: null,
  averageTimeHours: 2,
  sourceMetadata: {},
  createdBy: null,
  createdAt: "2026-07-14T08:00:00.000Z",
  updatedAt: "2026-07-14T08:00:00.000Z",
  itemCount: 1,
  items: [
    {
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      tenant_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      assembly_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      title: "Compagnon plaquiste",
      unit: "h",
      k_fo: 0,
      k_mo: 1,
      labor_role_id: LABOR_ROLE_ID,
      supply_type_id: null,
      default_quantity: 1,
      h_mo: 2,
      position: 1,
      cost_type: "labor",
      unit_cost_ht_cents: 4500,
      loss_coeff_bp: 0,
      yield_value: null,
      yield_unit: null,
      source_metadata: {},
      product_id: null,
      created_at: "2026-07-14T08:00:00.000Z",
      updated_at: "2026-07-14T08:00:00.000Z",
    },
  ],
};

const LABOR_ROLES = [
  {
    id: LABOR_ROLE_ID,
    tenant_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    user_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    name: "Compagnon",
    hourly_rate_cents: 4500,
    is_active: true,
    position: 1,
    created_at: "2026-07-14T08:00:00.000Z",
    updated_at: "2026-07-14T08:00:00.000Z",
  },
];

const VALVE_ARTICLE = {
  id: "33333333-3333-4333-8333-333333333333",
  reference: "VAN-015",
  designation: "Vanne fictive DN15",
  unit: "u",
  unit_price_cents: 2150,
  reference_price_validation_id: "44444444-4444-4444-8444-444444444444",
};

const UNPRICED_ARTICLE = {
  id: "66666666-6666-4666-8666-666666666666",
  reference: "COL-020",
  designation: "Collier fictif DN20",
  unit: "u",
  unit_price_cents: 0,
  reference_price_validation_id: null,
};

function stubCatalogueSearch(items: Array<Record<string, unknown>>) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ ok: true, data: { items } }),
  }));
}

/** Types the valve's designation in the first line until the catalogue suggestion links it. */
async function linkValve(user: ReturnType<typeof userEvent.setup>) {
  const designation = screen.getByLabelText("Désignation *");
  await user.type(designation, "Vanne fictive DN1");
  await waitFor(() => expect(document.querySelectorAll("datalist option")).toHaveLength(1));
  await user.type(designation, "5");
  expect(within(screen.getByTestId("assembly-item-row")).getByText("VAN-015")).toBeInTheDocument();
}

describe("AssemblyEditorDialog", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function openEditor(isSubmitting = false) {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onSubmit = vi.fn();
    render(
      <ConfirmProvider>
        <AssemblyEditorDialog isSubmitting={isSubmitting} initialValue={ASSEMBLY}
          supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={onClose} onSubmit={onSubmit} />
      </ConfirmProvider>,
    );
    const backdrop = screen.getByRole("presentation", { hidden: true });
    return { user, onClose, onSubmit, backdrop };
  }

  it("closes a pristine editor only when clicking outside", async () => {
    const { user, backdrop, onClose, onSubmit } = openEditor();
    await user.click(screen.getByDisplayValue(ASSEMBLY.name));
    expect(onClose).not.toHaveBeenCalled();
    await user.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("keeps edits after cancelling an outside click and only discards them on confirmation", async () => {
    const { user, backdrop, onClose, onSubmit } = openEditor();
    const name = screen.getByDisplayValue(ASSEMBLY.name);
    await user.type(name, " bis");
    await user.click(backdrop);
    await user.click(await screen.findByRole("button", { name: "Continuer la saisie" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(name).toHaveValue(ASSEMBLY.name + " bis");
    await user.click(backdrop);
    await user.click(await screen.findByRole("button", { name: "Fermer sans enregistrer" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("ignores an outside click while saving", async () => {
    const { user, backdrop, onClose } = openEditor(true);
    await user.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("does not dismiss the editor through a nested dialog", async () => {
    const { user, onClose } = openEditor();
    await user.click(screen.getByRole("button", { name: "Commentaire interne" }));
    const [, nestedBackdrop] = screen.getAllByRole("presentation", { hidden: true });
    await user.click(nestedBackdrop);
    expect(screen.getByRole("dialog", { name: "Commentaire interne" })).toBeVisible();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    { quantity: 1.005, hours: 0, expected: "1,01" },
    // Both supply and labour contribute 0.4 cents. The combined line rounds to one cent.
    { quantity: 0.004, hours: 0.004, expected: "0,01" },
  ])("shows the stored line cost and total for $quantity units and $hours hours", ({ quantity, hours, expected }) => {
    const item = { ...ASSEMBLY.items[0], cost_type: "material" as const, default_quantity: quantity, h_mo: hours,
      k_fo: 1, unit_cost_ht_cents: 100, title: "Fourniture fictive" };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={[{ ...LABOR_ROLES[0], hourly_rate_cents: 100 }]}
      onClose={() => undefined} onSubmit={() => undefined} />);
    expect(screen.getByTestId("assembly-item-row").querySelector("output")).toHaveTextContent(expected);
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent(expected);
  });

  it("requires the trade rather than a zero explanation when the unit time rounds down", async () => {
    const item = { ...ASSEMBLY.items[0], title: "Fil", cost_type: "material" as const,
      unit_cost_ht_cents: 100, default_quantity: 0.01, labor_role_id: null, h_mo: 0,
      source_metadata: { hours_per_unit: 0.0125 } };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText("0,0125 h par unité - total arrondi")).toBeVisible();
    expect(screen.getByText("Taux manquant")).toBeVisible();
    expect(screen.queryByLabelText("Temps de la ligne 1")).not.toBeInTheDocument();
  });

  it("keeps a supplied valve out of purchases even when the catalogue has a price", async () => {
    stubCatalogueSearch([VALVE_ARTICLE]);
    const item = { ...ASSEMBLY.items[0], title: VALVE_ARTICLE.designation, cost_type: "material" as const,
      unit_cost_ht_cents: 0, product_id: null, h_mo: 0.25, source_metadata: { supply_reason: "third" } };
    const save = vi.fn();
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={save} />);
    expect(screen.getByLabelText("Fourniture de la ligne 1")).toHaveValue("third");
    expect(fetch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(save.mock.calls[0][0].items[0]).toMatchObject({
      productId: null, unitCostHtCents: 0, laborHours: 0.25, sourceMetadata: { supply_reason: "third" },
    });
  });

  it.each(["third", "included", "zero"])("resolves an unmatched dimension variant when supply is %s", async (reason) => {
    stubCatalogueSearch([]);
    const user = userEvent.setup();
    const save = vi.fn();
    const item = { ...ASSEMBLY.items[0], title: "Vanne fictive Ø 28", cost_type: "material" as const,
      unit_cost_ht_cents: 0, product_id: null, h_mo: 0.25,
      source_metadata: { kind: "assembly_dimension_variant_line", dimension: "28", article_to_choose: true } };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={save} />);
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 1" }));
    expect(screen.getByText(/^Choisissez un article du catalogue/)).toBeVisible();
    await user.selectOptions(screen.getByLabelText("Fourniture de la ligne 1"), reason);
    expect(screen.queryByText(/^Choisissez un article du catalogue/)).not.toBeInTheDocument();
    expect(within(screen.getByTestId("assembly-item-row")).queryByText("À vérifier")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    const metadata = save.mock.calls[0][0].items[0].sourceMetadata;
    expect(metadata).toMatchObject({ dimension: "28", supply_reason: reason });
    expect(metadata).not.toHaveProperty("article_to_choose");
  });

  it("preserves hours per unit across a switch to third-party supply and reopening", async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    const props = { isSubmitting: false, supplyTypes: SUPPLY_TYPES, laborRoles: LABOR_ROLES, onClose: vi.fn(), onSubmit: save };
    const item = { ...ASSEMBLY.items[0], cost_type: "material" as const, title: "Vanne",
      product_id: VALVE_ARTICLE.id, unit_cost_ht_cents: 2150, default_quantity: 1,
      h_mo: 0.25, source_metadata: { hours_per_unit: 0.25 } };
    const editor = render(<AssemblyEditorDialog {...props} initialValue={{ ...ASSEMBLY, items: [item] }} />);
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 1" }));
    await user.click(screen.getByRole("button", { name: "Fourni par un tiers" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    const saved = save.mock.calls[0][0].items[0];
    expect(saved).toMatchObject({ unitCostHtCents: 0, productId: null,
      sourceMetadata: { hours_per_unit: 0.25, supply_reason: "third" } });
    editor.unmount();
    render(<AssemblyEditorDialog {...props} initialValue={{ ...ASSEMBLY, items: [{
      ...item, product_id: null, unit_cost_ht_cents: 0, source_metadata: saved.sourceMetadata,
    }] }} />);
    await user.clear(screen.getByLabelText("Quantité par défaut"));
    await user.type(screen.getByLabelText("Quantité par défaut"), "2");
    expect(screen.getByLabelText("Temps MO (h)")).toHaveValue(0.5);
  });

  it("changes the seal method without double counting or assuming a purchase price", async () => {
    const user = userEvent.setup();
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={ASSEMBLY}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={vi.fn()} />);
    const methods = screen.getByRole("combobox", { name: /Étanchéité filetée/ });
    await user.selectOptions(methods, "pack");
    expect(screen.getAllByLabelText("Désignation *")[1]).toHaveValue("Pâte et filasse");
    expect(screen.getByLabelText("Coefficient FO")).toHaveAttribute("placeholder", "1.02");
    await user.selectOptions(methods, "cord");
    expect(screen.queryByDisplayValue("Pâte et filasse")).not.toBeInTheDocument();
    expect(screen.getAllByLabelText("Désignation *")[1]).toHaveValue("Fil d'étanchéité");
    expect(screen.getByLabelText("Coefficient FO")).toHaveAttribute("placeholder", "1.02");
    expect(screen.getByLabelText("Fourniture de la ligne 2")).toHaveValue("");
    await user.selectOptions(methods, "included");
    expect(screen.getByLabelText("Fourniture de la ligne 2")).toHaveValue("included");
    expect(screen.getByLabelText("Temps de la ligne 2")).toHaveValue("included");
    await user.selectOptions(methods, "");
    expect(screen.getAllByTestId("assembly-item-row")).toHaveLength(1);
  });

  it("previews support per metre and only saves the applied quantities", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const child = "point";
    const members = [{
      id: child, tenant_id: ASSEMBLY.items[0].tenant_id, parent_assembly_id: ASSEMBLY.id, child_assembly_id: child,
      created_at: ASSEMBLY.createdAt, updated_at: ASSEMBLY.updatedAt, position: 3, quantity: 0.25,
      child_assembly: { id: child, name: "Fixation fictive", reference_code: null, unit: "u", ds_cents: 800, avg_time_hours: 0.4 },
    }];
    const items = ["lined", "insulated"].map((kind, index) => ({
      ...ASSEMBLY.items[0], id: kind, position: index + 1, product_id: kind, title: "Collier " + kind,
      unit: "u", default_quantity: 0.25, k_fo: 1, unit_cost_ht_cents: 100, cost_type: "material" as const, h_mo: 0,
      source_metadata: { labor_reason: "included", support_layout: {
        version: 1, kind, article_id: kind, child_id: child, spacing_m: 2, tubes: 2, insulated_percent: 50,
      } },
    }));
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, unit: "ml", items, members }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={() => undefined} onSubmit={submit} />);
    const open = () => user.click(screen.getByRole("button", { name: "Régler le supportage" }));
    await open();
    const step = screen.getByLabelText("Entraxe (m)");
    await user.clear(step);
    await user.type(step, "2,5");
    expect(screen.getByText(/Points 0,2$/)).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog", { name: "Supportage par mètre de tube" }))
      .getByRole("button", { name: "Annuler" }));
    await open();
    expect(screen.getByLabelText("Entraxe (m)")).toHaveValue("2");
    const percent = screen.getByLabelText("Colliers isolés (%)");
    await user.clear(percent);
    await user.type(percent, "100");
    await user.click(screen.getByRole("button", { name: "Retirer la ligne et appliquer" }));
    expect(submit).not.toHaveBeenCalled();
    await open();
    const spacing = screen.getByLabelText("Entraxe (m)");
    await user.clear(spacing);
    await user.type(spacing, "2,5");
    await user.click(screen.getByRole("button", { name: /Appliquer aux/ }));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(submit).toHaveBeenCalledWith(expect.objectContaining({
      items: [expect.objectContaining({ productId: "insulated", defaultQuantity: 0.4 })],
      members: [expect.objectContaining({ childAssemblyId: child, quantity: 0.2 })],
    }));
  });

  it("adds the rounded cost of each child assembly to the total", () => {
    const members = ["A", "B"].map((name, index) => ({
      id: name, tenant_id: ASSEMBLY.items[0].tenant_id, parent_assembly_id: ASSEMBLY.id, child_assembly_id: name,
      created_at: ASSEMBLY.createdAt, updated_at: ASSEMBLY.updatedAt, position: index + 1, quantity: 1.005,
      child_assembly: { id: name, name, reference_code: null, unit: "u", ds_cents: 100, avg_time_hours: null },
    }));
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [], members }}
      supplyTypes={SUPPLY_TYPES} laborRoles={[]} onClose={() => undefined} onSubmit={() => undefined} />);
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent("2,02");
    expect(screen.getAllByText(/1,01/)).toHaveLength(2);
  });

  it("keeps the priced part of a sub-kit and flags its missing reference price in the total", async () => {
    const user = userEvent.setup({ delay: null });
    const child = { ...ASSEMBLY, id: "child", name: "Fixation", directCostCents: 1250, itemsWithoutReferencePrice: 1 };
    const member = {
      id: "fix", tenant_id: ASSEMBLY.items[0].tenant_id, parent_assembly_id: ASSEMBLY.id, child_assembly_id: child.id,
      created_at: ASSEMBLY.createdAt, updated_at: ASSEMBLY.updatedAt, position: 1, quantity: 2, child_assembly: null,
    };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, members: [member] }}
      availableAssemblies={[child]} supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent(/115,00\s*€/);
    await user.click(screen.getByRole("button", { name: "Ventilation" }));
    const kits = screen.getByText("Sous-kits inclus dans le total").nextElementSibling!;
    expect(kits).toHaveTextContent(/2 × Fixation\s*25,00\s*€ \(partiel\)/);
  });

  it("splits only the selected line and lists sub-kits separately in the breakdown", async () => {
    const user = userEvent.setup({ delay: null });
    const item = { ...ASSEMBLY.items[0], cost_type: "material" as const, k_fo: 1, h_mo: 0.5,
      title: "Tube fictif", unit_cost_ht_cents: 1200 };
    const other = { ...item, id: "other", title: "Raccord fictif", position: 2, unit_cost_ht_cents: 300 };
    const member = {
      id: "fix", tenant_id: item.tenant_id, parent_assembly_id: ASSEMBLY.id, child_assembly_id: "point",
      created_at: ASSEMBLY.createdAt, updated_at: ASSEMBLY.updatedAt, position: 3, quantity: 1.005,
      child_assembly: { id: "point", name: "Fixation", reference_code: null, unit: "u", ds_cents: 100, avg_time_hours: null },
    };
    const onSubmit = vi.fn();
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item, other], members: [member] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={onSubmit} />);
    const bar = screen.getByRole("button", { name: "Répartition du coût de la ligne 1" });
    await user.hover(bar);
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent(/Coût HT de la ligne 1\s*34,50/);
    expect(tip).toHaveTextContent(/Fourniture\s*12,00\s*€\s*35 %/);
    expect(tip).toHaveTextContent(/Pose\s*22,50\s*€\s*65 %/);
    expect(tip).not.toHaveTextContent(/Gris|ligne 2|Sous-kits|61,01/);
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent("61,01");
    await user.unhover(bar);
    await user.click(screen.getByRole("button", { name: "Ventilation" }));
    expect(screen.getByText("Sous-kits inclus dans le total")).toBeVisible();
    expect(screen.getByText("1,005 × Fixation").nextElementSibling).toHaveTextContent("1,01");
    const [quantity, otherQuantity] = screen.getAllByLabelText("Quantité par défaut");
    await user.clear(otherQuantity);
    await user.type(otherQuantity, "2");
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent("64,01");
    await user.hover(bar);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/Fourniture\s*12,00\s*€\s*35 %/);
    await user.unhover(bar);
    await user.clear(quantity);
    await user.type(quantity, "2");
    await user.click(bar);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/Fourniture\s*24,00\s*€\s*52 %/);
    expect(screen.getByRole("tooltip")).toHaveTextContent(/Pose\s*22,50\s*€\s*48 %/);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
    expect(bar).toHaveFocus();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("identifies a partial total and keeps the warning on an unpriced line", async () => {
    const user = userEvent.setup({ delay: null });
    const missing = { ...ASSEMBLY.items[0], id: "missing", position: 2, title: "Raccord fictif",
      cost_type: "material" as const, k_fo: 1, unit_cost_ht_cents: 0, h_mo: 1 };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [...ASSEMBLY.items, missing] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.queryByLabelText("Répartition du coût de la ligne 2")).toBeNull();
    expect(screen.getByText("À vérifier")).toBeVisible();
    await user.hover(screen.getByLabelText("Répartition du coût de la ligne 1"));
    const tip = await screen.findByRole("tooltip");
    expect(tip).not.toHaveTextContent(/partiel|135,00/);
    expect(tip).toHaveTextContent(/Fourniture\s*0,00\s*€\s*0 %/);
    expect(tip).toHaveTextContent(/Pose\s*90,00\s*€\s*100 %/);
    const total = screen.getByText("Coût direct connu").nextElementSibling;
    expect(total).toHaveTextContent(/135,00\s*€/);
    expect(total).not.toHaveTextContent("partiel");
    await user.click(screen.getByRole("button", { name: /Voir les lignes/ }));
    expect(screen.queryByRole("region", { name: "Ligne 1" })).toBeNull();
    expect(screen.getByRole("region", { name: "Ligne 2" })).toBeVisible();
    expect(total).toHaveTextContent(/135,00\s*€/);
    await user.click(screen.getByRole("button", { name: /Tout afficher/ }));
    expect(screen.getByRole("region", { name: "Ligne 1" })).toBeVisible();

  });

  it("distinguishes an explicit zero from missing hours and skips an empty cost", async () => {
    const user = userEvent.setup({ delay: null });
    const item = { ...ASSEMBLY.items[0], cost_type: "material" as const, k_fo: 1, unit_cost_ht_cents: 1200,
      h_mo: 0, labor_role_id: null, source_metadata: { labor_reason: "included" } };
    const zero = { ...item, id: "zero", position: 2, unit_cost_ht_cents: 0,
      source_metadata: { labor_reason: "included", supply_reason: "included" } };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item, zero] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={[]} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.queryByLabelText("Répartition du coût de la ligne 2")).toBeNull();
    await user.hover(screen.getByLabelText("Répartition du coût de la ligne 1"));
    const tip = await screen.findByRole("tooltip");
    expect(tip).toHaveTextContent(/Fourniture\s*12,00\s*€\s*100 %/);
    expect(tip).toHaveTextContent(/Pose\s*0,00\s*€\s*0 %/);
  });

  it("keeps the editor open while a draft quantity exceeds the calculation range", async () => {
    const user = userEvent.setup();
    const item = { ...ASSEMBLY.items[0], cost_type: "material" as const, k_fo: 1, unit_cost_ht_cents: 100,
      h_mo: 0, labor_role_id: null };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={[]} onClose={() => undefined} onSubmit={() => undefined} />);
    const field = screen.getByLabelText("Quantité par défaut");
    await user.clear(field);
    await user.type(field, "100000000000000000000");
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent("Hors limite");
    expect(screen.queryByLabelText("Répartition du coût de la ligne 1")).toBeNull();
    await user.clear(field);
    await user.type(field, "1");
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent("1,00");
    expect(screen.getByText("Pose à renseigner")).toBeVisible();
    expect(screen.queryByLabelText("Répartition du coût de la ligne 1")).toBeNull();
  });

  it("links the article named by the exact designation when an older replacement erased every stored cost", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          items: [
            {
              id: "catalogue-inox",
              reference: "DB_I4Lsoude__Tub.I4S.50",
              designation:
                "Tube DN50 60,3x2 — Tube Inox 304L roulé soudé - soudé",
              unit: "ml",
              unit_price_cents: 998,
            },
          ],
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={{
          ...ASSEMBLY,
          directCostCents: 0,
          items: [
            {
              ...ASSEMBLY.items[0],
              title: "Tube DN50 60,3x2 — Tube Inox 304L roulé soudé - soudé",
              unit: "ml",
              cost_type: "material",
              default_quantity: 1,
              h_mo: 0,
              k_fo: 0.5,
              labor_role_id: null,
              unit_cost_ht_cents: 0,
            },
          ],
        }}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[]}
        onClose={() => undefined}
        onSubmit={() => undefined}
      />
    );

    await waitFor(() =>
      expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("9,98")
    );
    expect(screen.queryByLabelText("Prix de revient FO (€)")).not.toBeInTheDocument();
    expect(within(screen.getByTestId("assembly-item-row")).getByText("DB_I4Lsoude__Tub.I4S.50")).toBeInTheDocument();
    expect(screen.getByLabelText("Coût direct de la ligne 1")).toHaveTextContent("4,99");
    expect(screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling).toHaveTextContent("4,99");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("search=Tube+DN50+60"),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    // TI-690. Failure mode: this lookup prices the component on an exact match, without a click; reading a
    // draft article here would feed an unreviewed price into every estimate that uses the assembly.
    expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual(
      fetchMock.mock.calls.map(() => expect.stringContaining("validated_only=true"))
    );
  });

  it("marks the free line a size variant left « à choisir », until it is given a cost", async () => {
    const user = userEvent.setup();
    stubCatalogueSearch([]);
    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={{
          ...ASSEMBLY,
          items: [{
            ...ASSEMBLY.items[0],
            cost_type: "material",
            labor_role_id: null,
            h_mo: 0,
            title: "Collier fictif DN20 – DN25",
            unit: "u",
            unit_cost_ht_cents: 0,
            source_metadata: { kind: "assembly_dimension_variant_line", dimension: "DN25", article_to_choose: true },
          }],
        }}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[]}
        onClose={() => undefined}
        onSubmit={() => undefined}
      />
    );

    const note = "Choisissez un article du catalogue ou saisissez un coût.";
    expect(screen.getByText(note)).toBeInTheDocument();
    expect(screen.getByText(/1 prix manquant/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Prix de revient FO (€)"), "2");
    expect(screen.queryByText(note)).not.toBeInTheDocument();
  });

  it("shows a linked line at its article's reference price, not editable, and counts the lines without one", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    const linkedLine = {
      ...ASSEMBLY.items[0],
      cost_type: "material" as const,
      labor_role_id: null,
      h_mo: 0,
      k_fo: 1,
      default_quantity: 3,
      title: "Collier fictif",
      unit: "u",
      unit_cost_ht_cents: 0,
      product_id: "11111111-1111-4111-8111-111111111111",
      linked_article: {
        id: "11111111-1111-4111-8111-111111111111",
        reference: "COL-020",
        designation: "Collier fictif",
        unit: "u",
        unit_price_cents: 0,
        has_reference_price: false,
        is_active: true,
      },
    };

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={{ ...ASSEMBLY, items: [linkedLine] }}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[]}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getAllByRole("button", { name: "COL-020" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Collier fictif" })).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("link", { name: /Modifier l'article/ })).toBeNull();
    expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("Sans prix");
    expect(screen.getByText(/1 prix manquant/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Prix de revient FO (€)")).not.toBeInTheDocument();
    // Quantity, K FO, hours and role stay editable on a linked line.
    expect(screen.getByLabelText("Quantité par défaut")).toBeEnabled();
    expect(screen.getByLabelText("Coefficient FO")).toBeEnabled();
    expect(screen.getByLabelText("Temps MO (h)")).toBeEnabled();
    expect(screen.getByLabelText("Rôle de main-d'œuvre")).toBeEnabled();

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items[0]).toEqual(
      expect.objectContaining({ productId: "11111111-1111-4111-8111-111111111111", defaultQuantity: 3 })
    );
  });

  it("unlinks a line into a free line that keeps its values", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={{
          ...ASSEMBLY,
          items: [{
            ...ASSEMBLY.items[0],
            cost_type: "material",
            labor_role_id: null,
            h_mo: 0,
            title: "Tube fictif DN20",
            unit: "ml",
            unit_cost_ht_cents: 1234,
            product_id: "22222222-2222-4222-8222-222222222222",
            linked_article: {
              id: "22222222-2222-4222-8222-222222222222",
              reference: "TUB-020",
              designation: "Tube fictif DN20",
              unit: "ml",
              unit_price_cents: 1234,
              has_reference_price: true,
              is_active: true,
            },
          }],
        }}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[]}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("12,34");
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 1" }));
    await user.click(screen.getByRole("button", { name: "Délier l'article de la ligne 1" }));
    expect(screen.getByLabelText("Prix de revient FO (€)")).toHaveValue(12.34);
    expect(screen.queryByText("TUB-020")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items[0]).toEqual(
      expect.objectContaining({ productId: null, title: "Tube fictif DN20", unitCostHtCents: 1234, unit: "ml" })
    );
  });

  it.each([
    { kept: 0.13, hours: 0.039 },
    { kept: 0.12, hours: 0.02 },
    { kept: 0.13001, hours: 0.02 },
    { kept: "0.13", hours: 0.02 },
  ])("reopens a line with a recorded rate of $kept and saves $hours h for 0.30 units", async ({ kept, hours }) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => void>();
    const sourceMetadata = { hours_per_unit: kept, origin: "classeur" };
    const line = {
      ...ASSEMBLY.items[0], cost_type: "material" as const, product_id: VALVE_ARTICLE.id,
      default_quantity: 0.15, h_mo: 0.020, source_metadata: sourceMetadata,
    };
    render(
      <AssemblyEditorDialog
        isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [line] }}
        laborRoles={LABOR_ROLES} supplyTypes={SUPPLY_TYPES} onClose={() => undefined} onSubmit={onSubmit}
      />
    );

    const quantity = screen.getByLabelText("Quantité par défaut");
    await user.clear(quantity);
    await user.type(quantity, "0.30");
    expect(screen.getByLabelText("Temps MO (h)")).toHaveValue(hours);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit.mock.calls[0][0].items[0]).toMatchObject({
      defaultQuantity: 0.3, laborHours: hours, sourceMetadata,
    });
  });

  it("links the article picked in the catalogue search", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          items: [{
            id: "33333333-3333-4333-8333-333333333333",
            reference: "VAN-015",
            designation: "Vanne fictive DN15",
            unit: "u",
            unit_price_cents: 2150,
            reference_price_validation_id: "44444444-4444-4444-8444-444444444444",
          }],
        },
      }),
    }));

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={null}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[]}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Kit vanne");
    const designation = screen.getByLabelText("Désignation *");
    await user.type(designation, "Vanne fictive DN1");
    await waitFor(() => expect(document.querySelectorAll("datalist option")).toHaveLength(1));
    await user.type(designation, "5");

    expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("21,50");
    expect(within(screen.getByTestId("assembly-item-row")).getByText("VAN-015")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items[0]).toEqual(expect.objectContaining({
      productId: "33333333-3333-4333-8333-333333333333",
      title: "Vanne fictive DN15",
      unit: "u",
      unitCostHtCents: 2150,
    }));
  });

  it("copies the article's laying values at link, follows the quantity, and keeps them editable (kits, lot 0)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    stubCatalogueSearch([{
      ...VALVE_ARTICLE,
      labor_hours_per_unit: 0.25,
      labor_role_id: LABOR_ROLE_ID,
      default_k_fo: 1.2,
      default_k_mo: 1.15,
    }]);

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={null}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={LABOR_ROLES}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Kit vanne");
    await linkValve(user);

    expect(screen.getByLabelText("Temps MO (h)")).toHaveValue(0.25);
    expect(screen.getByLabelText("Rôle de main-d'œuvre")).toHaveValue(LABOR_ROLE_ID);
    expect(screen.getByLabelText("Coefficient FO")).toHaveValue(1.2);
    expect(screen.getByLabelText("Coefficient MO")).toHaveValue(1.15);

    // The hours are the article's hours per unit × the line's quantity, while they are the article's.
    await user.clear(screen.getByLabelText("Quantité par défaut"));
    await user.type(screen.getByLabelText("Quantité par défaut"), "4");
    expect(screen.getByLabelText("Temps MO (h)")).toHaveValue(1);

    // Hours typed on the line are the line's: the quantity no longer changes them.
    await user.clear(screen.getByLabelText("Temps MO (h)"));
    await user.type(screen.getByLabelText("Temps MO (h)"), "2");
    await user.clear(screen.getByLabelText("Quantité par défaut"));
    await user.type(screen.getByLabelText("Quantité par défaut"), "8");
    expect(screen.getByLabelText("Temps MO (h)")).toHaveValue(2);
    await user.clear(screen.getByLabelText("Coefficient MO"));
    await user.type(screen.getByLabelText("Coefficient MO"), "1.3");

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items[0]).toEqual(expect.objectContaining({
      productId: VALVE_ARTICLE.id,
      defaultQuantity: 8,
      laborHours: 2,
      laborRoleId: LABOR_ROLE_ID,
      kFo: 1.2,
      kMo: 1.3,
    }));
  });

  it("keeps the line's values the article does not fill, never takes a role outside the member's list, and keeps the hours per unit", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    stubCatalogueSearch([{
      ...VALVE_ARTICLE,
      labor_hours_per_unit: 0.0125,
      labor_role_id: "99999999-9999-4999-8999-999999999999",
      default_k_fo: null,
      default_k_mo: null,
    }]);

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={null}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={LABOR_ROLES}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Kit vanne");
    await user.clear(screen.getByLabelText("Coefficient FO"));
    await user.type(screen.getByLabelText("Coefficient FO"), "1.4");
    await user.clear(screen.getByLabelText("Quantité par défaut"));
    await user.type(screen.getByLabelText("Quantité par défaut"), "3");
    await linkValve(user);

    expect(screen.getByLabelText("Coefficient FO")).toHaveValue(1.4);
    expect(screen.getByLabelText("Coefficient MO")).toHaveValue(1);
    expect(screen.getByLabelText("Rôle de main-d'œuvre")).toHaveValue("");
    // 0.0125 h × 3 = 0.0375 h, kept at 0.038 h on the line, which keeps its 0.0125 h per unit: nothing to say.
    expect(screen.getByLabelText("Temps MO (h)")).toHaveValue(0.038);
    expect(screen.queryByText(/Temps MO arrondi|Les heures par unité sont conservées/)).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText("Quantité par défaut"));
    await user.type(screen.getByLabelText("Quantité par défaut"), "0");
    expect(screen.getByText("Avec une quantité nulle, le temps de pose total est de 0 h. Les heures par unité sont conservées.")).toBeInTheDocument();
    await user.clear(screen.getByLabelText("Quantité par défaut"));
    await user.type(screen.getByLabelText("Quantité par défaut"), "3");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    // Hours at the thousandth (0,038 h) do not block the form.
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items[0]).toMatchObject({
      kFo: 1.4, laborHours: 0.038, sourceMetadata: { k_fo_manual: true, hours_per_unit: 0.0125 },
    });
  });

  it("starts one linked line per article given, at quantity 1, with its reference price and laying values (kits, lot B)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true, data: { items: [] } }) }));

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={null}
        initialArticles={[
          {
            ...VALVE_ARTICLE, labor_hours_per_unit: 0.5, labor_role_id: LABOR_ROLE_ID, default_k_fo: 1, default_k_mo: null,
            supply_type_id: SUPPLY_TYPE_ID,
          },
          // A family outside the editor's list is not taken.
          { ...UNPRICED_ARTICLE, supply_type_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" },
        ]}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={LABOR_ROLES}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    expect(screen.getAllByTestId("assembly-item-row")).toHaveLength(2);
    expect(screen.getAllByTestId("assembly-item-row").map(row => within(row).getByRole("button", { name: /ficti/ }).textContent))
      .toEqual(["Vanne fictive DN15", "Collier fictif DN20"]);
    expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("21,50");
    // A missing reference price blocks nothing: the line is made and flagged, as in the library.
    expect(screen.getByLabelText("Prix de référence de la ligne 2")).toHaveTextContent("Sans prix");
    expect(screen.getByText(/1 prix manquant/)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Kit de démonstration");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items).toEqual([
      expect.objectContaining({
        productId: VALVE_ARTICLE.id, title: "Vanne fictive DN15", unit: "u", defaultQuantity: 1, unitCostHtCents: 2150,
        laborHours: 0.5, laborRoleId: LABOR_ROLE_ID, kFo: 1, kMo: 1, position: 1, supplyTypeId: SUPPLY_TYPE_ID,
        sourceMetadata: { k_fo_manual: true, hours_per_unit: 0.5 },
      }),
      expect.objectContaining({
        productId: UNPRICED_ARTICLE.id, title: "Collier fictif DN20", unit: "u", defaultQuantity: 1, unitCostHtCents: 0,
        laborHours: 0, laborRoleId: null, kFo: 1, kMo: 1, position: 2, supplyTypeId: null,
        sourceMetadata: { k_fo_manual: false },
      }),
    ]);
  });

  it("keeps an oversized designation intact and resumes suggestions once it is short enough", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, data: { items: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={null} supplyTypes={SUPPLY_TYPES}
      laborRoles={LABOR_ROLES} onClose={() => undefined} onSubmit={vi.fn()} />);
    const field = screen.getByLabelText("Désignation *");
    const title = "Tube-".repeat(100);
    fireEvent.focus(field);
    vi.useFakeTimers();
    try {
      fireEvent.change(field, { target: { value: title + "suite" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
      expect(field).toHaveValue(title + "suite");
      expect(fetchMock).not.toHaveBeenCalled();
      fireEvent.change(field, { target: { value: title } });
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(`search=${title}`), expect.anything());
    } finally {
      vi.useRealTimers();
    }
  });

  it("limits the pasted catalogue search without changing the new ouvrage", async () => {
    const user = userEvent.setup();
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={null} supplyTypes={SUPPLY_TYPES}
      laborRoles={LABOR_ROLES} onClose={() => undefined} onSubmit={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Ajouter plusieurs articles" }));
    const search = screen.getByLabelText("Rechercher des articles du catalogue");
    const term = "Tube-".repeat(100);
    await user.click(search);
    await user.paste(term + "suite");
    expect(search).toHaveValue(term);
    expect(screen.getByLabelText("Nom de l'ouvrage *")).toHaveValue("");
  });

  it("adds several catalogue articles at once, in place of the empty line (kits, lot B)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, data: { items: [
        { ...VALVE_ARTICLE, labor_hours_per_unit: 0.25, labor_role_id: null, default_k_fo: null, default_k_mo: 1.2 },
        UNPRICED_ARTICLE,
        { ...VALVE_ARTICLE, id: "55555555-5555-4555-8555-555555555555", reference: "VAN-020", designation: "Vanne fictive DN20" },
      ] } }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={null}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={LABOR_ROLES}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    await user.click(screen.getByRole("button", { name: "Ajouter plusieurs articles" }));
    const search = screen.getByLabelText("Rechercher des articles du catalogue");
    await user.type(search, "fictif{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByRole("checkbox")).toHaveLength(3));
    const searched = new URL(String(fetchMock.mock.calls.at(-1)?.[0]), "http://localhost");
    expect(searched.pathname).toBe("/api/catalogue");
    expect(searched.searchParams.get("search")).toBe("fictif");
    expect(searched.searchParams.get("validated_only")).toBe("true");

    expect(screen.getByRole("button", { name: /^Ajouter \d+ articles?$/ })).toBeDisabled();
    await user.click(screen.getByRole("checkbox", { name: "Choisir Vanne fictive DN15 (VAN-015)" }));
    await user.click(screen.getByRole("checkbox", { name: "Choisir Collier fictif DN20 (COL-020)" }));
    await user.click(screen.getByRole("button", { name: "Ajouter 2 articles" }));

    expect(screen.queryByLabelText("Rechercher des articles du catalogue")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("assembly-item-row")).toHaveLength(2);
    expect(screen.getByText(/1 prix manquant/)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Kit de démonstration");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit.mock.calls[0][0].items).toEqual([
      expect.objectContaining({ productId: VALVE_ARTICLE.id, defaultQuantity: 1, laborHours: 0.25, kMo: 1.2, position: 1 }),
      expect.objectContaining({ productId: UNPRICED_ARTICLE.id, defaultQuantity: 1, unitCostHtCents: 0, position: 2 }),
    ]);
  });

  it("allows a supply line to select a labor role and enter labor time", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        initialValue={null}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[
          {
            id: LABOR_ROLE_ID,
            tenant_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            user_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            name: "Compagnon",
            hourly_rate_cents: 4500,
            is_active: true,
            position: 1,
            created_at: "2026-07-14T08:00:00.000Z",
            updated_at: "2026-07-14T08:00:00.000Z",
          },
        ]}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Kit inox");
    await user.type(screen.getByLabelText("Désignation *"), "Tube inox");
    const laborRoleSelect = screen.getByLabelText("Rôle de main-d'œuvre");
    expect(laborRoleSelect).toBeEnabled();
    await user.selectOptions(laborRoleSelect, LABOR_ROLE_ID);
    await user.selectOptions(screen.getByLabelText("Famille FO"), SUPPLY_TYPE_ID);
    await user.clear(screen.getByLabelText("Temps MO (h)"));
    await user.type(screen.getByLabelText("Temps MO (h)"), "1.5");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            costType: "material",
            laborRoleId: LABOR_ROLE_ID,
            supplyTypeId: SUPPLY_TYPE_ID,
            laborHours: 1.5,
          }),
        ],
      })
    );
  });
  it("composes an assembly from a reusable child and applies its quantity", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => Promise<void>>();
    onSubmit.mockResolvedValue(undefined);
    const childAssemblyId = "99999999-9999-4999-8999-999999999999";

    render(
      <AssemblyEditorDialog
        isSubmitting={false}
        supplyTypes={SUPPLY_TYPES}
        laborRoles={[]}
        availableAssemblies={[
          {
            id: childAssemblyId,
            name: "Pose de receveur",
            description: null,
            referenceCode: "ASM-RECEVEUR",
            unit: "u",
            directCostCents: 1250,
            averageTimeHours: 0.5,
            createdBy: null,
            createdAt: "2026-07-14T08:00:00.000Z",
            updatedAt: "2026-07-14T08:00:00.000Z",
            itemCount: 1,
            memberCount: 0,
          },
        ]}
        onClose={() => undefined}
        onSubmit={onSubmit}
      />
    );

    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Salle de bains");
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 1" }));
    await user.click(screen.getByRole("button", { name: "Retirer la ligne 1" }));
    await user.click(
      screen.getByRole("button", { name: /Ajouter un sous-ouvrage/ })
    );
    await user.selectOptions(
      screen.getByLabelText("Ouvrage réutilisable"),
      childAssemblyId
    );
    const quantity = screen.getByLabelText("Quantité");
    await user.clear(quantity);
    await user.type(quantity, "2");

    expect(screen.getAllByText(/25,00/).length).toBeGreaterThan(0);

    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [],
        members: [
          {
            childAssemblyId,
            quantity: 2,
            position: 1,
          },
        ],
      })
    );
  });

  it("applies the quote fallback to a new unclassified component", async () => {
    render(<AssemblyEditorDialog isSubmitting={false} onSubmit={vi.fn()} onClose={vi.fn()} laborRoles={[]}
      supplyTypes={[]} initialArticles={[{ ...VALVE_ARTICLE, unit_price_cents: 1000 }]} />);
    expect(screen.getByLabelText("Coût direct de la ligne 1")).toHaveTextContent("10,20");
  });

  it("uses the automatic supply K FO before insertion and respects a manual one, including 1", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => void>();
    render(<AssemblyEditorDialog isSubmitting={false} onSubmit={onSubmit} onClose={vi.fn()}
      initialValue={{ ...ASSEMBLY, items: [{ ...ASSEMBLY.items[0], title: "Ancrage", cost_type: "material",
        k_fo: 1, h_mo: 0, labor_role_id: null, supply_type_id: SUPPLY_TYPE_ID, unit_cost_ht_cents: 1000,
        source_metadata: { labor_reason: "included" } }] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} />);
    const total = screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling;
    expect(total).toHaveTextContent("10,30");
    const factor = screen.getByLabelText("Coefficient FO");
    expect(factor).toHaveAttribute("title", expect.stringContaining("Automatique - Tube"));
    await user.clear(factor);
    await user.type(factor, "1");
    expect(total).toHaveTextContent("10,00");
    await user.clear(factor);
    expect(total).toHaveTextContent("10,30");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit.mock.calls[0][0].items[0]).toMatchObject({ sourceMetadata: { k_fo_manual: false } });
  });

  it("keeps family, labour profile, unit hours and overrides with the illustrated component when moving it", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => void>();
    const types = [
      { ...SUPPLY_TYPES[0], name: "Robinetterie" },
      { ...SUPPLY_TYPES[0], id: "type-tube", name: "Tuyauterie" },
      { ...SUPPLY_TYPES[0], id: "type-support", name: "Supportage" },
    ];
    const roles = [
      { ...LABOR_ROLES[0], name: "Plombier", hourly_rate_cents: 4000 },
      { ...LABOR_ROLES[0], id: "role-soudeur", name: "Soudeur", hourly_rate_cents: 5200 },
      { ...LABOR_ROLES[0], id: "role-monteur", name: "Monteur", hourly_rate_cents: 3800 },
      { ...LABOR_ROLES[0], id: "role-calorifugeur", name: "Calorifugeur", hourly_rate_cents: 4300 },
    ];
    render(<AssemblyEditorDialog isSubmitting={false} onSubmit={onSubmit} onClose={vi.fn()} supplyTypes={types} laborRoles={roles}
      initialArticles={[
        { ...VALVE_ARTICLE, unit_price_cents: 3000, labor_role_id: roles[0].id, supply_type_id: types[0].id, labor_hours_per_unit: 0.25, default_k_fo: 1.1, default_k_mo: 1.2 },
        { id: "tube", designation: "Tube fictif", unit: "m", unit_price_cents: 800, labor_hours_per_unit: 0.1, labor_role_id: roles[1].id, supply_type_id: types[1].id },
        { ...UNPRICED_ARTICLE, unit_price_cents: 200, labor_hours_per_unit: 0.1, labor_role_id: roles[2].id, supply_type_id: types[2].id },
      ]}/>);
    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Poste test");
    const total = screen.getByText(/Coût direct (estimé|connu)/).nextElementSibling;
    expect(total).toHaveTextContent("64,30");
    await user.click(screen.getByRole("button", { name: "Ventilation" }));
    const group = (name: string) => within(screen.getByText(name, { selector: "dt" }).parentElement!);
    expect(group("Robinetterie").getByRole("definition")).toHaveTextContent("33,00");
    expect(group("Tuyauterie").getByRole("definition")).toHaveTextContent("8,24");
    expect(group("Supportage").getByRole("definition")).toHaveTextContent("2,06");
    expect(group("Plombier").getByRole("definition")).toHaveTextContent("0,3 h12,00");
    const fo = screen.getAllByLabelText("Coefficient FO")[0];
    await user.clear(fo);
    await user.type(fo, "1.2");
    expect(group("Robinetterie").getByRole("definition")).toHaveTextContent("36,00");
    expect(group("Plombier").getByRole("definition")).toHaveTextContent("0,3 h12,00");
    await user.selectOptions(screen.getAllByLabelText("Rôle de main-d'œuvre")[0], roles[3].id);
    expect(group("Calorifugeur").getByRole("definition")).toHaveTextContent("0,3 h12,90");
    expect(total).toHaveTextContent("68,20");
    await user.click(screen.getByRole("button", { name: "Repère 2 - Tube fictif" }));
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 2" }));
    await user.click(screen.getByRole("button", { name: "Monter la ligne" }));
    expect(screen.getByRole("button", { name: "Repère 1 - Tube fictif" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Monter la ligne" })).toBeDisabled();
    expect(screen.getAllByLabelText("Rôle de main-d'œuvre")[0]).toHaveValue(roles[1].id);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit.mock.calls[0][0].items).toMatchObject([
      { position: 1, productId: "tube", laborRoleId: roles[1].id, supplyTypeId: types[1].id },
      { position: 2, productId: VALVE_ARTICLE.id, laborRoleId: roles[3].id, supplyTypeId: types[0].id, laborHours: 0.25,
        kFo: 1.2, kMo: 1.2, sourceMetadata: { hours_per_unit: 0.25, k_fo_manual: true } },
      { position: 3, productId: UNPRICED_ARTICLE.id, laborRoleId: roles[2].id, supplyTypeId: types[2].id },
    ]);
  });

  it("identifies an unpriced trade, retains old allowances and distinguishes a free validated price", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => void>();
    const item = { ...ASSEMBLY.items[0], cost_type: "material" as const, product_id: VALVE_ARTICLE.id,
      title: VALVE_ARTICLE.designation, unit_cost_ht_cents: 0, k_fo: 1, loss_coeff_bp: 75,
      linked_article: { ...VALVE_ARTICLE, unit_price_cents: 0, has_reference_price: true, is_active: true } };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={[]} onClose={vi.fn()} onSubmit={onSubmit} />);
    expect(screen.getByText("Taux manquant")).toBeVisible();
    expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("0,00");
    expect(screen.queryByText("Sans prix de référence")).toBeNull();
    await user.click(screen.getByRole("button", {name: "Enregistrer"}));
    expect(onSubmit.mock.calls[0][0].items[0]).toMatchObject({ laborRoleId: LABOR_ROLE_ID, lossCoeffBp: 75 });
  });

  it("uses the same default quantity and a single family across the article, preview and save", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => void>();
    render(<AssemblyEditorDialog isSubmitting={false} laborRoles={LABOR_ROLES} supplyTypes={SUPPLY_TYPES}
      initialArticles={[{ ...VALVE_ARTICLE, labor_role_id: LABOR_ROLE_ID, labor_hours_per_unit: 0.25, supply_type_id: SUPPLY_TYPE_ID }]}
      onSubmit={onSubmit} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText("Nom de l'ouvrage *"), "Poste témoin");
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 1" }));
    const type = screen.getByLabelText("Type de coût");
    await user.selectOptions(type, "labor");
    expect(screen.queryByLabelText("Famille FO")).toBeNull();
    await user.selectOptions(type, "equipment");
    expect(screen.getByLabelText("Famille FO")).toHaveValue(SUPPLY_TYPE_ID);
    expect(screen.getByLabelText("Prix de référence de la ligne 1")).toHaveTextContent("21,50");
    await user.clear(screen.getByLabelText("Quantité par défaut"));
    expect(screen.getByLabelText("Coût direct de la ligne 1")).toHaveTextContent("33,40");
    await user.click(screen.getByRole("button", { name: "Ventilation" }));
    expect(screen.getByText("Tube", { selector: "dt" }).nextElementSibling).toHaveTextContent("22,15");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit.mock.calls[0][0].items[0]).toMatchObject({
      defaultQuantity: 1, productId: VALVE_ARTICLE.id, supplyTypeId: SUPPLY_TYPE_ID,
      sourceMetadata: { hours_per_unit: 0.25 }, costType: "equipment",
    });
  });

  it("never converts a legacy hourly rate to an article price and restores it after a round trip", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn<(input: AssemblyEditorInput) => void>();
    const item = { ...ASSEMBLY.items[0], labor_role_id: null };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, items: [item] }}
      laborRoles={LABOR_ROLES} supplyTypes={SUPPLY_TYPES} onSubmit={onSubmit} onClose={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Détail de la ligne 1" }));
    const type = screen.getByLabelText("Type de coût");
    await user.selectOptions(type, "material");
    expect(screen.getByLabelText("Prix de revient FO (€)")).toHaveValue(0);
    await user.selectOptions(type, "labor");
    expect(screen.getByLabelText("Coût direct de la ligne 1")).toHaveTextContent("90,00");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit.mock.calls[0][0].items[0]).toMatchObject({
      unitCostHtCents: 4500, laborRoleId: null, costType: "labor", laborHours: 2,
    });
  });

  it("shows identity and saves the internal score independently of the composition", async () => {
    const user = userEvent.setup({ delay: null });
    const save = vi.spyOn(client, "saveAssemblyReviews").mockResolvedValue();
    const onSubmit = vi.fn();
    const review = parseAssemblyReview({ review_state: "review", review_data: { note: "Revoir le choix", time: true } });
    const onReviewSaved = vi.fn().mockResolvedValue(undefined);
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, review }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onReviewSaved={onReviewSaved}
      onClose={vi.fn()} onSubmit={onSubmit} />);
    expect(screen.getByLabelText("Code / référence")).toBeVisible();
    expect(screen.getByLabelText("Unité de l'ouvrage")).toHaveValue("m²");
    expect(screen.getByLabelText("Description")).toHaveValue(ASSEMBLY.description);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Commentaire interne" })).toHaveAttribute("title", review.note);
    await user.click(screen.getByRole("button", { name: /Note interne sur dix/ }));
    await user.click(screen.getByRole("button", { name: "0" }));
    await user.click(screen.getByRole("button", { name: "Enregistrer la note" }));
    expect(save).toHaveBeenCalledWith([{ id: ASSEMBLY.id, updated_at: ASSEMBLY.updatedAt,
      score: 0, note: review.note, checks: { composition: false, prices: false, time: true } }], false);
    expect(onReviewSaved).toHaveBeenCalledOnce();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("blocks validation with outstanding issues and never reviews unsaved changes", async () => {
    const user = userEvent.setup({ delay: null });
    const save = vi.spyOn(client, "saveAssemblyReviews").mockResolvedValue();
    const review = parseAssemblyReview({ review_state: "draft", review_issues: ["Sous-kit à valider"] });
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, review }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onReviewSaved={vi.fn()} onClose={vi.fn()} onSubmit={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Brouillon" }));
    for (const box of screen.getAllByRole("checkbox")) await user.click(box);
    expect(screen.getByText("Contrôles manuels - 3/3")).toBeVisible();
    expect(screen.getByRole("button", { name: "Valider le kit" })).toBeDisabled();
    await user.click(within(screen.getByRole("dialog", { name: "Vérifier l'ouvrage" })).getByRole("button", { name: "Annuler" }));
    await user.type(screen.getByLabelText("Description"), " en cours");
    await user.click(screen.getByRole("button", { name: "Commentaire interne" }));
    expect(screen.getByText(/Enregistrez d'abord/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: "Commentaire interne" })).toBeDisabled();
    expect(save).not.toHaveBeenCalled();
  });

  it("retains sparse, interleaved positions when only the labor factor changes", async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn();
    vi.spyOn(client, "fetchEstimateAssembly").mockResolvedValue({ ...ASSEMBLY, id: "child" });
    const member = {
      id: "test", tenant_id: ASSEMBLY.items[0].tenant_id, parent_assembly_id: ASSEMBLY.id, child_assembly_id: "child",
      created_at: ASSEMBLY.createdAt, updated_at: ASSEMBLY.updatedAt, position: 10, quantity: 1,
      child_assembly: { id: "child", name: "Point", reference_code: null, unit: "u", ds_cents: 9000, avg_time_hours: 2 },
    };
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, members: [member],
      items: [{ ...ASSEMBLY.items[0], position: 20 }] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={onSubmit} />);
    const factor = screen.getByLabelText("Coefficient MO");
    await user.clear(factor);
    await user.type(factor, "1.25");
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));
    expect(onSubmit.mock.calls[0][0]).toMatchObject({ items: [{ position: 20, kMo: 1.25 }], members: [{ position: 10 }] });
  });

  it("weights two levels of sub-kits once, including their own labor coefficients", async () => {
    const user = userEvent.setup({ delay: null });
    const member = (id: string, quantity: number) => ({
      id, tenant_id: ASSEMBLY.items[0].tenant_id, parent_assembly_id: ASSEMBLY.id, child_assembly_id: id,
      created_at: ASSEMBLY.createdAt, updated_at: ASSEMBLY.updatedAt, position: 1, quantity,
      child_assembly: { id, name: id, reference_code: null, unit: "u", ds_cents: 200, avg_time_hours: null },
    });
    const fetchChild = vi.spyOn(client, "fetchEstimateAssembly").mockImplementation(async id => ({
      ...ASSEMBLY, id, directCostCents: 400,
      items: [{ ...ASSEMBLY.items[0], h_mo: 0.5, k_mo: 1.5 }],
      members: id === "child-time" ? [member("nested-time", 2)] : [],
    }));
    render(<AssemblyEditorDialog isSubmitting={false} initialValue={{ ...ASSEMBLY, members: [member("child-time", 0.4)] }}
      supplyTypes={SUPPLY_TYPES} laborRoles={LABOR_ROLES} onClose={vi.fn()} onSubmit={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: /Temps avec K MO.*2,9 h/ }));
    expect(screen.getByRole("table")).toHaveTextContent(/Total2,6 h2,9 h/);
    expect(screen.getByText("Coût direct estimé").nextElementSibling).toHaveTextContent("91,60");
    expect(fetchChild).toHaveBeenCalledTimes(2);
  });
});
