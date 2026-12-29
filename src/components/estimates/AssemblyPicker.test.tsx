import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import { parseKitPriceOptions, type KitPriceChoice, type KitPriceOptions } from "@/lib/estimates/kit-price-sources";

const id = (suffix: string) => `c8a00000-0000-4000-8000-${suffix.padStart(12, "0")}`;

// Recorded at 30 €, with nothing in its lines to say so.
const { historic } = vi.hoisted(() => ({ historic: { directCostCents: 3000, lineCostCents: 0 } }));
vi.mock("@/lib/estimates/assemblies-client", () => ({
  fetchEstimateAssemblies: vi.fn(async () => [
    { id: id("401"), name: "Kit tube", description: null, unit: "u", itemCount: 2, targetPriceCents: null, referenceCode: "K_Fictif_20", directCostCents: 4714 },
    { id: id("403"), name: "Kit raccord", description: null, unit: "u", itemCount: 1, targetPriceCents: null },
    { id: id("405"), name: "Ancien ouvrage", description: null, unit: "u", itemCount: 2, targetPriceCents: null, ...historic },
  ]),
  fetchEstimateAssembly: vi.fn(async (assemblyId: string) => ({
    id: assemblyId, name: assemblyId === id("401") ? "Kit tube" : "Kit raccord", description: null,
    directCostCents: 0, averageTimeHours: 0, targetPriceCents: null, items: [], ...(assemblyId === id("405") ? historic : {}),
  })),
}));

const { AssemblyPicker } = await import("@/components/estimates/AssemblyPicker");
const { fetchEstimateAssemblies } = await import("@/lib/estimates/assemblies-client");

const kit = (assemblyId: string, name: string, tariffs: boolean) => ({
  assembly_id: assemblyId, name,
  lines: [{
    assembly_item_id: assemblyId === id("401") ? id("501") : id("506"), assembly_id: assemblyId, title: `Ligne ${name}`,
    unit: "u", product_id: id("121"), product_reference: null, product_designation: "Article", reference_price_cents: 1000,
    tariffs: tariffs ? [{
      supplier_price_id: assemblyId === id("401") ? id("301") : id("310"), supplier_id: id("111"), supplier_name: "Acier",
      supplier_reference: null, unit: "u", line_price_cents: 900, valid_from: "2026-12-01", valid_to: "2027-03-01",
      validity_end: "2027-03-01", validity_state: "current",
    }] : [],
  }],
});
const options = (tariffs: boolean): KitPriceOptions => parseKitPriceOptions({
  day: "2026-12-09", currency: "EUR", kits: [kit(id("401"), "Kit tube", tariffs), kit(id("403"), "Kit raccord", tariffs)],
});

type InsertKit = (assemblyId: string, priceChoices: KitPriceChoice[]) => Promise<boolean | void>;

function renderPicker(input: { tariffs: boolean; anchorItemId?: string | null; onInsert?: Mock<InsertKit> }) {
  const onInsert = input.onInsert ?? vi.fn<InsertKit>(async () => true);
  const onClose = vi.fn();
  const loadPriceOptions = vi.fn(async () => options(input.tariffs));
  render(<AssemblyPicker isOpen isReadOnly={false} anchorItemId={input.anchorItemId ?? null} onClose={onClose}
    onInsert={onInsert} loadPriceOptions={loadPriceOptions} />);
  return { onInsert, onClose, loadPriceOptions };
}

