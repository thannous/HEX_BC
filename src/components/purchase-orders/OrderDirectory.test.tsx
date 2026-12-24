import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import { OrderStatusDialog } from "@/app/dashboard/orders/_components/OrderStatusDialog";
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
  expect(screen.getByRole("status")).toHaveTextContent("1 bon");
  expect(screen.queryByText("Tous les bons")).toBeNull();
  expect(screen.getByRole("button", { name: "Exporter" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Actualiser les bons de commande" })).toBeEnabled();
  for (const text of ["Destination", "Atelier", "Livraison prévue", "À déterminer"]) {
    // Table and mobile card; the table says the destination again under the supplier where its column is folded.
    expect(screen.getAllByText(text)).toHaveLength(text === "Atelier" ? 3 : 2);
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

function firstPage() {
  const item = {
    id: "one", reference: "BC-001", created_at: "2026-12-01", status: "draft" as const,
    expected_delivery_date: "TBD", total_ht_cents: 0, suppliers: null,
    delivery_sites: null, devis_count: 0, has_devis: "without" as const,
  };
  return {
    items: [item, { ...item, id: "two", reference: "BC-002" }],
    pagination: { page: 1, size: 50, totalItems: 2, totalPages: 1 },
  };
}

it("keeps the exact total on search, and loads both directories on the first filter request", async () => {
  const user = userEvent.setup();
  const page = firstPage();
  const requests: string[] = [];
  const scope = "ab".repeat(32);
  const received: (string | null)[] = [];
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    requests.push(url);
    received.push(new Headers(init?.headers).get("x-order-directory-scope"));
    if (url.includes("view=lookups")) {
      await blocked;
      return Response.json({ ok: true, data: {
        suppliers: [{ id: "s1", name: "Atelier 1" }],
        delivery_sites: [{ id: "c1", name: "Chantier 1" }], totalOrders: 2,
      } });
    }
    return Response.json({ ok: true, data: {
      items: page.items.slice(0, 1),
      pagination: { ...page.pagination, totalItems: 1 },
    } });
  });
  const directoryReads = () => requests.filter((url) => url.includes("view=lookups"));
  render(<ToastProvider><OrdersPageClient readId="filters" directoryScope={scope} initialPage={page} /></ToastProvider>);

  expect(screen.getByRole("status")).toHaveTextContent("2 bons");
  await user.type(screen.getByRole("searchbox"), "BC-001");
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("1 sur 2 bons"));
  expect(directoryReads()).toEqual([]);
  const supplier = screen.getByRole("button", { name: "Filtrer par Fournisseur" });
  supplier.focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("Chargement des fournisseurs…")).toBeVisible();
  expect(directoryReads()).toHaveLength(1);
  release();
  const option = await screen.findByRole("menuitem", { name: "Atelier 1" });
  await user.keyboard("{ArrowDown}");
  expect(option).toHaveFocus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(requests.some((url) => url.includes("supplier_id=s1"))).toBe(true));
  expect(screen.getByRole("button", { name: /Filtrer par Fournisseur/ })).toHaveTextContent("Atelier 1");
  await user.click(screen.getByRole("button", { name: "Filtrer par Chantier" }));
  await user.click(await screen.findByRole("menuitem", { name: "Chantier 1" }));
  await waitFor(() => expect(requests.some((url) => url.includes("delivery_site_id=c1"))).toBe(true));
  expect(directoryReads()).toHaveLength(1);
  expect(received).toEqual(requests.map(() => scope));
});

it("allows retry after a refused lookup and names an empty directory", async () => {
  const user = userEvent.setup();
  let attempts = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (!url.includes("view=lookups")) return Response.json({ ok: true, data: firstPage() });
    attempts += 1;
    return attempts === 1
      ? Response.json({ ok: false, error: { message: "Chargement refusé." } }, { status: 503 })
      : Response.json({ ok: true, data: { suppliers: [], delivery_sites: [], totalOrders: 2 } });
  });
  render(<ToastProvider><OrdersPageClient readId="retry" initialPage={firstPage()} /></ToastProvider>);
  const site = screen.getByRole("button", { name: "Filtrer par Chantier" });
  await user.click(site);
  expect(await screen.findByText(/Chantiers indisponibles/)).toBeVisible();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await user.click(site);
  expect(await screen.findByText("Aucun chantier")).toBeVisible();
  expect(attempts).toBe(2);
});

