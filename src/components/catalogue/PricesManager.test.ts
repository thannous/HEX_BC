import { createElement, useEffect } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routerPushMock = vi.hoisted(() => vi.fn());
const routerReplaceMock = vi.hoisted(() => vi.fn());
const searchParamsState = vi.hoisted(() => ({ value: "" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPushMock, replace: routerReplaceMock }),
  usePathname: () => "/dashboard/prices",
  useSearchParams: () => new URLSearchParams(searchParamsState.value),
}));

const fetchApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/catalogue/api", () => ({ fetchApi: fetchApiMock }));

const supplierRangeMock = vi.hoisted(() => vi.fn());
const productRangeMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            range: (from: number, to: number) => ({
              abortSignal: () => (table === "suppliers" ? supplierRangeMock : productRangeMock)(from, to),
            }),
          }),
        }),
      }),
    }),
  }),
}));
vi.mock("@/lib/auth/user-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/auth/user-context")>(),
  useUserContext: () => ({ tenantId: "44444444-4444-4444-8444-444444444444" }),
}));

const swrMock = vi.hoisted(() => vi.fn());
vi.mock("swr", () => ({ default: swrMock }));

const filterBarPropsSpy = vi.hoisted(() => vi.fn());
vi.mock("@/components/TableFilterBar", () => ({
  ServerTableFilterBar: (props: {
    onSearchChange: (value: string) => void;
    filters: Array<{ key: string }>;
    filterState: Record<string, unknown>;
  }) => {
    filterBarPropsSpy(props);
    useEffect(() => props.onSearchChange(""), [props]);
    return createElement("div", { "data-testid": "server-filter-bar" });
  },
}));

vi.mock("@/components/catalogue/PriceBookCsvImport", () => ({
  PriceBookCsvImport: () => createElement("div", { "data-testid": "csv-import" }),
}));
vi.mock("@/components/products/ProductPriceTemplateImport", () => ({
  ProductPriceTemplateImport: () => null,
}));
const panelPropsSpy = vi.hoisted(() => vi.fn());
vi.mock("@/components/products/ProductReferencePricePanel", () => ({
  ProductReferencePricePanel: (props: { productId: string; offersRevision?: number }) => {
    panelPropsSpy(props);
    return createElement("div", { "data-testid": "reference-price-panel", "data-revision": String(props.offersRevision ?? 0) });
  },
}));
const offerFormPropsSpy = vi.hoisted(() => vi.fn());
vi.mock("@/components/catalogue/prices-manager/SupplierOfferFormModal", () => ({
  SupplierOfferFormModal: (props: { defaultProductId?: string | null; item: unknown; onSaved: () => unknown; onClose: () => void }) => {
    offerFormPropsSpy(props);
    return createElement("div", { "data-testid": "offer-form" },
      createElement("button", { type: "button", onClick: () => { props.onClose(); void props.onSaved(); } }, "Enregistrer (test)"));
  },
}));
vi.mock("@/components/catalogue/prices-manager/DeletePriceModal", () => ({
  DeletePriceModal: (props: { onDeleted: () => unknown; onClose: () => void }) =>
    createElement("button", { type: "button", onClick: () => { props.onClose(); void props.onDeleted(); } }, "Supprimer (test)"),
}));

import { PricesManager } from "@/components/catalogue/PricesManager";

const item = {
  id: "price-1",
  supplier_id: "supplier-1",
  product_id: "product-1",
  catalogue_item_id: null,
  unit_price_cents: 1250,
  currency: "EUR",
  valid_from: null,
  valid_to: null,
  source: null,
  notes: null,
  created_at: "2026-02-20T10:00:00.000Z",
  updated_at: "2026-02-20T10:00:00.000Z",
  _supplierName: "Supplier One",
  _productName: "Cable",
  _freshnessLevel: "fresh",
  _ageDays: 4,
};

function setupSWR(overrides: Record<string, unknown> = {}) {
  const mutate = vi.fn();
  swrMock.mockReturnValue({
    data: {
      items: [item],
      pagination: { page: 1, size: 25, totalItems: 51, totalPages: 3 },
      counters: { total: 80, fresh: 50, aging: 20, stale: 10, uniqueSuppliers: 4 },
    },
    error: undefined,
    isLoading: false,
    isValidating: false,
    mutate,
    ...overrides,
  });
  return mutate;
}

