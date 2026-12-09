import { cleanup, render, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes guarded here (catalogue page, filter bar): the products page reasons on the article and its one
 * reference price, the supplier tariffs live on the tarifs page.
 *  1. the « État du prix » filter still offers tariff freshness (« Prix à jour », « Sans prix fournisseur »…) instead
 *     of the reference price state the « État du prix » column shows;
 *  2. a choice in that filter is not written to the URL, so the list and a shared link lose it;
 *  3. an old link's tariff filter (price_status) or tariff sort still filters or orders the list invisibly.
 * The filter bar is replaced by a probe of its props; the page runs on its real fetch helper and SWR.
 */

const { navigation, filterBar } = vi.hoisted(() => ({
  navigation: { search: "" },
  filterBar: { props: null as null | {
    filters: Array<{ key: string; label: string; options?: Array<{ value: string; label: string }> }>;
    filterState: Record<string, unknown>;
    sortOptions: Array<{ key: string; label: string }>;
    onFilterChange: (key: string, value: string[] | string) => void;
  } },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/products",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
vi.mock("@/components/TableFilterBar", () => ({
  ServerTableFilterBar: (props: NonNullable<typeof filterBar.props>) => {
    filterBar.props = props;
    return createElement("div", { "data-testid": "server-filter-bar" });
  },
}));

import ProductsPage from "@/app/dashboard/products/page";

const PAGE_PAYLOAD = {
  items: [],
  pagination: { page: 1, size: 25, totalItems: 0, totalPages: 0 },
  counters: { active: 2484, covered: 0, withoutSupplierPrice: 2484, stale: 0, draft: 0, archived: 0, withReferencePrice: 408, withoutReferencePrice: 2076 },
  facets: { materials: [], categories: [], units: [] },
  supplyTypes: [],
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function renderPage() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ProductsPage />
    </SWRConfig>,
  );
}

function pageRequests() {
  return vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input), "http://localhost"))
    .filter((url) => url.pathname === "/api/catalogue" && url.searchParams.get("view") === "page");
}

describe("catalogue page, filter bar", () => {
  beforeEach(() => {
    navigation.search = "";
    filterBar.props = null;
    window.history.replaceState(null, "", "/dashboard/products");
    vi.stubGlobal("fetch", vi.fn(async () => json({ ok: true, data: PAGE_PAYLOAD })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("filters on the reference price state, as the État du prix column shows it (1)", () => {
    renderPage();
    const filters = filterBar.props!.filters;
    expect(filters.map((filter) => filter.key)).not.toContain("price_status");
    expect(filters.find((filter) => filter.key === "reference_price")).toMatchObject({
      label: "État du prix",
      options: [{ value: "set", label: "Prix retenu" }, { value: "missing", label: "Sans prix" }],
    });
    expect(filterBar.props!.sortOptions.map((option) => option.key)).not.toContain("best_supplier_price_cents");
  });

  it("writes the choice to the URL and reads it back for the list (2)", async () => {
    navigation.search = "reference_price=set";
    window.history.replaceState(null, "", `/dashboard/products?${navigation.search}`);
    renderPage();
    expect(filterBar.props!.filterState.reference_price).toEqual(["set"]);
    await waitFor(() => expect(pageRequests().some((url) => url.searchParams.getAll("reference_price").join() === "set")).toBe(true));

    filterBar.props!.onFilterChange("reference_price", ["missing"]);
    expect(new URLSearchParams(window.location.search).getAll("reference_price")).toEqual(["missing"]);
  });

  it("no longer forwards an old link's tariff filter or tariff sort (3)", async () => {
    navigation.search = "price_status=stale&sort=best_supplier_price_cents";
    renderPage();
    await waitFor(() => expect(pageRequests().length).toBeGreaterThan(0));
    for (const url of pageRequests()) {
      expect(url.searchParams.has("price_status")).toBe(false);
      expect(url.searchParams.get("sort")).toBe("designation");
    }
  });
});
