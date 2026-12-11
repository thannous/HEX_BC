import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes guarded here (catalogue page, quick filters above the list):
 *  1. a counter shows no number, or another than the base's, so the operator cannot see what is left to do;
 *  2. a click on a counter does not apply the filter the filter bar would set, so the URL (and a shared link) loses it;
 *  3. a second click does not clear it, or the active counter is not marked for a screen reader;
 *  4. a counter clears the other filters of the list.
 * The page runs on its real fetch helper and SWR; only the network and the router are replaced.
 */

const { navigation } = vi.hoisted(() => ({ navigation: { search: "" } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/products",
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

import ProductsPage from "@/app/dashboard/products/page";

const PAGE_PAYLOAD = {
  items: [],
  pagination: { page: 1, size: 25, totalItems: 0, totalPages: 0 },
  counters: {
    active: 2410, covered: 300, withoutSupplierPrice: 2150, stale: 12, draft: 1980, archived: 40,
    withReferencePrice: 334, withoutReferencePrice: 2076,
  },
  facets: { materials: [], categories: [], units: [] },
  supplyTypes: [],
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function quickFilters() {
  return within(screen.getByRole("group", { name: "Filtres rapides" }));
}

describe("catalogue page, quick filters", () => {
  beforeEach(() => {
    navigation.search = "";
    window.history.replaceState(null, "", "/dashboard/products");
    vi.stubGlobal("fetch", vi.fn(async () => json({ ok: true, data: PAGE_PAYLOAD })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function renderPage() {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <ProductsPage />
      </SWRConfig>,
    );
  }

  it("opens on « Sans prix de référence », counted from the same response as the others (1)", async () => {
    renderPage();
    const missing = await screen.findByRole("button", { name: /Sans prix de référence/ });
    expect(missing).toHaveAccessibleName(/2\s076/);
    expect(quickFilters().getAllByRole("button")[0]).toBe(missing);
  });

  it("filters the articles without a reference price and keeps the other filters (2, 4)", async () => {
    navigation.search = "q=tube";
    window.history.replaceState(null, "", `/dashboard/products?${navigation.search}`);
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Sans prix de référence/ }));
    const params = new URLSearchParams(window.location.search);
    expect(params.getAll("reference_price")).toEqual(["missing"]);
    expect(params.get("q")).toBe("tube");
  });

  it("asks the list for the articles without a reference price, and clears the filter on a second click (2, 3)", async () => {
    navigation.search = "q=tube&reference_price=missing";
    window.history.replaceState(null, "", `/dashboard/products?${navigation.search}`);
    const user = userEvent.setup({ delay: null });
    renderPage();

    const active = await screen.findByRole("button", { name: /Sans prix de référence/ });
    expect(active).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) =>
      String(input).includes("view=page") && String(input).includes("reference_price=missing"))).toBe(true));
    await user.click(active);
    const params = new URLSearchParams(window.location.search);
    expect(params.has("reference_price")).toBe(false);
    expect(params.get("q")).toBe("tube");
  });

  it("shows the base's numbers on each counter, no supplier tariff among them (1)", async () => {
    renderPage();
    await screen.findByRole("button", { name: /Sans prix de référence/ });
    expect(quickFilters().getAllByRole("button").map((button) => button.textContent?.replace(/[\s\d]+$/u, "")))
      .toEqual(["Sans prix de référence", "Brouillons", "Archivés"]);
    expect(quickFilters().getByRole("button", { name: /Brouillons/ })).toHaveAccessibleName(/1\s980/);
    expect(quickFilters().getByRole("button", { name: /Archivés/ })).toHaveAccessibleName(/40/);
    for (const button of quickFilters().getAllByRole("button")) expect(button).toHaveAttribute("aria-pressed", "false");
  });

  it("applies the filter in the URL and keeps the others (2, 4)", async () => {
    navigation.search = "q=tube&reference_price=set";
    window.history.replaceState(null, "", `/dashboard/products?${navigation.search}`);
    const user = userEvent.setup({ delay: null });
    renderPage();

    await user.click(await screen.findByRole("button", { name: /Brouillons/ }));
    let params = new URLSearchParams(window.location.search);
    expect(params.getAll("catalogue_status")).toEqual(["draft"]);
    expect(params.get("q")).toBe("tube");
    expect(params.getAll("reference_price")).toEqual(["set"]);

    // Same filter as the « État du prix » choices: the counter replaces them with its own value.
    await user.click(quickFilters().getByRole("button", { name: /Sans prix de référence/ }));
    params = new URLSearchParams(window.location.search);
    expect(params.getAll("reference_price")).toEqual(["missing"]);
  });

  it("marks the active counter and clears its filter on a second click (3)", async () => {
    navigation.search = "status=archived&q=tube";
    window.history.replaceState(null, "", `/dashboard/products?${navigation.search}`);
    const user = userEvent.setup({ delay: null });
    renderPage();

    const archived = await screen.findByRole("button", { name: /Archivés/ });
    expect(archived).toHaveAttribute("aria-pressed", "true");
    expect(quickFilters().getByRole("button", { name: /Brouillons/ })).toHaveAttribute("aria-pressed", "false");

    await user.click(archived);
    const params = new URLSearchParams(window.location.search);
    expect(params.has("status")).toBe(false);
    expect(params.get("q")).toBe("tube");
  });
});
