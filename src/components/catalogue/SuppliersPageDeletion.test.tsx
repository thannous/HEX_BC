import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #620: the usage count is the active company's orders, but the server archives instead of deleting when the
 * supplier is still referenced elsewhere (an order of another company, a price, an article's reference). Failure
 * modes: the question promises a permanent deletion the server may not make, or the page stays silent about what
 * the server did.
 */

const SUPPLIER = {
  id: "f2f2f2f2-f2f2-4f2f-8f2f-f2f2f2f2f2f2",
  created_at: "2026-11-01T08:00:00.000Z",
  name: "Comptoir Bêta",
  address: null, city: null, postal_code: null, country: null, email: null, phone: null, contact_name: null,
  siret: null, vat_number: null, payment_terms: null, is_active: true, created_by: null,
};

const { confirm } = vi.hoisted(() => ({ confirm: vi.fn() }));
vi.mock("@/components/feedback/confirm-provider", () => ({ useConfirm: () => confirm }));

import SuppliersPage from "@/app/dashboard/suppliers/page";

function serve(linkedOrdersCount: number, mode: "deleted" | "archived") {
  const deletions: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) });
    if (url === "/api/suppliers" && !init?.method) {
      return answer({ items: [SUPPLIER], access: { user_id: "u", can_add: true, can_edit_shared: true } });
    }
    if (url === `/api/suppliers?view=usage&id=${SUPPLIER.id}`) return answer({ linked_orders_count: linkedOrdersCount });
    if (url === "/api/suppliers" && init?.method === "POST") {
      deletions.push(JSON.parse(String(init.body)));
      return answer({ id: SUPPLIER.id, mode });
    }
    throw new Error(`Appel inattendu : ${url}`);
  }));
  return deletions;
}

async function deleteSupplier() {
  const user = userEvent.setup();
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SuppliersPage />
    </SWRConfig>,
  );
  const [button] = await screen.findAllByRole("button", { name: "Supprimer Comptoir Bêta" });
  await user.click(button!);
}

describe("supplier deletion", () => {
  beforeEach(() => confirm.mockReset().mockResolvedValue(true));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("does not promise a deletion the server may turn into an archive, and says it archived", async () => {
    const deletions = serve(0, "archived");
    await deleteSupplier();

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: "Supprimer « Comptoir Bêta » ?",
      description: expect.stringMatching(/^Aucun des bons de commande que vous pouvez consulter ne cite ce fournisseur\..*ou archivé et retiré de la liste active s’il est encore référencé ailleurs/u),
    })));
    expect(await screen.findByText(
      "« Comptoir Bêta » a été archivé et retiré de la liste active : il est encore référencé ailleurs, rien n’a été supprimé.",
    )).toBeInTheDocument();
    expect(screen.queryByText(/a été supprimé du référentiel/)).not.toBeInTheDocument();
    expect(deletions).toEqual([{ action: "delete", id: SUPPLIER.id }]);
  });

  it("says it deleted when the server deleted", async () => {
    serve(0, "deleted");
    await deleteSupplier();

    expect(await screen.findByText("« Comptoir Bêta » a été supprimé du référentiel.")).toBeInTheDocument();
  });

  it("asks to archive a supplier with orders, and says it archived", async () => {
    serve(2, "archived");
    await deleteSupplier();

    await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: "Archiver « Comptoir Bêta » ?",
      description: "Ce fournisseur est cité dans 2 bons de commande que vous pouvez consulter. Il sera archivé et retiré de la liste active ; ses bons de commande sont conservés.",
      confirmLabel: "Archiver",
    })));
    expect(await screen.findByText("« Comptoir Bêta » a été archivé et retiré de la liste active.")).toBeInTheDocument();
  });

  it("sends nothing when the question is declined", async () => {
    confirm.mockResolvedValue(false);
    const deletions = serve(0, "deleted");
    await deleteSupplier();

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    // The page resumes on the same answer before this test does: a deletion would be requested (synchronously, at the
    // fetch call) by the time this await returns.
    await confirm.mock.results[0]!.value;
    expect(deletions).toEqual([]);
    expect(screen.queryByText(/a été (supprimé|archivé)/)).not.toBeInTheDocument();
  });
});
