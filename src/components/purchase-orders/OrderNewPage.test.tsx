import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #620: row policies show a member of several companies the suppliers and delivery sites of each. Failure mode: the
 * new-order page offers another company's suppliers, with their contact details, or its sites; the order is made in
 * the active company, whose rows alone it may name.
 */

const ACTIVE_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_TENANT_ID = "55555555-5555-4555-8555-555555555555";

const { filters, context, push } = vi.hoisted(() => ({
  push: vi.fn(),
  /** The filters each picker read sent, by table. */
  filters: {} as Record<string, Array<[string, unknown]>>,
  context: { tenantId: null as string | null, contacts: [] as { name: string; phone?: string }[] },
}));

vi.mock("@/app/dashboard/orders/templates/actions", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({
    tenantId: context.tenantId,
    profile: { id: "owner", tenant_role: "engineer", full_name: "Camille Martin", job_title: "Acheteuse", phone: null, work_email: null },
  }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: (table: string) => {
      const stored: Array<Record<string, unknown>> =
        table === "suppliers"
          ? [
            { tenant_id: ACTIVE_TENANT_ID, id: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", name: "Comptoir Bêta", address: null, postal_code: null, city: null, contact_name: null, phone: null, email: null },
            { tenant_id: ACTIVE_TENANT_ID, id: "partner", name: "Fournisseur local", payment_terms: "30 jours", address: "18 rue du Parc", postal_code: "75012", city: "Paris", contact_name: "Jean Bernard", phone: "0102030405", email: "jean@example.test" },
            { tenant_id: OTHER_TENANT_ID, id: "a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0", name: "Négoce d'ailleurs", address: null, postal_code: null, city: null, contact_name: "Lou Autre", phone: null, email: "lou@ailleurs.example" },
          ]
          : table === "estimate_projects" ? [
            { tenant_id: ACTIVE_TENANT_ID, id: "empty", user_id: "owner", is_archived: false, name: "Atelier", site_address: null, site_contacts: context.contacts },
            { tenant_id: ACTIVE_TENANT_ID, id: "address", user_id: "owner", is_archived: false, name: "Dépôt", site_address: "1 rue du Port", site_contacts: [] },
            { tenant_id: ACTIVE_TENANT_ID, id: "site", user_id: "owner", is_archived: false, name: "Résidence", site_address: "2 place des Fleurs", site_contacts: [{ name: "Léa", phone: "0100000001" }, { name: "Lou", phone: "0100000002" }] },
            { tenant_id: OTHER_TENANT_ID, id: "other", user_id: "owner", is_archived: false, name: "Autre entreprise" },
          ] : [
            { tenant_id: ACTIVE_TENANT_ID, id: "5e5e5e5e-5e5e-45e5-85e5-5e5e5e5e5e5e", name: "Chantier Les Acacias", project_code: "AC-12", address: null, postal_code: null, city: null, contact_name: null, contact_phone: null },
            { tenant_id: OTHER_TENANT_ID, id: "b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0", name: "Chantier d'ailleurs", project_code: "AI-01", address: null, postal_code: null, city: null, contact_name: null, contact_phone: null },
          ];
      const sent: Array<[string, unknown]> = [];
      filters[table] = sent;
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          sent.push([column, value]);
          return query;
        },
        order: () => table === "estimate_projects" ? {
          range: async () => {
            const data = stored.filter(row => sent.every(([column, value]) => row[column] === value));
            return { data, error: null, count: data.length };
          },
        } : ({
          data: stored
            .filter((row) => sent.every(([column, value]) => (row[column] ?? true) === value))
            .map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "tenant_id"))),
          error: null,
        }),
      };
      return query;
    },
  }),
}));

import NewOrderForm from "@/app/dashboard/orders/new/NewOrderForm";
import { readBank } from "@/lib/purchase-orders/templates";

function openPage() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NewOrderForm library={readBank({ tenantId: ACTIVE_TENANT_ID, revision: 0, tenantName: "Entreprise test", hydro: false, bank: null })} />
    </SWRConfig>,
  );
}

