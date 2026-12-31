import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expandSupplies, loadBook, searchSupplies } from "@/lib/estimates/consultation/catalogue-actions";
import type { Article } from "@/lib/estimates/consultation/net-prices";
import { CatalogueConsultation } from "./CatalogueConsultation";

vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ tenantId: "entreprise", profile: { id: "membre" } }),
}));
vi.mock("@/lib/estimates/consultation/catalogue-actions", () => ({
  searchSupplies: vi.fn(),
  loadBook: vi.fn(),
  expandSupplies: vi.fn(),
}));

const ids = Array.from({ length: 3 }, () => crypto.randomUUID()).sort();
const article = (id: string): Article => ({
  id,
  reference: null,
  designation: "Article " + (ids.indexOf(id) + 1),
  details: "",
  unit: "u",
  transport: null,
  price: 100,
  old: false,
  revision: "V1",
  quantity: 1,
});
beforeEach(() => {
  vi.mocked(searchSupplies).mockResolvedValue(ids.map((id) => ({ id, name: article(id).designation, code: null })));
  vi.mocked(loadBook)
    .mockReset()
    .mockImplementation(async (_scope, list) => ({ admin: true, links: [], sellers: [], articles: list.map(article) }));
  vi.mocked(expandSupplies).mockImplementation(async () => ({ articles: [article(ids[0])], issues: [], included: [] }));
});
afterEach(cleanup);

function show(kits: boolean) {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <CatalogueConsultation scope="entreprise/membre" ids={[]} kits={kits} />
    </SWRConfig>,
  );
  return userEvent.setup();
}

it("garde la liste, le focus et les quantités saisies en cochant d'autres articles", async () => {
  const user = show(false);
  const third = await screen.findByRole("checkbox", { name: /Article 3/ });
  const reads = vi.mocked(loadBook).mock.calls.length;
  await user.click(third);
  expect(screen.queryByText("Recherche…")).toBeNull();
  expect(third).toBeInTheDocument();
  expect(third).toHaveFocus();
  expect(loadBook).toHaveBeenCalledTimes(reads);
  const quantity = () => screen.getByLabelText("Quantité de Article 3");
  await user.clear(quantity());
  await user.type(quantity(), "250");
  await user.click(screen.getByRole("checkbox", { name: /Article 1/ }));
  expect(await screen.findByLabelText("Quantité de Article 1")).toHaveValue("1");
  expect(quantity()).toHaveValue("250");
  await user.click(third);
  await user.click(third);
  expect(quantity()).toHaveValue("1");
});

it("revient aux quantités composées quand la sélection d'ouvrages change", async () => {
  const user = show(true);
  await user.click(await screen.findByRole("checkbox", { name: /Article 1/ }));
  const quantity = await screen.findByLabelText("Quantité de Article 1");
  await user.clear(quantity);
  await user.type(quantity, "250");
  await user.click(screen.getByRole("checkbox", { name: /Article 2/ }));
  expect(await screen.findByLabelText("Quantité de Article 1")).toHaveValue("1");
});
