import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import OrdersPageClient from "@/app/dashboard/orders/OrdersPageClient";
import { ToastProvider } from "@/components/feedback/toast-provider";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps the count, actions and delivery details and shows only distinct filenames", async () => {
  const document = {
    name: "Offre.pdf", originalFilename: "Offre.pdf", fileSizeBytes: 1200, mimeType: "application/pdf",
    createdAt: "2026-12-01T10:00:00Z", downloadUrl: "https://example.test/offre.pdf",
  };
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/devis")) return Response.json({ items: [
      { ...document, id: "a" }, { ...document, id: "b", name: "Livraison", originalFilename: "Transport.pdf" },
    ] });
    const data = url.includes("view=lookups") ? { suppliers: [], delivery_sites: [], totalOrders: 1 } : { items: [] };
    return Response.json({ ok: true, data });
  });
  render(
    <ToastProvider>
      <OrdersPageClient readId="read" initialPage={{
        items: [{
          id: "one", reference: "BC-001", created_at: "2026-12-01", status: "draft",
          expected_delivery_date: "TBD", total_ht_cents: 0, suppliers: null,
          delivery_sites: { id: "site", name: "Atelier" }, devis_count: 2, has_devis: "with",
        }],
        pagination: { page: 1, size: 50, totalItems: 1, totalPages: 1 },
      }} />
    </ToastProvider>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("1 commande");
  expect(screen.queryByText("Tous les bons")).toBeNull();
  expect(screen.getByRole("button", { name: "Exporter" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Actualiser" })).toBeEnabled();
  for (const text of ["Destination", "Atelier", "Livraison prévue", "À déterminer"]) {
    expect(screen.getAllByText(text)).toHaveLength(2); // Table and mobile card.
  }
  fireEvent.click(screen.getByRole("button", { name: "Afficher le détail du bon BC-001" }));
  expect(await screen.findByText("Transport.pdf")).toBeVisible();
  expect(screen.getByText("Offre.pdf")).toBeVisible();
  expect(screen.getByRole("button", { name: "Aperçu de Livraison" })).toBeEnabled();
});