it("refreshes directories when restoring the same server snapshot or requesting a refresh", async () => {
  const user = userEvent.setup();
  const page = firstPage();
  let reads = 0;
  vi.stubGlobal("fetch", async (url: string) => {
    if (!url.includes("view=lookups")) return Response.json({ ok: true, data: page });
    reads += 1;
    return Response.json({ ok: true, data: { suppliers: [], delivery_sites: [], totalOrders: 2 } });
  });
  const directory = <ToastProvider><OrdersPageClient readId="visits" initialPage={page} /></ToastProvider>;
  const first = render(directory);
  expect(reads).toBe(0);
  await user.click(screen.getByRole("button", { name: "Actualiser les bons de commande" }));
  await waitFor(() => expect(reads).toBe(1));
  first.unmount();
  render(directory);
  await waitFor(() => expect(reads).toBe(2));
});

it("refreshes a directory opened while a confirmed deletion was pending", async () => {
  const page = firstPage();
  const user = userEvent.setup();
  let resolve!: () => void;
  let deleted = false;
  const deletion = new Promise<void>((done) => { resolve = done; });
  let reads = 0;
  let deleting = false;
  let searched = false;
  vi.stubGlobal("confirm", vi.fn().mockReturnValue(true));
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.includes("q=BC-002")) searched = true;
    if (init?.method === "DELETE") {
      deleting = true;
      await deletion;
      deleted = true;
      return new Response(null, { status: 204 });
    }
    if (url.includes("view=lookups")) {
      reads += 1;
      return Response.json({ ok: true, data: { suppliers: [], delivery_sites: [], totalOrders: deleted ? 1 : 2 } });
    }
    return Response.json({ ok: true, data: {
      items: page.items.slice(1), pagination: { ...page.pagination, totalItems: 1 },
    } });
  });

  render(<ToastProvider><OrdersPageClient readId="delete" initialPage={page} /></ToastProvider>);
  await user.click(screen.getAllByRole("button", { name: "Actions du bon BC-001" })[0]);
  await user.click(await screen.findByRole("menuitem", { name: "Supprimer" }));
  await waitFor(() => expect(deleting).toBe(true));
  await user.click(screen.getByRole("button", { name: "Filtrer par Chantier" }));
  expect(await screen.findByText("Aucun chantier")).toBeVisible();
  expect(reads).toBe(1);
  await user.keyboard("{Escape}");
  resolve();
  await waitFor(() => expect(reads).toBe(2));
  await user.type(screen.getByRole("searchbox"), "BC-002");
  await waitFor(() => expect(searched).toBe(true));
  expect(await screen.findByText("bon")).toHaveTextContent(/^1 bon$/);
});

it.each(["lookups", "page", "csv", "xlsx"])("closes the old directory if %s finds a different account", async (action) => {
  const user = userEvent.setup();
  const scope = "cd".repeat(32);
  const seen: [string | null, string | null][] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const view = new URL(url, "http://localhost").searchParams.get("view");
    seen.push([view, new Headers(init?.headers).get("x-order-directory-scope")]);
    if (seen.length > 1) return new Response(null, { status: 503 });
    if (view === (action === "csv" || action === "xlsx" ? "export" : action)) {
      return Response.json({ ok: false, error: {
        code: "ORDER_DIRECTORY_CHANGED", message: "Votre compte ou votre entreprise a changé. Rechargez la page.",
      } }, { status: 409 });
    }
    return Response.json({ ok: true, data: { suppliers: [], delivery_sites: [], totalOrders: 2 } });
  });
  render(<ToastProvider><OrdersPageClient readId="stale" directoryScope={scope} initialPage={firstPage()} /></ToastProvider>);

  if (action === "lookups") {
    await user.click(screen.getByRole("button", { name: "Filtrer par Chantier" }));
  } else if (action === "page") {
    await user.type(screen.getByRole("searchbox"), "BC-001");
  } else {
    await user.click(screen.getByRole("button", { name: "Exporter" }));
    await user.click(await screen.findByText(action === "csv" ? /Fichier CSV/ : /Excel \(/));
  }
  expect(await screen.findByText(/Votre compte ou votre entreprise a changé/)).toBeVisible();
  vi.useFakeTimers();
  try {
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
      window.dispatchEvent(new Event("online"));
      await vi.runOnlyPendingTimersAsync();
    });
  } finally {
    vi.useRealTimers();
  }
  expect(screen.getByRole("button", { name: "Recharger" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Exporter" })).toBeNull();
  expect(screen.queryAllByText("BC-001")).toHaveLength(0);
  expect(seen).toEqual([[action === "csv" || action === "xlsx" ? "export" : action, scope]]);
});

it.each([
  ["confirmed", /enregistrez sa réception depuis sa page/],
  ["received", /Bon réceptionné : son statut ne change plus/],
] as const)("says what an affaire's %s order still allows, without a choice of status", (status, sentence) => {
  render(<OrderStatusDialog order={{ id: "BC-003", reference: "BC-003", status, affaire: true }} onClose={vi.fn()} onSaved={vi.fn()} />);
  expect(screen.getByText(sentence)).toBeVisible();
  expect(screen.queryByLabelText("Statut")).toBeNull();
});