async function prepareOrder() {
  context.tenantId = ACTIVE_TENANT_ID;
  const { unmount } = openPage();
  await screen.findByRole("option", { name: "Comptoir Bêta" });
  fireEvent.change(screen.getByLabelText("Fournisseur"), { target: { value: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2" } });
  fireEvent.change(screen.getByLabelText("Rattachement"), { target: { value: "overhead" } });
  fireEvent.click(screen.getByText("Retrait comptoir"));
  fireEvent.change(screen.getByLabelText("Désignation, ligne 1"), { target: { value: "Coude cuivre" } });
  fireEvent.change(screen.getByLabelText("Unité, ligne 1"), { target: { value: "u" } });
  fireEvent.change(screen.getByLabelText("Prix unitaire HT, ligne 1"), { target: { value: "2" } });
  const create = screen.getByRole("button", { name: "Créer le bon de commande" });
  await waitFor(() => expect(create).toBeEnabled());
  return { create, unmount };
}

describe("new purchase order", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    push.mockReset();
    context.contacts = [];
    for (const table of Object.keys(filters)) delete filters[table];
  });

  it("creates once through repeated submits, a delayed receipt and pending navigation", async () => {
    const { create } = await prepareOrder();
    const receipt = Promise.withResolvers<{ id: string }>();
    const post = vi.fn(async () => ({ ok: true, json: () => receipt.promise }));
    vi.stubGlobal("fetch", post);
    const form = screen.getByRole("form", { name: "Nouveau bon de commande" });
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith("/api/purchase-orders", expect.objectContaining({ method: "POST" }));
    expect(create).toBeDisabled();
    fireEvent.click(create);
    const id = "11111111-1111-4111-8111-111111111111";
    await act(async () => receipt.resolve({ id }));
    expect(push).toHaveBeenCalledWith(`/dashboard/orders/${id}`);
    expect(screen.queryByRole("button", { name: "Créer le bon de commande" })).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("does not navigate on a late receipt after leaving the form", async () => {
    const { create, unmount } = await prepareOrder();
    const receipt = Promise.withResolvers<{ id: string }>();
    const post = vi.fn(async () => ({ ok: true, json: () => receipt.promise }));
    vi.stubGlobal("fetch", post);
    await act(async () => { fireEvent.click(create); });
    expect(post).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => receipt.resolve({ id: "11111111-1111-4111-8111-111111111111" }));
    expect(push).not.toHaveBeenCalled();
  });

  it("prevents unsent changes while posting and keeps a route to the saved order if navigation stalls", async () => {
    const { create } = await prepareOrder();
    const receipt = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => receipt.promise);
    fireEvent.click(create);
    expect(screen.getByLabelText("Désignation, ligne 1")).toBeDisabled();
    expect(screen.getByLabelText("Rattachement")).toBeDisabled();
    const id = "11111111-1111-4111-8111-111111111111";
    await act(async () => receipt.resolve(Response.json({ id })));
    expect(screen.queryByRole("button", { name: "Créer le bon de commande" })).toBeNull();
    expect(screen.getByRole("link", { name: "Ouvrir le bon de commande" })).toHaveAttribute("href", `/dashboard/orders/${id}`);
  });

  it.each(["network", "receipt", 500, 504] as const)("keeps the draft and warns about possible creation on lost %s", async (failure) => {
    const { create } = await prepareOrder();
    const post = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({ error: "Fournisseur inactif." }) });
    if (failure === "network") post.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    else if (typeof failure === "number") post.mockResolvedValueOnce(Response.json({ error: "Écriture impossible." }, { status: failure }));
    else post.mockResolvedValueOnce({ ok: true, json: async () => { throw new SyntaxError("Unexpected end of JSON"); } });
    vi.stubGlobal("fetch", post);
    await act(async () => { fireEvent.click(create); });
    expect(screen.getByRole("alert")).toHaveTextContent(/peut-être eu lieu.*vérifiez avant de recommencer/i);
    expect(screen.getByLabelText("Désignation, ligne 1")).toBeEnabled();
    expect(screen.getByLabelText("Désignation, ligne 1")).toHaveValue("Coude cuivre");
    expect(post).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(create); });
    expect(screen.getByRole("alert")).toHaveTextContent("Fournisseur inactif.");
    expect(post).toHaveBeenCalledTimes(2);
    expect(push).not.toHaveBeenCalled();
  });

  it("offers the suppliers and sites of the active company only", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();

    expect(await screen.findByRole("combobox", { name: /Modèle d'impression/ })).toHaveValue("classic");
    const suppliers = await screen.findByRole("combobox", { name: "Fournisseur" });
    await waitFor(() => expect(within(suppliers).getByRole("option", { name: "Comptoir Bêta" })).toBeInTheDocument());
    expect(within(suppliers).queryByRole("option", { name: /Négoce d'ailleurs/ })).not.toBeInTheDocument();
    fireEvent.change(suppliers, { target: { value: "partner" } });
    expect(screen.getByText(/18 rue du Parc/)).toHaveTextContent("75012 Paris");
    expect(screen.getByText("Jean Bernard")).toBeVisible();
    expect(screen.getByText(/Règlement - 30 jours/)).toBeVisible();
    expect(screen.getByText("jean@example.test")).toBeVisible();
    fireEvent.change(suppliers, { target: { value: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2" } });
    expect(screen.queryByText("jean@example.test")).toBeNull();
    expect(screen.getByText(/^Non renseigné : .*e-mail$/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("Rattachement"), { target: { value: "overhead" } });
    fireEvent.click(screen.getByText("Utiliser un autre chantier"));
    const sites = screen.getByRole("combobox", { name: "Chantier de livraison" });
    expect(within(sites).getByRole("option", { name: /Chantier Les Acacias/ })).toBeInTheDocument();
    expect(within(sites).queryByRole("option", { name: /Chantier d'ailleurs/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Lou Autre|lou@ailleurs\.example/)).not.toBeInTheDocument();
    expect(filters.suppliers).toEqual([["tenant_id", ACTIVE_TENANT_ID], ["is_active", true]]);
    expect(filters.delivery_sites).toEqual([["tenant_id", ACTIVE_TENANT_ID], ["is_active", true]]);
  });

  it("copies the chantier once, allows contact and address overrides, and never carries them to overhead", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();
    await screen.findByRole("option", { name: "Résidence" });
    expect(screen.queryByText("Autre entreprise")).toBeNull();
    expect(filters.estimate_projects).toEqual([["tenant_id", ACTIVE_TENANT_ID], ["is_archived", false], ["user_id", "owner"]]);
    const assignment = screen.getByLabelText("Rattachement");
    fireEvent.change(assignment, { target: { value: "site" } });
    const address = screen.getByLabelText("Adresse de livraison");
    expect(address).toHaveValue("2 place des Fleurs");
    expect(screen.getByLabelText("Contact")).toHaveValue("Léa");
    fireEvent.change(screen.getByLabelText("Contacts du chantier"), { target: { value: "1" } });
    expect(screen.getByLabelText("Téléphone")).toHaveValue("0100000002");
    fireEvent.change(address, { target: { value: "Dépôt" } });
    fireEvent.change(screen.getByLabelText("Téléphone"), { target: { value: "0100000042" } });
    fireEvent.click(screen.getByText("Reprendre l'adresse du chantier"));
    expect(screen.getByLabelText("Contact")).toHaveValue("Lou");
    expect(screen.getByLabelText("Téléphone")).toHaveValue("0100000042");
    fireEvent.click(screen.getByText("Reprendre le contact du chantier"));
    expect(screen.getByLabelText("Téléphone")).toHaveValue("0100000002");
    fireEvent.click(screen.getByText("Retrait comptoir"));
    expect(address).toHaveValue("Retrait comptoir");
    expect(screen.getByLabelText("Contact")).toHaveValue("");
    expect(assignment).toHaveValue("site");
    fireEvent.click(screen.getByText("Reprendre l'adresse du chantier"));
    expect(address).toHaveValue("2 place des Fleurs");
    expect(screen.getByLabelText("Contact")).toHaveValue("");
    fireEvent.click(screen.getByText("Reprendre le contact du chantier"));
    expect(screen.getByLabelText("Contact")).toHaveValue("Léa");
    fireEvent.change(assignment, { target: { value: "overhead" } });
    expect(screen.queryByRole("link", { name: /fiche chantier/ })).toBeNull();
    expect(address).toHaveValue("");
    expect(screen.getByLabelText("Téléphone")).toHaveValue("");
  });

  it("links to an empty site and offers a newly saved contact on return without changing the order", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();
    await screen.findByRole("option", { name: "Atelier" });
    fireEvent.change(screen.getByLabelText("Rattachement"), { target: { value: "empty" } });
    expect(screen.getByText("Aucune adresse ni aucun contact sur la fiche chantier.")).toBeVisible();
    const link = screen.getByRole("link", { name: "Compléter la fiche chantier" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("href", "/dashboard/affaires/empty?view=overview#details-site-address");
    fireEvent.change(screen.getByLabelText("Adresse de livraison"), { target: { value: "Porte B" } });
    fireEvent.change(screen.getByLabelText("Contact"), { target: { value: "Alex" } });
    expect(screen.queryByRole("button", { name: /Reprendre/ })).toBeNull();
    context.contacts = [{ name: "Lou" }];
    fireEvent.focus(window);
    const restore = await screen.findByRole("button", { name: "Reprendre le contact du chantier" });
    expect(screen.getByLabelText("Contact")).toHaveValue("Alex");
    fireEvent.click(restore);
    expect(screen.getByLabelText("Contact")).toHaveValue("Lou");
    expect(screen.getByLabelText("Adresse de livraison")).toHaveValue("Porte B");
    fireEvent.change(screen.getByLabelText("Téléphone"), { target: { value: "0100000002" } });
    expect(screen.queryByRole("button", { name: /Reprendre/ })).toBeNull();
  });

  it("asks for what is missing in the order of the form, and leaves the blank line alone", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();
    await screen.findByRole("option", { name: "Fournisseur local" });
    const create = screen.getByRole("button", { name: "Créer le bon de commande" });
    expect(create).toBeDisabled();
    expect(create).toHaveAccessibleDescription("Sélectionnez un fournisseur.");
    expect(screen.queryByText("À vérifier")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Fournisseur" }), { target: { value: "partner" } });
    expect(create).toHaveAccessibleDescription("Choisissez une affaire ou les frais généraux.");
    fireEvent.change(screen.getByLabelText("Rattachement"), { target: { value: "overhead" } });
    expect(create).toHaveAccessibleDescription(/^Précisez le lieu de livraison/);
    fireEvent.click(screen.getByText("Retrait comptoir"));
    expect(create).toHaveAccessibleDescription("Ligne 1 : renseignez la désignation.");
    fireEvent.change(screen.getByLabelText("Prix unitaire HT, ligne 1"), { target: { value: "2" } });
    expect(screen.getByText("À vérifier")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Désignation, ligne 1"), { target: { value: "Coude cuivre" } });
    fireEvent.change(screen.getByLabelText("Unité, ligne 1"), { target: { value: "u" } });
    expect(create).toBeEnabled();
  });

  it("keeps a manually entered contact when only an address is available", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();
    await screen.findByRole("option", { name: "Dépôt" });
    fireEvent.change(screen.getByLabelText("Rattachement"), { target: { value: "address" } });
    expect(screen.getByText("Aucun contact sur la fiche chantier.")).toBeVisible();
    fireEvent.click(screen.getByText("Retrait comptoir"));
    fireEvent.change(screen.getByLabelText("Contact"), { target: { value: "Alex" } });
    fireEvent.change(screen.getByLabelText("Téléphone"), { target: { value: "0100000001" } });
    fireEvent.click(screen.getByText("Reprendre l'adresse du chantier"));
    expect(screen.getByLabelText("Adresse de livraison")).toHaveValue("1 rue du Port");
    expect(screen.getByLabelText("Contact")).toHaveValue("Alex");
    expect(screen.getByLabelText("Téléphone")).toHaveValue("0100000001");
    expect(screen.queryByRole("button", { name: /Reprendre/ })).toBeNull();
  });

  it("reads no supplier or site while the member has no active company", async () => {
    context.tenantId = null;
    openPage();

    const suppliers = await screen.findByRole("combobox", { name: "Fournisseur" });
    expect(within(suppliers).queryByRole("option", { name: /Comptoir Bêta|Négoce d'ailleurs/ })).not.toBeInTheDocument();
    expect(filters).toEqual({});
  });
});