async function chooseBothKits() {
  fireEvent.click(await screen.findByRole("button", { name: /Kit tube/ }));
  fireEvent.click(screen.getByRole("button", { name: /Kit raccord/ }));
  fireEvent.click(screen.getByRole("button", { name: "Ajouter les 2 ouvrages" }));
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("AssemblyPicker, kits lot B", () => {
  it("shows each ouvrage's code and direct cost per unit beside its target price", async () => {
    renderPicker({ tariffs: false });
    const row = await screen.findByRole("button", { name: /Kit tube/ });
    expect(row.textContent?.replace(/\s/g, " ")).toContain("K_Fictif_20 -2 composants- u- coût direct 47,14 € / u- sans prix cible");
    expect(screen.getByRole("button", { name: /Kit raccord/ }).textContent).not.toContain("coût direct");
  });

  it("says before the insertion that a recorded cost is not what the lines give (#1588)", async () => {
    renderPicker({ tariffs: false });
    const row = await screen.findByRole("button", { name: /Ancien ouvrage/ });
    expect(row.textContent?.replace(/\s/g, " ")).toContain("coût direct 30,00 € / u- lignes 0,00 €");
    fireEvent.click(row);
    expect(await screen.findByText(/^Les lignes donnent 0,00\s€, pas le coût enregistré\./)).toBeVisible();
  });

  it("keeps the single-kit button and inserts at reference prices when no line has a valid tariff", async () => {
    const { onInsert, onClose, loadPriceOptions } = renderPicker({ tariffs: false });
    fireEvent.click(await screen.findByRole("button", { name: /Kit tube/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ajouter « Kit tube » - sans prix cible" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(loadPriceOptions).toHaveBeenCalledWith([id("401")]);
    expect(onInsert).toHaveBeenCalledWith(id("401"), []);
  });

  it("shows a quote-specific K FO change even when no price selection is necessary", async () => {
    const { onInsert, loadPriceOptions } = renderPicker({ tariffs: false });
    const data = options(false);
    data.kits = [{ ...data.kits[0], kfo_lines: [{ title: "Tube", assembly_item_id: id("501"),
      k_fo: 1.15, base: 1.15, preference: 1.05, included: null, transport_mode: null, supply_type_id: id("20") }] }];
    loadPriceOptions.mockResolvedValueOnce(data);
    fireEvent.click(await screen.findByRole("button", { name: /Kit tube/ }));
    fireEvent.click(screen.getByRole("button", { name: /Ajouter « Kit tube »/ }));
    expect(await screen.findByText(/Tube - K FO 1,15 → 1,05 - préférence/)).toBeVisible();
    expect(screen.queryByLabelText("Prendre les prix chez")).toBeNull();
    expect(onInsert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter « Kit tube »" }));
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith(id("401"), []));
  });

  it("inserts several kits with one price form, in the order chosen", async () => {
    const { onInsert, onClose, loadPriceOptions } = renderPicker({ tariffs: true });
    await chooseBothKits();
    expect(await screen.findByText("Prix des articles")).toBeInTheDocument();
    expect(loadPriceOptions).toHaveBeenCalledWith([id("401"), id("403")]);
    fireEvent.change(screen.getByLabelText("Prendre les prix chez"), { target: { value: id("111") } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter les 2 ouvrages" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onInsert.mock.calls).toEqual([
      [id("401"), [{ assembly_item_id: id("501"), supplier_price_id: id("301") }]],
      [id("403"), [{ assembly_item_id: id("506"), supplier_price_id: id("310") }]],
    ]);
  });

  it("after the active line, sends the kits in reverse so they read in the order chosen", async () => {
    const { onInsert, onClose } = renderPicker({ tariffs: false, anchorItemId: id("999") });
    await chooseBothKits();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onInsert.mock.calls.map((call) => call[0])).toEqual([id("403"), id("401")]);
  });

  it("stops at a refused kit and keeps the picker open", async () => {
    const onInsert = vi.fn(async () => false);
    const { onClose } = renderPicker({ tariffs: false, onInsert });
    await chooseBothKits();
    await waitFor(() => expect(onInsert).toHaveBeenCalledTimes(1));
    expect(onClose).not.toHaveBeenCalled();
  });

  it("retries only the remaining kit and retains its tariff choice", async () => {
    const onInsert = vi.fn<InsertKit>().mockResolvedValueOnce(true).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const { onClose } = renderPicker({ tariffs: true, onInsert });
    await chooseBothKits();
    fireEvent.change(await screen.findByLabelText("Source du prix de Ligne Kit raccord"), { target: { value: id("310") } });
    fireEvent.click(screen.getByRole("button", { name: "Ajouter les 2 ouvrages" }));
    await screen.findByText(/1 ouvrage a été ajouté/);

    expect(screen.queryByRole("region", { name: "Prix des articles de Kit tube" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ajouter « Kit raccord »" }));

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    const kitRaccord = [id("403"), [{ assembly_item_id: id("506"), supplier_price_id: id("310") }]];
    expect(onInsert.mock.calls).toEqual([[id("401"), []], kitRaccord, kitRaccord]);
  });

  it("ignores a pending price response after closing the picker", async () => {
    const pending = Promise.withResolvers<KitPriceOptions>();
    const loadPriceOptions = vi.fn(() => pending.promise);
    const onInsert = vi.fn<InsertKit>(async () => true);
    const onClose = vi.fn();
    const picker = (isOpen: boolean) => <AssemblyPicker isOpen={isOpen} isReadOnly={false} anchorItemId={null}
      onClose={onClose} onInsert={onInsert} loadPriceOptions={loadPriceOptions} />;
    const { rerender } = render(picker(true));
    await chooseBothKits();
    expect(loadPriceOptions).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Fermer le sélecteur d'ouvrages" }));
    expect(onClose).toHaveBeenCalledOnce();
    rerender(picker(false));
    rerender(picker(true));

    await act(async () => pending.resolve(options(false)));

    expect(onInsert).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("retries the price preview instead of silently bypassing K FO changes", async () => {
    const onInsert = vi.fn(async () => true);
    const onClose = vi.fn();
    const request = vi.fn(async () => options(false)).mockRejectedValueOnce(new Error("Prix indisponibles."));
    render(<AssemblyPicker isOpen isReadOnly={false} anchorItemId={null} onClose={onClose} onInsert={onInsert}
      loadPriceOptions={request} />);
    fireEvent.click(await screen.findByRole("button", { name: /Kit tube/ }));
    fireEvent.click(screen.getByRole("button", { name: "Ajouter « Kit tube » - sans prix cible" }));
    expect(await screen.findByText(/Prix indisponibles\./)).toBeInTheDocument();
    expect(onInsert).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer la vérification des prix et K FO" }));
    expect(request).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onInsert).toHaveBeenCalledWith(id("401"), []);
  });
});

describe("AssemblyPicker, search", () => {
  it("keeps a large paste within the library query limit", async () => {
    const user = userEvent.setup();
    renderPicker({ tariffs: false });
    const field = screen.getByLabelText("Rechercher");
    const term = "tube-".repeat(100);
    await user.click(field);
    await user.paste(term + "suite");
    expect(field).toHaveValue(term);
    await waitFor(() => expect(fetchEstimateAssemblies).toHaveBeenCalledWith({ search: term, limit: 100, order: "recent" }));
  });

  it("asks the server for an ouvrage the recent list does not hold, and inserts it", async () => {
    const older = { id: id("409"), name: "Tuyauterie inox 304L sertie - 18,0x1,0", description: null, unit: "ml",
      itemCount: 9, targetPriceCents: null };
    (fetchEstimateAssemblies as Mock).mockImplementation(async (query?: { search?: string }) =>
      query?.search ? [older] : [
        { id: id("401"), name: "Kit tube", description: null, unit: "u", itemCount: 2, targetPriceCents: null },
      ]);
    const { onInsert, loadPriceOptions } = renderPicker({ tariffs: false });
    await screen.findByRole("button", { name: /Kit tube/ });
    loadPriceOptions.mockResolvedValue(parseKitPriceOptions({ day: "2026-12-09", currency: "EUR", kits: [] }));

    fireEvent.change(screen.getByLabelText("Rechercher"), { target: { value: "18,0x1,0" } });

    fireEvent.click(await screen.findByRole("button", { name: /Tuyauterie inox 304L sertie/ }));
    expect(fetchEstimateAssemblies).toHaveBeenCalledWith({ search: "18,0x1,0", limit: 100, order: "recent" });
    expect(screen.queryByRole("button", { name: /Kit tube/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Ajouter « Tuyauterie inox 304L sertie/ }));
    await waitFor(() => expect(onInsert).toHaveBeenCalledWith(id("409"), []));
  });

  it("never leaves the results of an earlier text clickable while the new search loads", async () => {
    const tube = { id: id("411"), name: "Tuyauterie tube cuivre", description: null, unit: "ml", itemCount: 3,
      targetPriceCents: null };
    let releaseValve: (value: unknown[]) => void = () => undefined;
    (fetchEstimateAssemblies as Mock).mockImplementation(async (query?: { search?: string }) => {
      if (query?.search === "tube cuivre") return [tube];
      if (query?.search === "vanne") return new Promise((resolve) => { releaseValve = resolve; });
      return [];
    });
    renderPicker({ tariffs: false });

    fireEvent.change(screen.getByLabelText("Rechercher"), { target: { value: "tube cuivre" } });
    await screen.findByRole("button", { name: /Tuyauterie tube cuivre/ });
    fireEvent.change(screen.getByLabelText("Rechercher"), { target: { value: "vanne" } });

    await waitFor(() => expect(fetchEstimateAssemblies).toHaveBeenCalledWith({ search: "vanne", limit: 100, order: "recent" }));
    expect(screen.queryByRole("button", { name: /Tuyauterie tube cuivre/ })).not.toBeInTheDocument();
    releaseValve([]);
    expect(await screen.findByText("Aucun ouvrage trouvé.")).toBeInTheDocument();
  });
});
