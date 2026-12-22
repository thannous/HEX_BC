import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readSaleReferences, recordSaleReference } from "@/app/dashboard/_actions/sale-references";
import { saleSubjects } from "@/lib/estimates/review/sales-history";
import type { Item } from "@/lib/estimates/review/lines";
import type { ReferenceList } from "@/lib/estimates/sale-references/contract";
import SalePanel from "./SalePanel";

vi.mock("@/app/dashboard/_actions/sale-references", () => ({ readSaleReferences: vi.fn(), recordSaleReference: vi.fn() }));
vi.mock("../v3/V3LineCells", () => ({ useEstimateV3Grid: () => ({
  lines: new Map([["tube", { pricing_status: "priced", cost_ht_cents: 0 }]]),
}) }));
const item = { id: "tube", title: "Tube 50", quantity: 8, item_type: "line", product_id: "catalogue", parent_id: null,
  pricing_status: "priced", line_nature: "supply_only", unit_code: "ml", version_id: "version" } as Item;
const query = { projectId: "project", versionId: "version", subjectId: "tube", token: "now", owner: { tenantId: "org", userId: "u" } };
const history: ReferenceList = {
  subjectKey: saleSubjects([item])[0].key, quantity: 8, currency: "EUR", partial: false, canRecord: true,
  rows: Array.from({ length: 50 }, (_, i) => ({
    id: String(i), project: "Affaire " + (i + 1), cents: 2020 + i, date: "2026-01-01",
    status: i === 49 ? "internal" : "accepted", visibility: "personal", unit: "ml", note: "Hors traçage",
    source: "D3", quantity: 42, comparable: i !== 1,
  })),
};
function openPanel() {
  const apply = vi.fn().mockResolvedValue(true);
  const close = vi.fn();
  render(<SalePanel query={query} item={item} items={[item]} flags={{}} currency="EUR" apply={apply} close={close} />);
  return { apply, close };
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readSaleReferences).mockResolvedValue(history);
});
afterEach(cleanup);

it("borne la liste à trois ventes, réinitialise la sélection et le filtre", async () => {
  const { apply } = openPanel();
  await screen.findByText("Voir plus (47)");
  expect(screen.getAllByText(/^Affaire /)).toHaveLength(3);
  fireEvent.click(screen.getByText("Affaire 1"));
  fireEvent.change(screen.getByLabelText("Page de références"), { target: { value: "16" } });
  expect(screen.getAllByText(/^Affaire /)).toHaveLength(2);
  expect(screen.queryByText("Hors traçage")).toBeNull();
  fireEvent.change(screen.getByLabelText("Filtrer les références"), { target: { value: "internal" } });
  expect(screen.getByText("Affaire 50")).toBeTruthy();
  expect(screen.queryByLabelText("Page de références")).toBeNull();
  expect(apply).not.toHaveBeenCalled();
});

it("refuse le périmètre inconnu et impose uniquement le PU confirmé même sans coût", async () => {
  const { apply, close } = openPanel();
  fireEvent.click(await screen.findByText("Affaire 2"));
  fireEvent.click(screen.getByText("Appliquer à la ligne"));
  expect(screen.queryByText("Confirmer")).toBeNull();
  fireEvent.click(screen.getByText("Affaire 1"));
  expect(screen.getByText("Marge inconnue")).toBeTruthy();
  fireEvent.click(screen.getByText("Appliquer à la ligne"));
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Confirmer"));
  await waitFor(() => expect(close).toHaveBeenCalled());
  expect(apply.mock.calls[0][0][0].patch).toEqual({ imposed_pu_ht_cents: 2020 });
});

it("ne déclare pas un enregistrement après réessai, garde la saisie privée par défaut", async () => {
  vi.mocked(readSaleReferences).mockResolvedValueOnce(null);
  vi.mocked(recordSaleReference).mockResolvedValue(true);
  const { apply } = openPanel();
  fireEvent.click(await screen.findByText("Réessayer"));
  fireEvent.click(await screen.findByText("Ajouter"));
  for (const [label, value] of [["Affaire", "Chantier"], ["Devis et ligne source", "D-35"], ["Date du prix", "2025-12-01"],
    ["PU HT avant remise (EUR/ml)", "51,40"], ["Quantité (ml)", "2,5"], ["Prestations et limites", "Hors pose"]]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByText("Enregistrer"));
  await screen.findByText(/Référence enregistrée/);
  expect(recordSaleReference).toHaveBeenCalledWith(expect.objectContaining({
    cents: 5140, quantity: 2.5, visibility: "personal", confirmed: false, status: "internal",
  }));
  expect(apply).not.toHaveBeenCalled();
});
