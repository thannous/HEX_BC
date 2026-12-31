import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useState } from "react";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";
import { loadBook, previewTariffs, recordTariffs } from "@/lib/estimates/consultation/catalogue-actions";
import { createBatch, hasSupplierReply, type Batch } from "@/lib/estimates/consultation/drafts";
import { articleBasis, type Article } from "@/lib/estimates/consultation/net-prices";
import { NetTable } from "./NetTable";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/estimates/consultation/catalogue-actions", () => ({
  loadBook: vi.fn(),
  previewTariffs: vi.fn(),
  recordTariffs: vi.fn(),
}));
afterEach(cleanup);

const today = "2026-12-07";
const supplier = crypto.randomUUID();
const article: Article = {
  id: crypto.randomUUID(),
  reference: "INT-R20",
  designation: "Raccord",
  details: "DN20",
  unit: "u",
  transport: null,
  price: 400,
  old: false,
  revision: "V1",
  quantity: 1,
};
let latest: Batch;

function Table() {
  const [batch, setBatch] = useState(() => {
    const line = {
      key: article.id,
      basis: articleBasis(article),
      title: article.designation,
      details: article.details,
      unit: "u",
      quantity: 20,
      estimate: null,
      measured: null,
      sources: [],
      lines: [],
      indices: [],
    };
    const created = createBatch([line], ["Atelier"], today, "EUR", []);
    created.recipients[0].supplierId = supplier;
    return created;
  });
  useEffect(() => {
    latest = batch;
  }, [batch]);
  return (
    <SWRConfig value={{ provider: () => new Map() }}>
      <NetTable scope="t/u" batch={batch} today={today} editable update={setBatch} ready={async () => true} />
    </SWRConfig>
  );
}

it("ne prend pas la date proposée pour une réponse, puis annonce le tarif remplacé et l'article interrompu", async () => {
  const user = userEvent.setup();
  vi.mocked(loadBook).mockResolvedValue({
    admin: true,
    articles: [article],
    sellers: [{ id: supplier, name: "Atelier" }],
    links: [],
  });
  const old = { version: "r1", cents: 250, unit: "u", active: true, transport: "included" as const, until: "2027-01-30" };
  const preview = { impact: [], replaced: [{ product: article.id, supplier, ...old }] };
  vi.mocked(previewTariffs).mockResolvedValue(preview);
  vi.mocked(recordTariffs).mockResolvedValue({ archived: 0, applied: 0, ok: false, product: article.id });
  render(<Table />);
  const open = async () => user.click(await screen.findByRole("button", { name: /^Saisir le net/ }));
  const save = () => user.click(screen.getByRole("button", { name: "Enregistrer l'offre" }));
  await open();
  await user.type(screen.getByLabelText("Référence fournisseur"), "A20");
  await save();
  expect(latest.recipients[0]).toMatchObject({ date: "", articles: [{ quoteRef: "A20" }] });
  expect(hasSupplierReply(latest.recipients[0])).toBe(false);
  await open();
  await user.type(screen.getByLabelText(/^Prix net personnalisé/), "2,05");
  await save();
  expect(latest.recipients[0].date).toBe(today);

  await user.click(screen.getByRole("button", { name: "Archiver les tarifs (1)" }));
  expect(
    await screen.findByText(/Remplace 2,50\s€ \/ u, transport inclus, valable jusqu'au 30\/01\/2027/),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Confirmer l'archivage" }));
  expect(await screen.findByText(/Opération interrompue sur INT-R20\./)).toBeVisible();
  expect(recordTariffs).toHaveBeenCalledWith("t/u", [expect.objectContaining({ net: 205 })], false, JSON.stringify(preview));
});
