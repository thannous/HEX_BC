import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { OnlineBasket } from "./OnlineBasket";
import type { PurchaseOrderCheckout } from "@/lib/purchase-orders/checkout-contracts";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const path = "/api/purchase-orders/order-1/checkout";
const checkout: PurchaseOrderCheckout = {
  initial_id: "order-1", grouped: false, complete_group: true, next_offset: null, supplier: "Négoce Démo", currency: "EUR", shipping_cents: 0, discount_cents: 0,
  orders: [
    { id: "order-1", edit_revision: 4, reference: "BC-001", project_id: "project-1", project_name: "Atelier",
      status: "draft", article_total_cents: 3200, checkout_article_total_cents: null, articles: [
        { designation: "Tube", reference: "DEMO-15", quantity: 14, unit: "ml", productUrl: "https://example.test/tube",
          packaging: { label: "Barre", quantity: 6, unit: "m" } },
        { designation: "Raccord", reference: null, quantity: 5, unit: "u", productUrl: "javascript:void(0)",
          packaging: { label: "Boîte", quantity: 8, unit: "kg" } },
      ] },
    { id: "order-2", edit_revision: 5, reference: "BC-002", project_id: "project-2", project_name: "Dépôt",
      status: "draft", article_total_cents: 6400, checkout_article_total_cents: null, articles: [
        { designation: "Vanne", reference: null, quantity: 1, unit: "u", productUrl: null, packaging: null },
      ] },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("copies the selected bills with their supplier reference, valid product link and rounded quantity", async () => {
  const user = userEvent.setup();
  const request = vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== path && !url.startsWith(`${path}?orders=`)) throw new Error(`Unexpected request: ${url}`);
    if (init?.method !== "POST") return Response.json({ data: checkout });
    return Response.json({ data: { orders: [
      { id: "order-1", edit_revision: 6, shipping_cents: 334, discount_cents: 167, pending_discount_cents: 0, total_ht_cents: 3367 },
      { id: "order-2", edit_revision: 7, shipping_cents: 667, discount_cents: 334, pending_discount_cents: 0, total_ht_cents: 6733 },
    ] } });
  });
  vi.stubGlobal("fetch", request);
  render(<OnlineBasket orderId="order-1">{(open) => <button type="button" onClick={open}>Panier en ligne</button>}</OnlineBasket>);

  await user.click(screen.getByRole("button", { name: "Panier en ligne" }));
  const dialog = within(screen.getByRole("dialog", { name: "Panier en ligne" }));
  await user.click(await dialog.findByRole("checkbox", { name: /Dépôt · BC-002/ }));
  await user.click(dialog.getByRole("button", { name: "Copier le panier" }));
  expect(await dialog.findByText("Panier copié.")).toBeInTheDocument();
  expect(await navigator.clipboard.readText()).toBe([
    "Atelier · BC-001",
    "- Tube · Réf. DEMO-15 · 18 ml (3 barres de 6 m)",
    "  https://example.test/tube",
    "- Raccord · 5 u",
    "",
    "Dépôt · BC-002",
    "- Vanne · 1 u",
  ].join("\n"));

  await user.type(dialog.getByLabelText("Port HT"), "10,01");
  await user.type(dialog.getByLabelText("Remise HT"), "5,01");
  await user.click(dialog.getByRole("button", { name: "Répartir sur les bons" }));
  expect(await dialog.findByText("Répartition enregistrée.")).toBeInTheDocument();
  expect(new URL(request.mock.calls[1][0], "http://localhost").searchParams.get("orders")).toBe("order-1,order-2");
  expect(request.mock.calls[2][0]).toBe(path);
  expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toEqual({
    orders: [{ id: "order-1", edit_revision: 4 }, { id: "order-2", edit_revision: 5 }],
    shipping_cents: 1001, discount_cents: 501,
  });
});
