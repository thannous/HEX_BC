import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * #620: row policies show a member of several companies the suppliers and delivery sites of each. Failure mode: the
 * new-order page offers another company's suppliers, with their contact details, or its sites; the order is made in
 * the active company, whose rows alone it may name.
 */

const ACTIVE_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_TENANT_ID = "55555555-5555-4555-8555-555555555555";

const { filters, context } = vi.hoisted(() => ({
  /** The filters each picker read sent, by table. */
  filters: {} as Record<string, Array<[string, unknown]>>,
  context: { tenantId: null as string | null },
}));

vi.mock("@/app/dashboard/orders/templates/actions", () => ({}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({
    tenantId: context.tenantId,
    profile: { full_name: "Camille Martin", job_title: "Acheteuse", phone: null, work_email: null },
  }),
}));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: (table: string) => {
      const stored: Array<Record<string, unknown>> =
        table === "suppliers"
          ? [
            { tenant_id: ACTIVE_TENANT_ID, id: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", name: "Comptoir Bêta", address: null, postal_code: null, city: null, contact_name: null, phone: null, email: null },
            { tenant_id: OTHER_TENANT_ID, id: "a0a0a0a0-a0a0-4a0a-8a0a-a0a0a0a0a0a0", name: "Négoce d'ailleurs", address: null, postal_code: null, city: null, contact_name: "Lou Autre", phone: null, email: "lou@ailleurs.example" },
          ]
          : [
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
        order: async () => ({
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
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <NewOrderForm library={readBank({ tenantId: ACTIVE_TENANT_ID, revision: 0, tenantName: "Entreprise test", hydro: false, bank: null })} />
    </SWRConfig>,
  );
}

describe("new purchase order", () => {
  afterEach(() => {
    cleanup();
    for (const table of Object.keys(filters)) delete filters[table];
  });

  it("offers the suppliers and sites of the active company only", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();

    expect(await screen.findByRole("combobox", { name: /Modèle d’impression/ })).toHaveValue("classic");
    const suppliers = await screen.findByRole("combobox", { name: "Fournisseur" });
    await waitFor(() => expect(within(suppliers).getByRole("option", { name: "Comptoir Bêta" })).toBeInTheDocument());
    expect(within(suppliers).queryByRole("option", { name: /Négoce d'ailleurs/ })).not.toBeInTheDocument();
    const sites = screen.getByRole("combobox", { name: "Chantier de livraison" });
    expect(within(sites).getByRole("option", { name: /Chantier Les Acacias/ })).toBeInTheDocument();
    expect(within(sites).queryByRole("option", { name: /Chantier d'ailleurs/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Lou Autre|lou@ailleurs\.example/)).not.toBeInTheDocument();
    expect(filters.suppliers).toEqual([["tenant_id", ACTIVE_TENANT_ID], ["is_active", true]]);
    expect(filters.delivery_sites).toEqual([["tenant_id", ACTIVE_TENANT_ID], ["is_active", true]]);
  });

  it("reads no supplier or site while the member has no active company", async () => {
    context.tenantId = null;
    openPage();

    const suppliers = await screen.findByRole("combobox", { name: "Fournisseur" });
    expect(within(suppliers).queryByRole("option", { name: /Comptoir Bêta|Négoce d'ailleurs/ })).not.toBeInTheDocument();
    expect(filters).toEqual({});
  });
});
