import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes guarded here (history and undo of the products and prices template import, Produits page):
 *  1. A confirmed template import cannot be found again, nor undone, from the Produits page.
 *  2. After an import, nothing says what it brought, nor leads to its articles or to those still without a price;
 *     the banner stands there at an ordinary visit, stays once dismissed or undone, or names another import.
 *  3. The list filtered on an import shows other articles, or cannot be brought back to the whole catalogue.
 * The page runs on its real fetch helper and SWR; only the network and the router are replaced.
 */

const { navigation } = vi.hoisted(() => ({ navigation: { search: "" } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/products",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

// The import itself has its own tests: here it only ends, with the batch it created.
vi.mock("@/components/products/ProductPriceTemplateImport", () => ({
  ProductPriceTemplateImport: ({ onClose, onImported }: { onClose: () => void; onImported: (summary: { batch_id: string }) => Promise<void> }) => (
    <button type="button" onClick={() => void onImported({ batch_id: endedBatch }).then(onClose)}>Terminer l’import</button>
  ),
}));

import ProductsPage from "@/app/dashboard/products/page";
import { UserProvider, type UserProfile } from "@/lib/auth/user-context";
import type { CatalogueImportBatch } from "@/lib/catalogue/import-review-contract";

const USER = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const BATCH = "b0000000-0000-4000-8000-000000000009";
const PAGE_PAYLOAD = {
  items: [],
  pagination: { page: 1, size: 25, totalItems: 0, totalPages: 0 },
  counters: { active: 0, covered: 0, withoutSupplierPrice: 0, stale: 0, withReferencePrice: 0, withoutReferencePrice: 0 },
  facets: { materials: [], categories: [], units: [] },
  supplyTypes: [],
};
const templateBatch: CatalogueImportBatch = {
  id: BATCH, kind: "product_price_template", source_name: "bible-v3.xlsx", created_at: "2026-12-09T10:00:00.000Z",
  undo_started_at: null, undone_at: null, total: 2500, open: 0, can_undo: true,
  template: { created_products: 2400, updated_products: 100, created_prices: 1800, skipped_prices: 3 },
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const latest = {
  id: BATCH, source_name: "bible-v3.xlsx", created_at: "2026-12-09T10:00:00.000Z", imported: 2500, without_price: 37,
  can_undo: true, template: templateBatch.template,
};
let latestItem: typeof latest | null = latest;
let endedBatch = BATCH;
const calls: URL[] = [];
const posts: string[] = [];
const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
  const url = new URL(input, "http://localhost");
  calls.push(url);
  if (init?.method === "POST") {
    posts.push(url.pathname);
    latestItem = null;
    return json({ ok: true, data: { deleted: 2400, kept: 0, restored: 100, deleted_prices: 1800 } });
  }
  if (url.pathname === "/api/catalogue/import-batches/latest-template") return json({ ok: true, data: { item: latestItem } });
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

async function endImport(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Plus · Actions du catalogue" }));
  await user.click(await screen.findByRole("menuitem", { name: "Importer produits et tarifs" }));
  await user.click(await screen.findByRole("button", { name: "Terminer l’import" }));
}

describe("Produits page, history of the imports", () => {
  beforeEach(() => {
    calls.length = 0;
    posts.length = 0;
    latestItem = latest;
    endedBatch = BATCH;
    navigation.search = "";
    window.localStorage.clear();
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

    await user.click(screen.getByRole("button", { name: "Plus · Actions du catalogue" }));
    await user.click(await screen.findByRole("menuitem", { name: "Historique des imports" }));

    const dialog = await screen.findByRole("dialog", { name: "Historique des imports" });
    const [row] = within(await within(dialog).findByRole("list", { name: "Imports récents" })).getAllByRole("listitem");
    expect(row).toHaveTextContent("bible-v3.xlsx · 2 400 articles créés, 100 mis à jour · 1 800 tarifs ajoutés");
    expect(within(row).getByRole("button", { name: "Annuler l’import" })).toBeEnabled();
  });

  it("says what the import that just ended brought, and leads to its articles and to those without a price (2)", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => expect(calls.some((url) => url.pathname.endsWith("/latest-template"))).toBe(true));
    expect(screen.queryByRole("region", { name: "Dernier import" })).not.toBeInTheDocument();

    await endImport(user);
    const banner = await screen.findByRole("region", { name: "Dernier import" });
    expect(banner).toHaveTextContent("2 500 articles importés");
    expect(within(banner).getByRole("link", { name: "Voir ces articles" }))
      .toHaveAttribute("href", `/dashboard/products?import_batch=${BATCH}`);
    expect(within(banner).getByRole("link", { name: "Compléter les 37 sans prix" }))
      .toHaveAttribute("href", `/dashboard/products?import_batch=${BATCH}&reference_price=missing`);

    await user.click(within(banner).getByRole("button", { name: "Masquer" }));
    expect(screen.queryByRole("region", { name: "Dernier import" })).not.toBeInTheDocument();
  });

  it("never names another import than the one that ended (2)", async () => {
    const user = userEvent.setup();
    endedBatch = "b0000000-0000-4000-8000-000000000010";
    renderPage();
    await endImport(user);
    await waitFor(() => expect(calls.filter((url) => url.pathname.endsWith("/latest-template")).length).toBeGreaterThan(1));
    expect(screen.queryByRole("region", { name: "Dernier import" })).not.toBeInTheDocument();
  });

  it("ends with the import once it is undone from the history (1, 2)", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
    renderPage();
    await endImport(user);
    await screen.findByRole("region", { name: "Dernier import" });

    await user.click(screen.getByRole("button", { name: "Plus · Actions du catalogue" }));
    await user.click(await screen.findByRole("menuitem", { name: "Historique des imports" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Historique des imports" }));
    await user.click(await dialog.findByRole("button", { name: "Annuler l’import" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(posts).toEqual([]);

    await user.click(dialog.getByRole("button", { name: "Annuler l’import" }));
    expect(await screen.findByText(
      "Import annulé : 2 400 articles supprimés, 100 articles remis à leurs valeurs précédentes, 1 800 tarifs supprimés.",
    )).toBeVisible();
    expect(posts).toEqual([`/api/catalogue/import-batches/${BATCH}/undo`]);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Dernier import" })).not.toBeInTheDocument());
  });

  it("lists the articles of an import only, and comes back to the whole catalogue (3)", async () => {
    const user = userEvent.setup();
    const pushState = vi.spyOn(window.history, "pushState");
    navigation.search = `import_batch=${BATCH}&reference_price=missing`;
    renderPage();

    await waitFor(() => expect(calls.some((url) => url.pathname === "/api/catalogue"
      && url.searchParams.get("import_batch") === BATCH && url.searchParams.get("reference_price") === "missing")).toBe(true));
    const filter = await screen.findByRole("status", { name: "Filtre d’import" });
    expect(filter).toHaveTextContent("Articles de l’import « bible-v3.xlsx »");

    await user.click(within(filter).getByRole("button", { name: "Retirer ce filtre" }));
    expect(pushState).toHaveBeenLastCalledWith(null, "", "/dashboard/products?reference_price=missing");
  });
});
