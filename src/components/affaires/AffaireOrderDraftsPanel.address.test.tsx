import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * An affaire opened on #finish-line-orders renders its overview first (the server never sees the hash), with the
 * overview's purchases, then opens the remise section and its own purchases. The overview's panel read the preparation
 * and showed its answer, then gave way to the remise's panel checking again: a failure showed « Indisponible », then
 * « Vérification », then « Indisponible » once more (purchase-readiness, runs 47949175538 and 47950949967). The page
 * now holds the purchases' first read until it has read its address.
 */

const VERSION_ID = "66666666-6666-4666-8666-666666666666";

const { fetchPreparation } = vi.hoisted(() => ({
  fetchPreparation: vi.fn(async (): Promise<never> => {
    throw new Error("Préparation indisponible. Rechargez pour vérifier les lignes.");
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
}));
vi.mock("@/components/feedback/toast-provider", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), show: vi.fn() }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ tenantId: null }),
}));
vi.mock("@/lib/estimates/purchase-order-drafts-client", () => ({
  fetchEstimatePurchaseOrderDraftPreparation: fetchPreparation,
  fetchEstimatePurchaseOrderDraftReceipt: vi.fn(async () => null),
  createEstimatePurchaseOrderDrafts: vi.fn(),
}));

import { AffaireOrderDraftsPanel } from "@/components/affaires/AffaireOrderDraftsPanel";

function panel(addressPending: boolean) {
  return (
    <AffaireOrderDraftsPanel
      projectId="99999999-9999-4999-8999-999999999999"
      currentVersion={{ id: VERSION_ID, status: "accepted", versionNumber: 1 }}
      addressPending={addressPending}
    />
  );
}

describe("affaire order drafts: before the page has read its address", () => {
  afterEach(() => {
    cleanup();
    fetchPreparation.mockClear();
  });

  it("keeps checking without reading, then reads once and shows what it read", async () => {
    const { rerender } = render(panel(true));
    expect(screen.getByText("Vérification des lignes…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Recharger la préparation" })).not.toBeInTheDocument();
    expect(fetchPreparation).not.toHaveBeenCalled();

    rerender(panel(false));
    expect(await screen.findByRole("button", { name: "Recharger la préparation" })).toBeInTheDocument();
    expect(screen.getByText("Indisponible")).toBeInTheDocument();
    expect(fetchPreparation).toHaveBeenCalledTimes(1);
  });
});
