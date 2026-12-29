import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchApi: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock("@/components/catalogue/api", () => ({
  fetchApi: mocks.fetchApi,
}));

vi.mock("@/components/feedback/toast-provider", () => ({
  useToast: () => ({ success: mocks.toastSuccess }),
}));

import { SupplierOfferFormModal } from "@/components/catalogue/prices-manager/SupplierOfferFormModal";

const SUPPLIER_ID = "22222222-2222-4222-8222-222222222222";
const PRODUCT_ID = "33333333-3333-4333-8333-333333333333";
const CATALOG_ITEM_ID = "44444444-4444-4444-8444-444444444444";

const supplierOptions = [{ value: SUPPLIER_ID, label: "DJO" }];
const productOptions = [{ value: PRODUCT_ID, label: "Balle de tennis" }];

afterEach(cleanup);

function renderOffer(
  overrides: Partial<React.ComponentProps<typeof SupplierOfferFormModal>> = {},
) {
  const onSaved = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();

  render(
    <SupplierOfferFormModal
      open
      item={null}
      supplierOptions={supplierOptions}
      productOptions={productOptions}
      onClose={onClose}
      onSaved={onSaved}
      {...overrides}
    />,
  );

  return { onClose, onSaved };
}

describe("SupplierOfferFormModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchApi.mockResolvedValue({ item: { id: "price-1" } });
  });

  it("only sends the visible part of a long paste to the article and supplier lookups", async () => {
    const user = userEvent.setup();
    const product = vi.fn();
    const supplier = vi.fn();
    renderOffer({ onProductQueryChange: product, onSupplierQueryChange: supplier });
    const term = "Tube-".repeat(40);
    for (const [label, lookup] of [["Article *", product], ["Fournisseur *", supplier]] as const) {
      const field = screen.getByLabelText(label);
      await user.click(field);
      await user.paste(term + "suite");
      expect(field).toHaveValue(term);
      expect(lookup).toHaveBeenLastCalledWith(term);
    }
  });

  // Long user-event flow: under a loaded CI runner it exceeded the 5 s default (17/10/2026).
  // Free-text values are pasted (one input event each, not one re-render per
  // key); the price keeps its typed decimal comma.
  it("stages a new supplier and article until the final atomic submission", async () => {
    const user = userEvent.setup({ delay: null });
    const fill = async (label: string, value: string) => {
      await user.click(screen.getByLabelText(label));
      await user.paste(value);
    };
    renderOffer();

    await user.click(
      screen.getByRole("button", { name: "Créer un nouvel article" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Créer un nouveau fournisseur" }),
    );
    await fill("Désignation *", "Balle de tennis pro");
    await fill("Nom *", "Nouveau DJO");
    await fill("Référence fournisseur", "DJO-BT-1");
    await fill("URL fournisseur", "https://example.test/djo-bt-1");
    await user.type(screen.getByLabelText("Prix unitaire HT *"), "15,00");

    expect(mocks.fetchApi.mock.calls.filter(([, request]) => request?.method === "POST")).toHaveLength(0);

    await user.click(
      screen.getByRole("button", { name: "Ajouter" }),
    );

    await waitFor(() => expect(mocks.fetchApi.mock.calls.filter(([, request]) => request?.method === "POST")).toHaveLength(1));
    const [, request] = mocks.fetchApi.mock.calls.find(([, request]) => request?.method === "POST") as [string, RequestInit];
    const payload = JSON.parse(String(request.body)) as Record<string, unknown>;

    expect(payload).toMatchObject({
      action: "create",
      item: {
        new_supplier: { name: "Nouveau DJO" },
        new_product: { designation: "Balle de tennis pro" },
        supplier_sku: "DJO-BT-1",
        product_url: "https://example.test/djo-bt-1",
        unit_price_cents: 1500,
      },
    });
  });

  it("reuses and locks the existing article-supplier fiche", async () => {
    const user = userEvent.setup();
    mocks.fetchApi.mockImplementation(async (url: string) => {
      if (url.includes("view=supplier-item")) {
        return {
          item: {
            id: CATALOG_ITEM_ID,
            supplier_id: SUPPLIER_ID,
            product_id: PRODUCT_ID,
            supplier_sku: "DJO-BT-1",
            product_url: "https://example.test/djo-bt-1",
          },
        };
      }
      return { item: { id: "price-2" } };
    });
    renderOffer();

    await user.click(screen.getByLabelText("Article *"));
    await user.click(screen.getByRole("option", { name: "Balle de tennis" }));
    await user.click(screen.getByLabelText("Fournisseur *"));
    await user.click(screen.getByRole("option", { name: "DJO" }));

    await waitFor(() => {
      expect(screen.getByLabelText("Référence fournisseur")).toHaveValue(
        "DJO-BT-1",
      );
    });
    expect(screen.getByLabelText("Référence fournisseur")).toBeDisabled();
    expect(screen.getByLabelText("URL fournisseur")).toBeDisabled();
    expect(
      screen.getByText(/Référence et URL déjà connues/),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText("Prix unitaire HT *"), "12,50");
    await user.click(
      screen.getByRole("button", { name: "Ajouter" }),
    );

    await waitFor(() => expect(mocks.fetchApi).toHaveBeenCalledTimes(2));
    const postCall = mocks.fetchApi.mock.calls.find(
      ([url, request]) => url === "/api/prices" && request?.method === "POST",
    );
    expect(postCall).toBeDefined();
    const payload = JSON.parse(String((postCall?.[1] as RequestInit).body));
    expect(payload).toMatchObject({
      action: "create",
      item: {
        supplier_id: SUPPLIER_ID,
        product_id: PRODUCT_ID,
        supplier_sku: "DJO-BT-1",
        product_url: "https://example.test/djo-bt-1",
        unit_price_cents: 1250,
      },
    });
  });

  it("warns, without blocking, that an offer without supplier reference will not count in the reference price", async () => {
    const user = userEvent.setup({ delay: null });
    mocks.fetchApi.mockImplementation(async (url: string) =>
      url.includes("view=supplier-item") ? { item: null } : { item: { id: "price-3" } });
    renderOffer({ defaultProductId: PRODUCT_ID });

    const warning = "Sans référence fournisseur, ce tarif ne comptera pas dans le prix de référence.";
    expect(screen.getByText(warning)).toBeInTheDocument();
    // At creation, the form says where transport is stated, since it has no field for it.
    expect(screen.getByText(/Transport : à préciser ensuite dans le prix de référence/)).toBeInTheDocument();

    await user.click(screen.getByLabelText("Fournisseur *"));
    await user.click(screen.getByRole("option", { name: "DJO" }));
    await waitFor(() => expect(screen.getByLabelText("Référence fournisseur")).toBeEnabled());
    expect(screen.getByText(warning)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Prix unitaire HT *"), "4");
    await user.click(screen.getByRole("button", { name: "Ajouter" }));
    await waitFor(() => expect(mocks.fetchApi.mock.calls.some(([, request]) => request?.method === "POST")).toBe(true));
  });

  it("lifts the warning once a supplier reference is typed", async () => {
    const user = userEvent.setup({ delay: null });
    mocks.fetchApi.mockImplementation(async (url: string) =>
      url.includes("view=supplier-item") ? { item: null } : { item: { id: "price-3" } });
    renderOffer({ defaultProductId: PRODUCT_ID });

    await user.click(screen.getByLabelText("Référence fournisseur"));
    await user.paste("LM-VIS-M8");
    expect(screen.queryByText(/Sans référence fournisseur/)).not.toBeInTheDocument();
  });

  it("does not warn when the existing supplier fiche already carries a reference", async () => {
    const user = userEvent.setup({ delay: null });
    mocks.fetchApi.mockImplementation(async (url: string) =>
      url.includes("view=supplier-item")
        ? { item: { id: CATALOG_ITEM_ID, supplier_id: SUPPLIER_ID, product_id: PRODUCT_ID, supplier_sku: "DJO-BT-1", product_url: null } }
        : { item: { id: "price-4" } });
    renderOffer({ defaultProductId: PRODUCT_ID });

    await user.click(screen.getByLabelText("Fournisseur *"));
    await user.click(screen.getByRole("option", { name: "DJO" }));
    await waitFor(() => expect(screen.getByLabelText("Référence fournisseur")).toHaveValue("DJO-BT-1"));
    expect(screen.queryByText(/Sans référence fournisseur/)).not.toBeInTheDocument();
  });
});
