import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { collectSupplies, type Item } from "@/lib/estimates/consultation/needs";
import { readSupplyConsultation } from "@/lib/estimates/consultation/read";
import SupplyConsultationDialog from "./SupplyConsultationDialog";
import { openWorkspace } from "./workspace";

vi.mock("@/lib/estimates/consultation/read", () => ({ readSupplyConsultation: vi.fn() }));

const item = { id: "ligne", version_id: "version", title: "Coude DN 20", unit_code: "u", unit_price_ht_cents: 510,
  pricing_status: "priced", line_nature: "supply_only", item_type: "line", quantity: 3, source_metadata: {} } as Item;
const snapshot = (line: Item) => {
  const options = { currency: "EUR", today: "2026-12-13" } as const;
  return { scope: "entreprise/membre/version", note: "", ...options,
    groups: collectSupplies([line], [], { ...options, tariffs: new Map(), references: new Map(), staleDays: 90 }) };
};
beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.mocked(readSupplyConsultation).mockReset().mockResolvedValue(snapshot(item));
});
afterEach(cleanup);

it("garde les décisions dans l’onglet, puis sur demande dans le profil, sans écraser celles d’une autre fenêtre", () => {
  const scope = "tenant/member/version";
  const first = openWorkspace(scope)!;
  const work = { ...first.initial, choices: { tube: { selected: true, amount: "85", basis: "A" } } };
  expect(first.save(work, false)).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(openWorkspace(scope)?.initial).toEqual(work);
  const second = openWorkspace(scope)!;
  expect(first.save(work, true)).toBe(true);
  expect(sessionStorage.length).toBe(0);
  expect(second.unchanged()).toBe(false);
  expect(second.save(first.initial, true)).toBe(false);
  expect(openWorkspace(scope)?.initial).toEqual(work);
  for (const other of ["tenant/other/version", "other/member/version", "tenant/member/other"]) {
    expect(openWorkspace(other)?.initial.choices).toEqual({});
  }
  expect(first.save(work, false)).toBe(true);
  expect(localStorage.length).toBe(0);
  expect(openWorkspace(scope)?.initial).toEqual(work);
});

async function prepare() {
  const user = userEvent.setup();
  const patch = vi.fn(), close = vi.fn();
  const view = render(<SupplyConsultationDialog versionId="version" items={[item]} numbers={{}} onPatchItem={patch} onClose={close} />);
  await user.type(await screen.findByLabelText(/Fournisseurs séparés/), "Fictif");
  await user.type(screen.getByLabelText("Réponse souhaitée"), "2026-12-20");
  await user.click(screen.getByRole("button", { name: /Valider les quantités/ }));
  expect(await screen.findByTestId("supply-consultation-preview")).toHaveTextContent("3 u");
  await user.type(screen.getByLabelText("Date de l’offre de Fictif"), "2026-12-02");
  await user.type(screen.getByLabelText("Prix HT de Coude DN 20 chez Fictif"), "4,25");
  const check = () => user.click(screen.getByRole("button", { name: /Vérifier la reprise/ }));
  await check();
  await screen.findByRole("dialog", { name: "Coût chantier" });
  return { user, check, patch, close, view };
}

it("garde le prix interne, attend la confirmation et reprend uniquement le coût de la ligne", async () => {
  const { patch, user, check } = await prepare();
  expect(screen.getByTestId("supply-consultation-preview")).not.toHaveTextContent(/4,25|5,10|Fictif/);
  await user.click(screen.getByRole("button", { name: "Annuler" }));
  expect(patch).not.toHaveBeenCalled();
  await check();
  await user.click(await screen.findByRole("button", { name: "Enregistrer le coût chantier" }));
  await waitFor(() => expect(patch).toHaveBeenCalledExactlyOnceWith("ligne", { unit_price_ht_cents: 425,
    selected_supplier_price_id: null, fo_price_origin: expect.objectContaining({ kind: "site",
      site: expect.objectContaining({ supplier: "Fictif", offer_date: "2026-12-02" }) }) }, { persist: true }));
});

it("refuse la reprise si la ligne change après l’ouverture de la confirmation", async () => {
  const { patch, user } = await prepare();
  vi.mocked(readSupplyConsultation).mockResolvedValue(snapshot({ ...item, quantity: 6 }));
  await user.click(screen.getByRole("button", { name: "Enregistrer le coût chantier" }));
  await screen.findByText("Consultation à actualiser");
  expect(patch).not.toHaveBeenCalled();
});