describe("PricesManager paginé", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsState.value = "";
    setupSWR();
    fetchApiMock.mockResolvedValue({ suppliers: [], products: [] });
    supplierRangeMock.mockResolvedValue({ data: [], error: null });
    productRangeMock.mockResolvedValue({ data: [], error: null });
  });
  afterEach(cleanup);

  it("aligne la clé du filtre de fraîcheur sur l'état d'URL (filtre non mort)", () => {
    render(createElement(PricesManager));
    const props = filterBarPropsSpy.mock.calls.at(-1)?.[0] as {
      filters: Array<{ key: string }>;
      filterState: Record<string, unknown>;
    };
    const stateKeys = Object.keys(props.filterState);
    // Chaque filtre déclaré doit lire/écrire une clé présente dans filterState,
    // sinon la valeur active n'est jamais lue ni appliquée.
    for (const filter of props.filters) {
      expect(stateKeys).toContain(filter.key);
    }
    expect(props.filters.map((f) => f.key)).toContain("freshness");
  });

  it("changes server pages through the URL", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager));
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Suivant" }));
    expect(routerPushMock).toHaveBeenCalledWith(expect.stringContaining("page=2"), { scroll: false });
    expect(screen.queryByText(/Limite de 400 résultats/i)).not.toBeInTheDocument();
  });
});

const PRODUCT_ID = "11111111-1111-4111-8111-111111111111";

describe("PricesManager, tarifs d'un produit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsState.value = "";
    setupSWR();
    fetchApiMock.mockResolvedValue({ suppliers: [], products: [] });
    supplierRangeMock.mockResolvedValue({ data: [], error: null });
    productRangeMock.mockResolvedValue({ data: [], error: null });
  });
  afterEach(cleanup);

  it("ouvre le formulaire de tarif sur le produit quand on arrive par « Ajouter un tarif », puis retire le drapeau de l'adresse", async () => {
    searchParamsState.value = `product_id=${PRODUCT_ID}&new_tariff=1`;
    render(createElement(PricesManager, { productId: PRODUCT_ID }));

    expect(await screen.findByTestId("offer-form")).toBeInTheDocument();
    expect(offerFormPropsSpy.mock.calls.at(-1)?.[0]).toMatchObject({ item: null, defaultProductId: PRODUCT_ID });
    // Replace, not push: a reload or « Précédent » must not reopen the form.
    expect(routerReplaceMock).toHaveBeenCalledTimes(1);
    expect(routerReplaceMock).toHaveBeenCalledWith(`/dashboard/prices?product_id=${PRODUCT_ID}`, { scroll: false });
    expect(routerPushMock).not.toHaveBeenCalled();
  });

  it("n'ouvre pas le formulaire sans le drapeau", async () => {
    searchParamsState.value = `product_id=${PRODUCT_ID}`;
    render(createElement(PricesManager, { productId: PRODUCT_ID }));

    expect(await screen.findByTestId("reference-price-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("offer-form")).not.toBeInTheDocument();
    expect(routerReplaceMock).not.toHaveBeenCalled();
  });

  it("fait recalculer le prix de référence après l'ajout d'un tarif, sans remonter le panneau", async () => {
    const user = userEvent.setup();
    const listMutate = setupSWR();
    searchParamsState.value = `product_id=${PRODUCT_ID}&new_tariff=1`;
    render(createElement(PricesManager, { productId: PRODUCT_ID }));

    expect((await screen.findByTestId("reference-price-panel")).dataset.revision).toBe("0");
    await user.click(await screen.findByRole("button", { name: "Enregistrer (test)" }));

    expect(screen.getByTestId("reference-price-panel").dataset.revision).toBe("1");
    expect(listMutate).toHaveBeenCalled();
  });

  it("fait recalculer le prix de référence après la suppression d'un tarif", async () => {
    const user = userEvent.setup();
    searchParamsState.value = `product_id=${PRODUCT_ID}`;
    render(createElement(PricesManager, { productId: PRODUCT_ID }));

    await user.click(await screen.findByRole("button", { name: /Supprimer le tarif/ }));
    await user.click(await screen.findByRole("button", { name: "Supprimer (test)" }));

    expect(screen.getByTestId("reference-price-panel").dataset.revision).toBe("1");
  });
});
