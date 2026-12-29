import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Failure modes guarded here (catalogue page, sort by header):
 *  1. a header sort is not written to the URL (sort, dir), so the list, a reload and a shared link disagree;
 *  2. the header and the sort control show different sorts;
 *  3. the sorted column does not reverse, or another column does not start in its own direction.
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
  counters: { active: 3, covered: 1, withoutSupplierPrice: 2, stale: 0, draft: 0, archived: 0, withReferencePrice: 1, withoutReferencePrice: 2 },
  facets: { materials: [], categories: [], units: [] },
  supplyTypes: [],
};
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function open(search: string) {
  navigation.search = search;
  window.history.replaceState(null, "", `/dashboard/products${search ? `?${search}` : ""}`);
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ProductsPage />
    </SWRConfig>,
  );
}

const urlSort = () => {
  const params = new URLSearchParams(window.location.search);
  return [params.get("sort"), params.get("dir")];
};

describe("catalogue page, sort by header", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn(async () => json({ ok: true, data: PAGE_PAYLOAD }))));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("bounds an oversized search from a saved address before fetching or sorting the catalogue", async () => {
    const user = userEvent.setup();
    const term = "Tube-".repeat(40);
    open(`sort=reference&dir=asc&q=${term}x`);
    expect(await screen.findByRole("searchbox")).toHaveValue(term);
    const request = vi.mocked(fetch).mock.calls.find(([url]) => String(url).startsWith("/api/catalogue?"));
    expect(new URL(String(request?.[0]), "http://localhost").searchParams.get("q")).toBe(term);
    await user.click(await screen.findByRole("button", { name: /^Référence/ }));
    expect(new URLSearchParams(window.location.search).get("q")).toBe(term);
    expect(urlSort()).toEqual(["reference", "desc"]);
  });

  it("keeps a long pasted reference within the catalogue limit without losing the sort", async () => {
    const user = userEvent.setup();
    open("sort=reference&dir=desc&page=2");
    const field = await screen.findByRole("searchbox", { name: /Référence, matière/ });
    await user.click(field);
    const term = "Tube-".repeat(40);
    await user.paste(term + "suite");
    expect(field).toHaveValue(term);
    await waitFor(() => expect(new URLSearchParams(window.location.search).get("q")).toBe(term));
    expect(urlSort()).toEqual(["reference", "desc"]);
    expect(new URLSearchParams(window.location.search).has("page")).toBe(false);
  });

  it("shows the URL's sort on the header and on the sort control (2)", async () => {
    open("sort=reference&dir=desc");
    expect(await screen.findByRole("columnheader", { name: /Référence/ })).toHaveAttribute("aria-sort", "descending");
    expect(screen.getByRole("button", { name: "Trier par Référence, ordre décroissant" })).toBeInTheDocument();
  });

  it("reverses the sorted column in the URL (1, 3)", async () => {
    const user = userEvent.setup({ delay: null });
    open("sort=reference&dir=asc&q=tube");
    await user.click(await screen.findByRole("button", { name: /^Référence/ }));
    expect(urlSort()).toEqual(["reference", "desc"]);
    expect(new URLSearchParams(window.location.search).get("q")).toBe("tube");
  });

  it("starts another column in its own direction (1, 3)", async () => {
    const user = userEvent.setup({ delay: null });
    open("");
    await user.click(await screen.findByRole("button", { name: /^Prix/ }));
    expect(urlSort()).toEqual(["unit_price_cents", "asc"]);
  });
});
