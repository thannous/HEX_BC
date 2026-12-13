import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import OrdersPageClient from "@/app/dashboard/orders/OrdersPageClient";
import { ToastProvider } from "@/components/feedback/toast-provider";

const saved = vi.hoisted(() => ({ refresh: vi.fn(), eq: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: saved.refresh }) }));
vi.mock("@/lib/auth/user-context", () => ({ useUserContext: () => ({ profile: { id: "buyer" } }) }));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    auth: { getSession: async () => ({ data: { session: { user: { id: "buyer" } } }, error: null }) },
    from: () => ({ update: () => ({ eq: saved.eq }) }),
  }),
}));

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

it("refreshes a late save without closing the status dialog opened since", async () => {
  const user = userEvent.setup();
  const items = ["BC-001", "BC-002"].map((reference) => ({
    id: reference, reference, created_at: "2026-12-01", status: "draft" as const,
    expected_delivery_date: "TBD", total_ht_cents: 0, suppliers: null,
    delivery_sites: null, devis_count: 0, has_devis: "without" as const,
  }));
  const page = { items, pagination: { page: 1, size: 50, totalItems: 2, totalPages: 1 } };
  vi.stubGlobal("fetch", async (url: string) => Response.json({
    ok: true, data: url.includes("view=lookups") ? { suppliers: [], delivery_sites: [], totalOrders: 2 } : page,
  }));
  let finish!: () => void;
  const response = new Promise((resolve) => {
    finish = () => resolve({ data: { id: "BC-001" }, error: null });
  });
  saved.eq.mockReturnValue(Object.assign(response, { select: () => ({ maybeSingle: () => response }) }));
  render(<ToastProvider><OrdersPageClient readId="status" initialPage={page} /></ToastProvider>);

  async function change(reference: string) {
    await user.click(screen.getAllByRole("button", { name: `Actions du bon ${reference}` })[0]);
    await user.click(await screen.findByRole("menuitem", { name: "Changer le statut…" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Changer le statut" }));
    expect(dialog.getByText(reference)).toBeVisible();
    await user.selectOptions(dialog.getByLabelText("Statut"), "canceled");
    return dialog;
  }

  const first = await change("BC-001");
  await user.click(first.getByRole("button", { name: "Mettre à jour" }));
  await waitFor(() => expect(saved.eq).toHaveBeenCalledWith("id", "BC-001"));
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const second = await change("BC-002");
  finish();
  await waitFor(() => expect(saved.refresh).toHaveBeenCalledOnce());
  expect(second.getByLabelText("Statut")).toBeVisible();
  expect(second.getByLabelText("Statut")).toHaveValue("canceled");
});
