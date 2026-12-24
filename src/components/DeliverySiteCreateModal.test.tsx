import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Failure mode: a code projet already taken is reported in the database's English, or as held by an active or an
 * archived chantier, which this window has not read.
 */

vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    from: () => ({ insert: () => ({ select: () => ({ single: async () => ({
      data: null,
      error: { code: "23505", message: 'duplicate key value violates unique constraint "delivery_sites_tenant_project_code_key"' },
    }) }) }) }),
  }),
}));

import { DeliverySiteCreateModal } from "@/components/DeliverySiteCreateModal";

describe("new chantier from an order", () => {
  afterEach(cleanup);

  it("says in French that the code projet is taken, without claiming by which chantier", async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const onClose = vi.fn();
    render(<DeliverySiteCreateModal open onClose={onClose} onCreated={onCreated} />);

    await user.type(await screen.findByLabelText(/^Nom du chantier/), "Nouveau chantier");
    await user.type(screen.getByLabelText("Code projet"), "EL-02");
    await user.click(screen.getByRole("button", { name: /^(Ajouter|Créer|Enregistrer)/ }));

    expect(await screen.findByText("Le code projet « EL-02 » est déjà utilisé par un autre chantier, actif ou archivé.")).toBeInTheDocument();
    expect(screen.queryByText(/duplicate key/)).not.toBeInTheDocument();
    expect(onCreated).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});
