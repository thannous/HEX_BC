import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

import ProfilePage from "@/app/dashboard/profile/ProfilePageClient";

const profile = { id: "profile-1", role: "buyer", full_name: "Prénom Nom", job_title: "Études", tenant_id: "org-1", tenant_role: "admin" };
const saveProfile = vi.fn();
const writes = vi.hoisted(() => ({ open: vi.fn(), from: vi.fn(), update: vi.fn(), eq: vi.fn(), select: vi.fn(), maybeSingle: vi.fn() }));

vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ userEmail: "profil@example.test", profile, setProfile: saveProfile }),
}));
vi.mock("@/lib/supabase/client", () => ({ createSupabaseBrowserClient: writes.open }));
vi.mock("@/components/ai/AiAccessCard", () => ({ AiAccessCard: () => null }));
vi.mock("@/components/affaires/GoogleDriveConnectionCard", () => ({ GoogleDriveConnectionCard: () => null }));
vi.mock("@/components/ai/DecisionsCapabilityCard", () => ({ DecisionsCapabilityCard: () => null }));
vi.mock("@/components/material-requests/ConsultationTemplateSettings", () => ({ ConsultationTemplateSettings: () => null }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it("keeps the unsaved form and existing shortcuts usable after an export error", async () => {
  const user = userEvent.setup();
  const fetch = vi.fn().mockRejectedValue(new Error("offline"));
  vi.stubGlobal("fetch", fetch);
  render(<ProfilePage takeoffEnabled><p>Coefficients personnels</p></ProfilePage>);
  const field = await screen.findByRole("textbox", { name: "Fonction" });
  await user.type(field, " et méthodes");
  await user.click(screen.getByRole("button", { name: "Personnaliser Devis et affaires" }));
  await user.click(screen.getByRole("checkbox", { name: "Devis détaillés" }));
  await user.click(screen.getByRole("button", { name: "Confirmer" }));
  expect(fetch).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Télécharger le ZIP" }));
  expect(await screen.findByText(/Impossible de récupérer les fichiers/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Réduire le bloc d’export" }));
  expect(field).toHaveValue("Études et méthodes");
  expect(screen.getByRole("button", { name: "Enregistrer" })).toBeEnabled();
  expect(screen.getByRole("link", { name: "Mes gabarits de postes" })).toHaveAttribute("href", "/dashboard/takeoff/gabarits");
  expect(screen.getByRole("link", { name: "Gérer les membres" })).toHaveAttribute("href", "/dashboard/memberships");
  expect(screen.getByRole("link", { name: "Gérer les CGV" })).toHaveAttribute("href", "/dashboard/profile/cgv");
  expect(screen.getByText("Coefficients personnels")).toBeVisible();
  expect(writes.open).not.toHaveBeenCalled();
  expect(saveProfile).not.toHaveBeenCalled();
});

it("reads the profile without starting the browser client and preserves the form when saving fails", async () => {
  const user = userEvent.setup();
  const getSession = vi.fn().mockResolvedValue({ data: { session: { user: { id: profile.id } } }, error: null });
  writes.open.mockReturnValue({ from: writes.from, auth: { getSession } });
  writes.from.mockReturnValue({ update: writes.update });
  writes.update.mockReturnValue({ eq: writes.eq });
  writes.eq.mockReturnValue({ select: writes.select });
  writes.select.mockReturnValue({ maybeSingle: writes.maybeSingle });
  writes.maybeSingle
    .mockResolvedValueOnce({ error: { message: "Profil refusé." } })
    .mockResolvedValueOnce({ data: null, error: null })
    .mockResolvedValueOnce({ data: { id: profile.id }, error: null });

  render(<ProfilePage />);
  expect(screen.getByText("Chargement du profil…").closest(".min-h-svh")).toBeInTheDocument();
  const name = await screen.findByRole("textbox", { name: /Nom complet/ });
  await user.clear(name);
  await user.type(name, "  Camille Martin  ");
  expect(writes.open).not.toHaveBeenCalled();
  writes.open.mockImplementationOnce(() => { throw new Error("module unavailable"); });
  const button = screen.getByRole("button", { name: "Enregistrer" });
  await user.click(button);
  expect(await screen.findByText(/Impossible de confirmer l'enregistrement/)).toBeVisible();
  expect(name).toHaveValue("  Camille Martin  ");
  const preview = screen.getByRole("button", { name: "Aperçu sur les bons de commande" });
  expect(preview).toHaveAttribute("aria-expanded", "false");
  await user.click(preview);
  expect(preview).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("region", { name: "Aperçu sur les bons de commande" })).toHaveTextContent("Camille Martin");
  await user.click(preview);
  expect(writes.eq).not.toHaveBeenCalled();
  expect(saveProfile).not.toHaveBeenCalled();

  getSession.mockResolvedValueOnce({ data: { session: { user: { id: "another-profile" } } }, error: null });
  await user.click(button);
  expect(await screen.findByText(/Votre session a changé/)).toBeVisible();
  expect(writes.update).not.toHaveBeenCalled();
  expect(saveProfile).not.toHaveBeenCalled();

  await user.click(button);
  expect(await screen.findByText("Profil refusé.")).toBeVisible();
  expect(saveProfile).not.toHaveBeenCalled();

  await user.click(button);
  expect(await screen.findByText(/Le profil n'a pas été modifié/)).toBeVisible();
  expect(name).toHaveValue("  Camille Martin  ");
  expect(saveProfile).not.toHaveBeenCalled();

  await user.click(button);
  expect(await screen.findByText("Profil mis à jour.")).toBeVisible();
  expect(writes.from).toHaveBeenLastCalledWith("profiles");
  expect(writes.update).toHaveBeenLastCalledWith({
    full_name: "Camille Martin", phone: null, job_title: "Études", work_email: "profil@example.test",
  });
  expect(writes.eq.mock.calls).toEqual(Array(3).fill(["id", profile.id]));
  expect(writes.select.mock.calls).toEqual(Array(3).fill(["id"]));
  expect(saveProfile).toHaveBeenCalledOnce();
});
