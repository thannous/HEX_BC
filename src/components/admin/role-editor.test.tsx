import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_ROLES } from "@/lib/auth/role-policy";
import { RoleEditor } from "@/app/dashboard/admin/roles/role-editor";

const save = vi.hoisted(() => vi.fn());
vi.mock("@/app/dashboard/admin/roles/actions", () => ({ saveRoles: save }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function openEditor(installed = true) {
  render(<RoleEditor tenantId="atelier" policy={{ roles: DEFAULT_ROLES, revision: 3, installed }} history={[]} />);
  return userEvent.setup();
}

it("keeps a review step and sends a single versioned policy for the selected organisation", async () => {
  save.mockResolvedValue({ error: "Un autre administrateur a modifié ces réglages." });
  const actor = openEditor();
  const field = screen.getByLabelText("Nom du profil Directeur");
  await actor.clear(field);
  await actor.type(field, "Bureau études");
  await actor.click(screen.getByLabelText("Affecter le chiffrage · Bureau études"));
  await actor.click(screen.getByRole("button", { name: "Voir les changements" }));
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByText("Directeur → Bureau études")).toBeVisible();
  await actor.click(screen.getByRole("button", { name: "Confirmer les changements" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  expect(save).toHaveBeenCalledWith("atelier", 3, {
    ...DEFAULT_ROLES, director: { ...DEFAULT_ROLES.director, name: "Bureau études", assign: true },
  });
  expect(await screen.findByRole("alert")).toHaveTextContent("Un autre administrateur");
  expect(field).toHaveValue("Bureau études");
});

it("allows preview and cancellation without persisting when the migration is absent", async () => {
  const actor = openEditor(false);
  await actor.click(screen.getByLabelText("Créer une affaire · Ingénieur"));
  await actor.click(screen.getByRole("button", { name: "Voir les changements" }));
  expect(screen.getByRole("button", { name: "Confirmer les changements" })).toBeDisabled();
  await actor.click(screen.getByRole("button", { name: "Revenir au tableau" }));
  await actor.click(screen.getByRole("button", { name: "Annuler" }));
  expect(screen.getByLabelText("Créer une affaire · Ingénieur")).toBeChecked();
  expect(save).not.toHaveBeenCalled();
});
