import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes guarded here (kits, lot B: a kit from the articles selected in Produits):
 *  1. the kit does not start from the articles selected, or loses their reference price or laying values;
 *  2. a draft or an archived article becomes a kit line, which the editor's catalogue search never offers;
 *  3. an article without a reference price blocks the kit instead of being a flagged line;
 *  4. nothing says the kit was created, or the selection stays on the rows;
 *  5. a viewer is offered the action the server refuses.
 * The page runs on its real fetch helper, SWR and editor; only the network and the router are replaced.
 */

const { navigation } = vi.hoisted(() => ({ navigation: { search: "" } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/products",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

import ProductsPage from "@/app/dashboard/products/page";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";

const ROLE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
type Overrides = Record<string, unknown>;
const product = (index: number, overrides: Overrides = {}) => ({
  id: `dddddddd-dddd-4ddd-8ddd-00000000000${index}`,
  created_at: "2026-11-10T08:00:00.000Z", updated_at: "2026-11-10T08:00:00.000Z",
  reference: `ART-${index}`, designation: `Article de démonstration ${index}`, category: "Supportage", product_type: "Collier",
  material: "Acier galvanisé", grade: null, dimensions: null, standard: null, unit: "u", unit_price_cents: 0,
  reference_quantity: null, reference_transport_mode: null, reference_price_validation_id: null, is_active: true,
  catalogue_status: "validated", supply_type_id: null, reliability_score: null, _supplyTypeName: null, _status: "active",
  _priceStatus: "none", _supplierPriceCount: 0, _bestSupplierPriceCents: null, _bestSupplierName: null,
  _bestSupplierPriceUpdatedAt: null, _referencePriceSourceOrderId: null, _referencePriceSourceOrderReference: null,
  _referencePriceSourceSupplierName: null, _referencePriceSourceDate: null,
  labor_hours_per_unit: null, labor_role_id: null, default_k_fo: null, default_k_mo: null,
  ...overrides,
});
const ITEMS = [
  product(1, { unit_price_cents: 1250, labor_hours_per_unit: 0.75, labor_role_id: ROLE_ID, default_k_fo: 1.1, default_k_mo: 1.2 }),
  product(2),
  product(3, { catalogue_status: "draft", unit_price_cents: 900 }),
  product(4, { is_active: false, _status: "archived", unit_price_cents: 700 }),
];
const PAGE_PAYLOAD = {
  items: ITEMS,
  pagination: { page: 1, size: 25, totalItems: ITEMS.length, totalPages: 1 },
  counters: { active: 3, covered: 0, withoutSupplierPrice: 4, stale: 0, withReferencePrice: 3, withoutReferencePrice: 1 },
  facets: { materials: [], categories: [], units: [] },
  supplyTypes: [],
};
const ROLE = {
  id: ROLE_ID, tenant_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", user_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  name: "Monteur", hourly_rate_cents: 5200, is_active: true, position: 1,
  created_at: "2026-11-10T08:00:00.000Z", updated_at: "2026-11-10T08:00:00.000Z",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
type Call = { url: URL; init?: RequestInit };
const calls: Call[] = [];
const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
  const url = new URL(input, "http://localhost");
  calls.push({ url, init });
  if (url.pathname === "/api/estimates/assemblies" && init?.method === "POST") {
    const body = JSON.parse(String(init.body)) as { name: string };
    if (body.name === "Kit refusé") {
      return json({ ok: false, error: { code: "ESTIMATE_ASSEMBLY_NAME_TAKEN", message: "Un ouvrage porte déjà ce nom." } }, 409);
    }
    return json({ ok: true, data: { assembly: {
      id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", name: body.name,
      created_at: "2026-12-10T08:00:00.000Z", updated_at: "2026-12-10T08:00:00.000Z", items: [], members: [],
    } } }, 201);
  }
  if (url.pathname === "/api/estimates/assemblies") {
    return json({ ok: true, data: { assemblies: [], labor_roles: [ROLE], supply_types: [] } });
  }
  return json({ ok: true, data: PAGE_PAYLOAD });
});
const assemblyWrites = () => calls
  .filter((call) => call.url.pathname === "/api/estimates/assemblies" && call.init?.method === "POST")
  .map((call) => JSON.parse(String(call.init?.body)) as { name: string; items: Array<Record<string, unknown>> });

function renderPage(tenantRole: UserProfile["tenant_role"] = "engineer") {
  const profile: UserProfile = {
    id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", full_name: "Camille Martin", phone: null, job_title: null, work_email: null,
    role: "buyer", ui_mode: "simplified", tenant_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", tenant_role: tenantRole,
  };
  render(
    <UserProvider initialUserEmail="camille@example.test" initialProfile={profile}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ProductsPage />
      </SWRConfig>
    </UserProvider>,
  );
}

describe("catalogue page, a kit from the articles selected", () => {
  beforeEach(() => {
    calls.length = 0;
    navigation.search = "";
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("opens the ouvrage editor with one linked line per validated article selected, and creates the kit (1, 2, 3, 4)", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: "Sélectionner les articles de cette page" }));
    const actions = screen.getByRole("group", { name: "Actions sur les articles sélectionnés" });
    expect(within(actions).getByText("2 brouillons ou articles archivés non repris")).toBeVisible();
    await user.click(within(actions).getByRole("button", { name: "Créer un kit avec 2 articles" }));

    const editor = await screen.findByRole("dialog", { name: "Nouvel ouvrage" });
    const lines = within(editor).getAllByTestId("assembly-item-row");
    expect(lines.map(row => within(row).getByRole("link", { name: /Modifier l’article Article de démonstration/ }).textContent))
      .toEqual(["Article de démonstration 1", "Article de démonstration 2"]);
    expect(within(editor).getByRole("button", { name: /1 prix manquant.*Voir les lignes/ })).toBeVisible();
    await user.click(within(lines[0]).getByRole("button", { name: "Détail de la ligne 1" }));
    expect(within(lines[0]).getByLabelText("Désignation de la ligne *")).toHaveValue(ITEMS[0].designation);
    // The member's role is listed once the editor's options are read: the article's role is taken.
    expect(within(editor).getAllByLabelText("Rôle de main-d’œuvre")[0]).toHaveValue(ROLE_ID);

    await user.type(within(editor).getByLabelText("Nom de l'ouvrage *"), "Kit de démonstration");
    await user.click(within(editor).getByRole("button", { name: "Enregistrer" }));

    await waitFor(() => expect(assemblyWrites()).toHaveLength(1));
    expect(assemblyWrites()[0]).toEqual(expect.objectContaining({ name: "Kit de démonstration" }));
    expect(assemblyWrites()[0].items).toEqual([
      expect.objectContaining({
        product_id: ITEMS[0].id, title: "Article de démonstration 1", default_quantity: 1, unit_cost_ht_cents: 1250,
        h_mo: 0.75, labor_role_id: ROLE_ID, k_fo: 1.1, k_mo: 1.2, position: 1,
      }),
      expect.objectContaining({
        product_id: ITEMS[1].id, title: "Article de démonstration 2", default_quantity: 1, unit_cost_ht_cents: 0,
        h_mo: 0, labor_role_id: null, k_fo: 1, k_mo: 1, position: 2,
      }),
    ]);
    expect(await screen.findByText("Ouvrage « Kit de démonstration » créé dans la bibliothèque d’ouvrages. Brouillon à valider avant utilisation en devis.")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Nouvel ouvrage" })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Actions sur les articles sélectionnés" })).not.toBeInTheDocument();
  });

  it("keeps the editor and its lines open, and says why, when the kit is refused", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: `Sélectionner ${ITEMS[0].designation}` }));
    await user.click(screen.getByRole("button", { name: "Créer un kit avec 1 article" }));
    const editor = await screen.findByRole("dialog", { name: "Nouvel ouvrage" });
    await user.type(within(editor).getByLabelText("Nom de l'ouvrage *"), "Kit refusé");
    await user.click(within(editor).getByRole("button", { name: "Enregistrer" }));

    expect(await within(editor).findByText("Un ouvrage porte déjà ce nom.")).toBeVisible();
    expect(within(editor).getAllByTestId("assembly-item-row")).toHaveLength(1);
    expect(screen.getByRole("group", { name: "Actions sur les articles sélectionnés" })).toBeInTheDocument();
  });

  it("offers no kit when only drafts or archived articles are selected, and no selection to a viewer (2, 5)", async () => {
    const user = userEvent.setup({ delay: null });
    renderPage();
    await user.click(await screen.findByRole("checkbox", { name: `Sélectionner ${ITEMS[2].designation}` }));
    expect(screen.queryByRole("button", { name: /^Créer un kit/ })).not.toBeInTheDocument();

    cleanup();
    renderPage("viewer");
    await screen.findByText(ITEMS[0].designation);
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Créer un kit/ })).not.toBeInTheDocument();
  });
});
