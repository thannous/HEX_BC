import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ProductFormModal, type ProductPayload, type ProductRecord } from "@/components/products/ProductFormModal";

/**
 * Kits, lot 0: the article carries its laying values (hours per unit, labour role, K FO, K MO), which an ouvrage line
 * linked to it copies. Failure modes: the form does not show them, loses them on a save, invents one that was left
 * empty (0 h, a K of 1), cannot clear one, sends a negative or unreadable value, or drops a role it does not list.
 */

const MONTEUR = "55555555-5555-4555-8555-555555555551";
const ROLES = [
  { id: MONTEUR, name: "Monteur", hourly_rate_cents: 5200 },
  { id: "55555555-5555-4555-8555-555555555552", name: "Soudeur", hourly_rate_cents: 5800 },
];

const ARTICLE: ProductRecord = {
  id: "66666666-6666-4666-8666-666666666666",
  created_at: "2026-12-01T09:00:00.000Z",
  reference: "COU-DN20",
  designation: "Coude fictif DN20",
  unit: "u",
  unit_price_cents: 420,
  is_active: true,
  catalogue_status: "validated",
  labor_hours_per_unit: 0.0125,
  labor_role_id: MONTEUR,
  default_k_fo: 1.1,
  default_k_mo: null,
};

function renderForm(product: ProductRecord | null) {
  const onSubmit = vi.fn<(payload: ProductPayload) => Promise<void>>().mockResolvedValue(undefined);
  render(
    <ProductFormModal
      open
      product={product}
      isSaving={false}
      error={null}
      laborRoles={ROLES}
      onOpenChange={vi.fn()}
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit };
}

async function submitted(onSubmit: ReturnType<typeof renderForm>["onSubmit"]) {
  await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  return onSubmit.mock.calls[0][0];
}

describe("ProductFormModal — laying values", () => {
  beforeEach(() => {
    // The sections of an existing article (suppliers, packagings, usual names) read their own lists: none here.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: false, error: { code: "NOT_FOUND", message: "Introuvable." } }), {
      status: 404, headers: { "Content-Type": "application/json" },
    })));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("creates an article with its laying values, typed with a decimal comma", async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderForm(null);

    await user.type(screen.getByLabelText("Désignation *"), "Coude");
    await user.type(screen.getByLabelText("Temps de pose (h par unité)"), "0,0125");
    await user.selectOptions(screen.getByLabelText("Rôle de main-d’œuvre"), MONTEUR);
    await user.type(screen.getByLabelText("K FO"), "1,1");
    await user.type(screen.getByLabelText("K MO"), "1,2");
    await user.click(screen.getByRole("button", { name: "Ajouter le produit" }));

    expect(await submitted(onSubmit)).toMatchObject({
      labor_hours_per_unit: 0.0125, labor_role_id: MONTEUR, default_k_fo: 1.1, default_k_mo: 1.2,
    });
  });

  it("sends no laying value a creation leaves empty", async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderForm(null);

    await user.type(screen.getByLabelText("Désignation *"), "Coude");
    await user.click(screen.getByRole("button", { name: "Ajouter le produit" }));

    const payload = await submitted(onSubmit);
    for (const key of ["labor_hours_per_unit", "labor_role_id", "default_k_fo", "default_k_mo"]) {
      expect(payload).not.toHaveProperty(key);
    }
  });

  it("shows the article's values, keeps them on a save and clears the one emptied", async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderForm(ARTICLE);

    expect(screen.getByLabelText("Temps de pose (h par unité)")).toHaveValue("0,0125");
    expect(screen.getByLabelText("Rôle de main-d’œuvre")).toHaveValue(MONTEUR);
    expect(screen.getByLabelText("K FO")).toHaveValue("1,1");
    expect(screen.getByLabelText("K MO")).toHaveValue("");

    await user.clear(screen.getByLabelText("Temps de pose (h par unité)"));
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await submitted(onSubmit)).toMatchObject({
      labor_hours_per_unit: null, labor_role_id: MONTEUR, default_k_fo: 1.1, default_k_mo: null,
    });
  });

  it("keeps a role it does not list instead of dropping it", async () => {
    const user = userEvent.setup({ delay: null });
    const other = "55555555-5555-4555-8555-555555555559";
    const { onSubmit } = renderForm({ ...ARTICLE, labor_role_id: other });

    expect(screen.getByLabelText("Rôle de main-d’œuvre")).toHaveValue(other);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await submitted(onSubmit)).toMatchObject({ labor_role_id: other });
  });

  it.each([
    ["Temps de pose (h par unité)", "-1", "Le temps de pose doit être un nombre positif ou nul."],
    ["K FO", "beaucoup", "Le K FO doit être un nombre positif ou nul."],
    ["K MO", "-0,5", "Le K MO doit être un nombre positif ou nul."],
  ])("refuses %s « %s » in words, before any save", async (label, value, message) => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderForm(ARTICLE);

    await user.clear(screen.getByLabelText(label));
    await user.type(screen.getByLabelText(label), value);
    await user.click(screen.getByRole("button", { name: "Enregistrer" }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
