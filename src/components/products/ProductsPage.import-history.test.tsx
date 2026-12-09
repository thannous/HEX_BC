import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes guarded here (history and undo of the products and prices template import, Produits page):
 *  1. A confirmed template import cannot be found again, nor undone, from the Produits page.
 * The page runs on its real fetch helper and SWR; only the network and the router are replaced.
 */

const { navigation } = vi.hoisted(() => ({ navigation: { search: "" } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/products",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

import ProductsPage from "@/app/dashboard/products/page";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import type { CatalogueImportBatch } from "@/lib/catalogue/import-review-contract";

const USER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BATCH = "b0000000-0000-4000-8000-000000000009";
const PAGE_PAYLOAD = {
  items: [],
  pagination: { page: 1, size: 25, totalItems: 0, totalPages: 0 },
  counters: { active: 0, covered: 0, withoutSupplierPrice: 0, stale: 0 },
  facets: { materials: [], categories: [], units: [] },
  supplyTypes: [],
};
const templateBatch: CatalogueImportBatch = {
  id: BATCH, kind: "product_price_template", source_name: "bible-v3.xlsx", created_at: "2026-12-09T10:00:00.000Z",
  undo_started_at: null, undone_at: null, total: 2500, open: 0, can_undo: true,
  template: { created_products: 2400, updated_products: 100, created_prices: 1800, skipped_prices: 3 },
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const calls: URL[] = [];
const fetchMock = vi.fn(async (input: string) => {
  const url = new URL(input, "http://localhost");
  calls.push(url);
  if (url.pathname === "/api/catalogue/import-batches") return json({ ok: true, data: { items: [templateBatch], next_cursor: null } });
  return json({ ok: true, data: PAGE_PAYLOAD });
});

function renderPage() {
  const profile: UserProfile = {
    id: USER, full_name: "Camille Martin", phone: null, job_title: null, work_email: null,
    role: "buyer", ui_mode: "simplified", tenant_id: "ffffffff-ffff-4fff-8fff-ffffffffffff", tenant_role: "admin",
  };
  render(
    <UserProvider initialUserEmail="camille@example.test" initialProfile={profile}>
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ProductsPage />
      </SWRConfig>
    </UserProvider>,
  );
}

describe("Produits page, history of the imports", () => {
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

  it("opens the recent imports from the « … » menu, with the template import and its undo (1)", async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole("button", { name: "Ouvrir les actions du catalogue" }));
    await user.click(await screen.findByRole("menuitem", { name: "Historique des imports" }));

    const dialog = await screen.findByRole("dialog", { name: "Historique des imports" });
    const [row] = within(await within(dialog).findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");
    expect(row).toHaveTextContent("bible-v3.xlsx · 2 400 articles créés, 100 mis à jour · 1 800 tarifs ajoutés");
    expect(within(row).getByRole("button", { name: "Annuler cet import" })).toBeEnabled();
  });
});
