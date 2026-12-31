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
vi.mock("@/components/catalogue/prices-manager/BulkJsonPanel", () => ({
  BulkJsonPanel: () => createElement("div", { "data-testid": "bulk-json" }),
}));
vi.mock("@/components/products/ImportHistoryDialog", () => ({
  ImportHistoryDialog: () => createElement("div", { "data-testid": "import-history" }),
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
  _productReference: "CAB-1",
  _freshnessLevel: "fresh",
  _ageDays: 4,
  _validityState: "watch",
  _validityEnd: "2026-12-31",
  _supplierReference: null,
  supplier_sku: null,
  unit: "ml",
  min_quantity: 10,
};

function setupSWR(overrides: Record<string, unknown> = {}) {
  const mutate = vi.fn();
  swrMock.mockReturnValue({
    data: {
      items: [item],
      pagination: { page: 1, size: 25, totalItems: 51, totalPages: 3 },
      counters: {
        total: 80, fresh: 50, aging: 20, stale: 10, uniqueSuppliers: 4,
        current: 60, watch: 12, expired: 8, upcoming: 0, missingSupplierReference: 5,
      },
      facets: { suppliers: [{ id: "supplier-1", name: "Supplier One" }], units: ["ml", "u"] },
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

  it("bounds an oversized search from a saved address before fetching or paging through prices", async () => {
    const user = userEvent.setup();
    const term = "Tube-".repeat(39) + "Inox";
    searchParamsState.value = new URLSearchParams({ q: term + "📌", unit: "ml" }).toString();
    render(createElement(PricesManager));
    const request = swrMock.mock.calls.find(([url]) => String(url).startsWith("/api/prices?"));
    expect(new URL(request?.[0], "http://localhost").searchParams.get("q")).toBe(term);
    expect(filterBarPropsSpy.mock.calls[0][0].searchValue).toBe(term);
    await user.click(screen.getByRole("button", { name: "Suivant" }));
    const next = new URL(routerPushMock.mock.calls[0][0], "http://localhost");
    expect(next.searchParams.get("q")).toBe(term);
    expect(next.searchParams.get("unit")).toBe("ml");
  });

  it("aligne la clé de chaque filtre sur l'état d'URL (filtre non mort)", () => {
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
    expect(props.filters.map((f) => f.key)).toEqual(["supplier_id", "unit"]);
  });

  it("changes server pages through the URL", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager));
    expect(screen.getByText("1-25 sur 51")).toBeInTheDocument();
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

    await user.click(await screen.findByRole("button", { name: "Actions pour le tarif Supplier One - Cable" }));
    await user.click(await screen.findByRole("menuitem", { name: "Supprimer le tarif" }));
    await user.click(await screen.findByRole("button", { name: "Supprimer (test)" }));

    expect(screen.getByTestId("reference-price-panel").dataset.revision).toBe("1");
  });
});

describe("PricesManager, même présentation que Produits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    searchParamsState.value = "";
    setupSWR();
    fetchApiMock.mockResolvedValue({ suppliers: [], products: [] });
    supplierRangeMock.mockResolvedValue({ data: [], error: null });
    productRangeMock.mockResolvedValue({ data: [], error: null });
    window.localStorage.clear();
  });
  afterEach(cleanup);

  it("titre, comptes et action principale ; plus de bannière, de cartes de synthèse ni d'accordéons", () => {
    render(createElement(PricesManager));

    expect(screen.getByRole("heading", { level: 1, name: "Prix fournisseurs" })).toBeInTheDocument();
    expect(screen.getByText("80 tarifs - 4 fournisseurs")).toBeInTheDocument();
    expect(filterBarPropsSpy.mock.calls.at(-1)?.[0]).toMatchObject({ totalInHeader: true });
    expect(screen.getByText("1-25 sur 51")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ajouter un tarif" })).toBeInTheDocument();
    expect(screen.queryByText("Modèle officiel produits + tarifs")).not.toBeInTheDocument();
    expect(screen.queryByText("Total prix")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Importer un fichier de prix/ })).not.toBeInTheDocument();
    expect(screen.queryByTestId("bulk-json")).not.toBeInTheDocument();
  });

  it("ouvre les imports et le mode avancé depuis le menu « … »", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager));

    await user.click(screen.getByRole("button", { name: "Plus - Actions des prix fournisseurs" }));
    const items = (await screen.findAllByRole("menuitem")).map((entry) => entry.textContent);
    expect(items).toEqual(expect.arrayContaining([
      "Importer le modèle produits + tarifs", "Importer un CSV de prix", "Mode avancé (JSON)", "Historique des imports",
      "Exporter vers Excel", "Télécharger le modèle vide",
    ]));
    await user.click(screen.getByRole("menuitem", { name: "Importer un CSV de prix" }));
    expect(await screen.findByTestId("csv-import")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Plus - Actions des prix fournisseurs" }));
    await user.click(await screen.findByRole("menuitem", { name: "Mode avancé (JSON)" }));
    expect(await screen.findByTestId("bulk-json")).toBeInTheDocument();
  });

  it("filtre par les compteurs, comme les filtres rapides de Produits", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager));

    const chips = screen.getByRole("group", { name: "Filtres rapides" });
    expect(chips).toHaveTextContent("À jour 60");
    expect(chips).toHaveTextContent("À surveiller 12");
    expect(chips).toHaveTextContent("Expirés 8");
    expect(chips).toHaveTextContent("Sans référence fournisseur 5");
    // No tariff waits for its start: no « À venir » chip.
    expect(chips).not.toHaveTextContent("À venir");

    await user.click(screen.getByRole("button", { name: "Expirés 8" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices?state=expired", { scroll: false });
    await user.click(screen.getByRole("button", { name: "Sans référence fournisseur 5" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices?missing_supplier_reference=1", { scroll: false });
  });

  it("un compteur actif est pressé, et le filtre part à l'API ; un second clic le retire", async () => {
    const user = userEvent.setup();
    searchParamsState.value = "state=expired&missing_supplier_reference=1";
    render(createElement(PricesManager));

    expect(screen.getByRole("button", { name: "Expirés 8" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Sans référence fournisseur 5" })).toHaveAttribute("aria-pressed", "true");
    const apiKey = String(swrMock.mock.calls.at(-1)?.[0]);
    expect(apiKey).toContain("state=expired");
    expect(apiKey).toContain("missing_supplier_reference=1");

    await user.click(screen.getByRole("button", { name: "Expirés 8" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices?missing_supplier_reference=1", { scroll: false });
  });

  it("plusieurs états se cumulent : un compteur s'ajoute aux états déjà filtrés, et se retire seul", async () => {
    const user = userEvent.setup();
    searchParamsState.value = "state=expired";
    const view = render(createElement(PricesManager));
    await user.click(screen.getByRole("button", { name: "À surveiller 12" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices?state=expired&state=watch", { scroll: false });
    view.unmount();

    searchParamsState.value = "state=expired&state=watch";
    render(createElement(PricesManager));
    expect(screen.getByRole("button", { name: "Expirés 8" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "À surveiller 12" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Expirés 8" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices?state=watch", { scroll: false });
  });

  it("page d'une affaire : la liste d'abord, l'import CSV derrière son bouton visible", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager, {
      header: ({ counts, actions }) => createElement("header", null, createElement("p", null, counts), actions),
    }));
    expect(screen.getByText("80 tarifs - 4 fournisseurs")).toBeInTheDocument();
    expect(screen.queryByTestId("csv-import")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Importer un CSV de prix" }));
    expect(await screen.findByTestId("csv-import")).toBeInTheDocument();
  });

  it("montre chaque tarif en ligne : référence fournisseur manquante signalée, état du tarif, menu de ligne", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager));

    const table = screen.getByRole("table");
    expect(screen.getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Fournisseur", "Article", "Réf. fournisseur", "Prix unitaire HT", "Validité", "État du tarif", "Actions",
    ]);
    expect(table).toHaveTextContent("non renseignée");
    expect(table).toHaveTextContent("À surveiller");

    await user.click(screen.getByRole("button", { name: "Actions pour le tarif Supplier One - Cable" }));
    expect(await screen.findByRole("menuitem", { name: "Voir l'article" })).toHaveAttribute(
      "href", "/dashboard/products?product_id=product-1",
    );
    await user.click(screen.getByRole("menuitem", { name: "Modifier le tarif" }));
    expect(offerFormPropsSpy.mock.calls.at(-1)?.[0]).toMatchObject({ item: { id: "price-1" } });
  });

  it("trie par l'en-tête Validité, du plus proche de la fin au plus lointain", async () => {
    const user = userEvent.setup();
    render(createElement(PricesManager));

    await user.click(screen.getByRole("button", { name: "Validité" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices?sort=validity&dir=asc", { scroll: false });
  });

  it("vue article : puce « Article : … » retirable, panneau de prix de référence puis le même tableau", async () => {
    const user = userEvent.setup();
    searchParamsState.value = `product_id=${PRODUCT_ID}`;
    render(createElement(PricesManager, { productId: PRODUCT_ID }));

    const panel = await screen.findByTestId("reference-price-panel");
    expect(panel.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(String(swrMock.mock.calls.at(-1)?.[0])).toContain(`product_id=${PRODUCT_ID}`);
    expect(screen.getByRole("status", { name: "Filtre d'article" })).toHaveTextContent("Article :");

    await user.click(screen.getByRole("button", { name: "Retirer le filtre d'article" }));
    expect(routerPushMock).toHaveBeenLastCalledWith("/dashboard/prices", { scroll: false });
  });
});
