import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { EstimatePurchaseOrderDraftPreparation } from "@/lib/estimates/purchase-order-draft-contracts";

/**
 * #620: row policies show a member of several companies the delivery sites of each. Failure mode: the affaire's order
 * drafts offer another company's site, which create_estimate_purchase_order_drafts then refuses (the drafts are made in
 * the active company, the only one whose affaires its preparation accepts).
 */

const ACTIVE_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_TENANT_ID = "55555555-5555-4555-8555-555555555555";
const VERSION_ID = "66666666-6666-4666-8666-666666666666";

const { filters, context } = vi.hoisted(() => ({
  /** The filters each sites read sent. */
  filters: [] as Array<Array<[string, unknown]>>,
  context: { tenantId: null as string | null },
}));

const preparation: EstimatePurchaseOrderDraftPreparation = {
  versionId: VERSION_ID,
  stalePriceDays: 90,
  summary: {
    totalSupplierLines: 1, draftableLines: 1, blockedLines: 0, supplierGroups: 1, selectionMissingLines: 0,
    staleLines: 0, ambiguousLines: 0, noPriceLines: 0, missingQuantityLines: 0, nonIntegerQuantityLines: 0,
    missingUnitPriceLines: 0, transferredLines: 0,
  },
  groups: [{
    groupKey: "group-1", supplierId: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2", supplierName: "Comptoir Bêta",
    lineCount: 1, totalHtCents: 1000, totalTaxCents: 200, totalTtcCents: 1200,
    lines: [{
      itemId: "77777777-7777-4777-8777-777777777777", itemTitle: "Coude 90°", unit: "u", reviewFingerprint: "fp-1",
      quantity: 2, unitPriceHtCents: 500, taxRateBp: 2000, lineTotalHtCents: 1000, lineTaxCents: 200,
      lineTotalTtcCents: 1200, orderedQuantity: 2, orderedUnit: "u", orderedUnitPriceHtCents: 500,
      selectedSupplierPriceId: "88888888-8888-4888-8888-888888888888", supplierReference: "CO-90",
      productDesignation: "Coude 90°",
    }],
  }],
  blockedLines: [],
  transferredLines: [],
};

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/feedback/toast-provider", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn() }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ tenantId: context.tenantId }),
}));
vi.mock("@/lib/estimates/purchase-order-drafts-client", () => ({
  fetchEstimatePurchaseOrderDraftPreparation: vi.fn(async () => preparation),
  fetchEstimatePurchaseOrderDraftReceipt: vi.fn(async () => null),
  createEstimatePurchaseOrderDrafts: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: (table: string) => {
      if (table !== "delivery_sites") throw new Error(`Unexpected table: ${table}`);
      const stored: Array<Record<string, unknown>> = [
        { tenant_id: OTHER_TENANT_ID, is_active: true, id: "b0b0b0b0-b0b0-4b0b-8b0b-b0b0b0b0b0b0", name: "Chantier d'ailleurs", project_code: "AI-01", address: null, postal_code: null, city: null, contact_name: null, contact_phone: null, updated_at: "2026-11-01T00:00:00.000Z" },
        { tenant_id: ACTIVE_TENANT_ID, is_active: true, id: "5e5e5e5e-5e5e-45e5-85e5-5e5e5e5e5e5e", name: "Chantier Les Acacias", project_code: "AC-12", address: null, postal_code: null, city: null, contact_name: null, contact_phone: null, updated_at: "2026-11-01T00:00:00.000Z" },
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

import { AffaireOrderDraftsPanel } from "@/components/affaires/AffaireOrderDraftsPanel";

function openPanel() {
  render(
    <AffaireOrderDraftsPanel
      projectId="99999999-9999-4999-8999-999999999999"
      currentVersion={{ id: VERSION_ID, status: "accepted", versionNumber: 1 }}
    />,
  );
}

async function sitePicker() {
  const label = await screen.findByText("Chantier de livraison");
  return within(label.closest("label") as HTMLElement).getByRole("combobox");
}

describe("affaire order drafts: delivery site picker", () => {
  afterEach(() => {
    cleanup();
    filters.length = 0;
  });

  it("offers the active company's sites only", async () => {
    context.tenantId = ACTIVE_TENANT_ID;
    openPanel();

    const picker = await sitePicker();
    expect(await within(picker).findByRole("option", { name: "AC-12 - Chantier Les Acacias" })).toBeInTheDocument();
    expect(within(picker).queryByRole("option", { name: /Chantier d'ailleurs/ })).not.toBeInTheDocument();
    expect(filters).toEqual([[["tenant_id", ACTIVE_TENANT_ID], ["is_active", true]]]);
  });

  it("reads no site while the member has no active company", async () => {
    context.tenantId = null;
    openPanel();

    const picker = await sitePicker();
    expect(within(picker).getAllByRole("option")).toHaveLength(1);
    expect(filters).toEqual([]);
  });
});
