import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchApiMock = vi.hoisted(() => vi.fn());
vi.mock("@/components/catalogue/api", () => ({ fetchApi: fetchApiMock }));

import { ProductReferencePricePanel } from "@/components/products/ProductReferencePricePanel";
import type { ReferencePriceResponse } from "@/lib/catalogue/reference-price-schemas";

/**
 * Failure mode guarded here: a tariff added, changed or removed on the prices page does not reach the panel,
 * so the estimator reloads the page to see it and loses the quantity and transport already entered.
 */

const PRODUCT_ID = "11111111-1111-4111-8111-111111111111";
const SUPPLIER_ID = "22222222-2222-4222-8222-222222222222";

type Offer = ReferencePriceResponse["proposal"]["offers"][number];

function offer(id: string, overrides: Partial<Offer> = {}): Offer {
  return {
    id, supplier_id: SUPPLIER_ID, supplier_name: "Quincaillerie Démo", supplier_sku: "QD-VIS-M8",
    unit_price_cents: 450, unit: "u", currency: "EUR", min_quantity: 1,
    valid_from: "2026-12-01", valid_to: "2027-05-31", updated_at: "2026-12-01T08:00:00Z",
    transport_mode: "excluded", exclusion: null, ...overrides,
  };
}

function response(url: string, offers: Offer[]): ReferencePriceResponse {
  const query = new URL(url, "http://test").searchParams;
  const quantity = query.get("quantity");
  return {
    proposal: {
      product_id: PRODUCT_ID, designation: "Boulon M8", quantity: quantity ? Number(quantity) : null,
      unit: "u", currency: "EUR", transport_mode: query.get("transport_mode") === "any" ? null : query.get("transport_mode") as "excluded" | "included" | null,
      as_of: "2026-12-09", current_price_cents: null, validation_id: null, product_updated_at: "2026-12-01T08:00:00Z",
      offer_count: offers.filter((entry) => !entry.exclusion).length, proposed_price_cents: 450,
      minimum_cents: 450, maximum_cents: 450, dispersion_percent: 0, dispersion_alert: false,
      zero_price_requires_review: false, offers, fingerprint: "fp",
    },
    can_validate: false,
    latest_validation: null,
  };
}

function renderPanel(offersRevision: number) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ProductReferencePricePanel productId={PRODUCT_ID} offersRevision={offersRevision} />
    </SWRConfig>
  );
}

describe("ProductReferencePricePanel, offers changed elsewhere", () => {
  let offers: Offer[];
  beforeEach(() => {
    vi.clearAllMocks();
    offers = [offer("33333333-3333-4333-8333-333333333333")];
    fetchApiMock.mockImplementation(async (url: string) => response(url, offers));
  });
  afterEach(cleanup);

  it("recomputes on the basis already entered and lists the new offer with its exclusion reason", async () => {
    const user = userEvent.setup();
    const view = render(renderPanel(0));

    const quantity = await screen.findByLabelText(/Quantité de référence/);
    await user.type(quantity, "50");
    await user.selectOptions(screen.getByLabelText(/^Base de comparaison/), "excluded");
    await user.click(screen.getByRole("button", { name: "Calculer la moyenne" }));
    await waitFor(() =>
      expect(fetchApiMock).toHaveBeenLastCalledWith(
        `/api/catalogue/reference-price?product_id=${PRODUCT_ID}&quantity=50&transport_mode=excluded`,
      ));
    const callsBefore = fetchApiMock.mock.calls.length;

    // A tariff without supplier reference is added on the prices page.
    offers = [...offers, offer("44444444-4444-4444-8444-444444444444", {
      supplier_name: "Négoce Fictif", supplier_sku: null, unit_price_cents: 400,
      transport_mode: null, exclusion: "missing_supplier_reference",
    })];
    view.rerender(renderPanel(1));

    expect(await screen.findByText("Négoce Fictif")).toBeInTheDocument();
    expect(screen.getByText("Référence fournisseur manquante")).toBeInTheDocument();
    expect(fetchApiMock.mock.calls.length).toBe(callsBefore + 1);
    expect(fetchApiMock).toHaveBeenLastCalledWith(
      `/api/catalogue/reference-price?product_id=${PRODUCT_ID}&quantity=50&transport_mode=excluded`,
    );
    expect(screen.getByLabelText(/Quantité de référence/)).toHaveValue("50");
    expect(screen.getByLabelText(/^Base de comparaison/)).toHaveValue("excluded");
    expect(screen.queryByText(/Recalculez la moyenne/)).not.toBeInTheDocument();
  });

  it("calculates and validates on quantity alone, leaving the offer transport unknown", async () => {
    const user = userEvent.setup();
    const post = vi.fn();
    offers[0].transport_mode = null;
    fetchApiMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") { post(JSON.parse(String(init.body))); return {}; }
      return { ...response(url, offers), can_validate: true };
    });
    render(renderPanel(0));
    const input = await screen.findByLabelText(/Quantité de référence/);
    const validate = () => screen.getByRole("button", { name: /Valider la moyenne/ });
    expect(validate()).toBeDisabled();
    expect(screen.getByText("Indiquez la quantité de référence, puis calculez la moyenne.")).toBeVisible();
    await user.type(input, "15");
    await user.click(screen.getByRole("button", { name: "Calculer la moyenne" }));
    await waitFor(() => expect(validate()).toBeEnabled());
    expect(fetchApiMock).toHaveBeenLastCalledWith(
      `/api/catalogue/reference-price?product_id=${PRODUCT_ID}&quantity=15&transport_mode=any`,
    );
    await user.click(validate());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith({
      action: "validate", product_id: PRODUCT_ID, quantity: 15, transport_mode: null, fingerprint: "fp",
    });
    await screen.findByText(/Prix de référence validé/);
  });

  it("does not refetch when the revision is unchanged", async () => {
    const view = render(renderPanel(0));
    await screen.findByLabelText(/Quantité de référence/);
    const calls = fetchApiMock.mock.calls.length;

    view.rerender(renderPanel(0));

    expect(fetchApiMock.mock.calls.length).toBe(calls);
  });
});
