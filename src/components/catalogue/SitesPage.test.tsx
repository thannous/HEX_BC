import { cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConfirmProvider } from "@/components/feedback/confirm-provider";

/**
 * #620: row policies show a member of several companies the delivery sites of each. Failure mode: the sites directory
 * lists another company's sites, with their contacts, next to the active company's own.
 */

const ACTIVE_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_TENANT_ID = "55555555-5555-4555-8555-555555555555";

const { filters, context } = vi.hoisted(() => ({
  /** The filters the sites read sent. */
  filters: [] as Array<Array<[string, unknown]>>,
  context: { tenantId: null as string | null, role: "admin" },
}));

vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ tenantId: context.tenantId, profile: { tenant_role: context.role } }),
  useOptionalUserContext: () => null,
}));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: (table: string) => {
      if (table !== "delivery_sites") throw new Error(`Unexpected table: ${table}`);
      const stored: Array<Record<string, unknown>> = [
        { tenant_id: OTHER_TENANT_ID, id: "b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0", created_at: "2026-11-01T00:00:00.000Z", name: "Chantier d'ailleurs", project_code: "AI-01", address: null, city: null, postal_code: null, contact_name: "Lou Autre", contact_phone: "0600000000", is_active: true },
        { tenant_id: ACTIVE_TENANT_ID, id: "5e5e5e5e-5e5e-45e5-85e5-5e5e5e5e5e5e", created_at: "2026-11-02T00:00:00.000Z", name: "Chantier Les Acacias", project_code: "AC-12", address: null, city: null, postal_code: null, contact_name: null, contact_phone: null, is_active: true },
      ];
      const sent: Array<[string, unknown]> = [];
      filters.push(sent);
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => {
          sent.push([column, value]);
          return query;
        },
        order: async () => ({
          data: stored.filter((row) => sent.every(([column, value]) => row[column] === value)),
          error: null,
        }),
      };
      return query;
    },
  }),
}));

import SitesPage from "@/app/dashboard/sites/page";

function openPage() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <ConfirmProvider>
        <SitesPage />
      </ConfirmProvider>
    </SWRConfig>,
  );
}

describe("delivery sites directory", () => {
  afterEach(() => {
    cleanup();
    filters.length = 0;
  });

  it("lists the sites of the active company only", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();

    expect((await screen.findAllByText("Chantier Les Acacias")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Chantier d'ailleurs")).not.toBeInTheDocument();
    expect(screen.queryByText(/Lou Autre/)).not.toBeInTheDocument();
    expect(screen.queryAllByText(/non renseigné/i)).toHaveLength(0);
    expect(filters[0]).toEqual([["tenant_id", ACTIVE_TENANT_ID]]);
  });

  it("reads no site and says so while the member has no active company", async () => {
    context.tenantId = null;
    openPage();

    // Not a silent « Aucun chantier » with a create button that a save would refuse.
    const notice = "Aucune entreprise active : les chantiers ne peuvent pas être chargés.";
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect((await screen.findAllByRole("status")).some((alert) => alert.textContent?.includes(notice))).toBe(true);
    expect(screen.queryByText("Aucun chantier")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ajouter un chantier" })).not.toBeInTheDocument();
    expect(filters).toEqual([]);
  });

  it("keeps a single create action and the refresh action in an empty directory", async () => {
    context.tenantId = "66666666-6666-4666-8666-666666666666";
    openPage();

    await screen.findAllByText("Aucun chantier");
    expect(screen.getByRole("button", { name: "Ajouter un chantier" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Actualiser les chantiers" })).toBeEnabled();
    expect(screen.getByRole("heading", { name: "Liste des chantiers" })).toHaveClass("sr-only");
  });

  it("offers to add a site once the active company is known", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPage();

    await screen.findAllByText("Chantier Les Acacias");
    expect(screen.queryByText(/Aucune entreprise active/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Ajouter un chantier" })).toBeEnabled();
  });
});
