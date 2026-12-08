import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PersonalItemTemplateList } from "./PersonalItemTemplateList";

// Deleting several personal templates from the list. Ways it could mislead: deleting other templates than the ones the
// member saw ticked, calling « tous » a partial selection, claiming a deletion the server refused.
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/app/dashboard/takeoff/gabarits/actions", () => ({ deletePersonalTemplatesAction: vi.fn() }));

import { deletePersonalTemplatesAction } from "@/app/dashboard/takeoff/gabarits/actions";

const TENANT = "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0001";
const templates = [
  { id: "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0011", revision: 2, title: "Chaufferie" },
  { id: "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0012", revision: 1, title: "Sanitaires" },
  { id: "8b3f6d21-0c11-4b37-9d0f-0a6c2a1e0013", revision: 5, title: "Ventilation" },
];

const deleteSelection = () => screen.getByRole("button", { name: /^Supprimer la sélection/ });
const selectAll = () => screen.getByRole("checkbox", { name: "Tout sélectionner" });
const tick = (title: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Sélectionner « ${title} »` }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("deleting several personal templates from the list", () => {
  it("keeps each title a link to its template and offers nothing to delete until a template is ticked", () => {
    render(<PersonalItemTemplateList tenantId={TENANT} templates={templates} />);
    expect(screen.getByRole("link", { name: "Sanitaires" })).toHaveAttribute("href", `/dashboard/takeoff/gabarits?gabarit=${templates[1]!.id}`);
    expect(deleteSelection()).toBeDisabled();
    expect(deleteSelection()).toHaveAccessibleName("Supprimer la sélection");
  });

  it("deletes the ticked templates at the revisions shown once the member confirms, then says what was deleted", async () => {
    vi.mocked(deletePersonalTemplatesAction).mockResolvedValue({ ok: true, data: { deleted: [templates[0]!.id, templates[2]!.id], stale: [] } });
    render(<PersonalItemTemplateList tenantId={TENANT} templates={templates} />);
    tick("Chaufferie");
    tick("Ventilation");
    expect(selectAll()).toHaveAttribute("aria-checked", "mixed");
    expect(selectAll()).toHaveProperty("indeterminate", true);
    fireEvent.click(deleteSelection());
    expect(deleteSelection()).toBeDisabled();

    const confirmation = screen.getByRole("region", { name: "Confirmer la suppression des gabarits" });
    expect(confirmation).toHaveTextContent("Supprimer 2 gabarits personnels ?");
    expect(within(confirmation).getAllByRole("listitem").map(item => item.textContent)).toEqual(["Chaufferie", "Ventilation"]);
    expect(confirmation).toHaveTextContent("Les listes déjà créées dans les affaires conservent leurs postes.");
    expect(deletePersonalTemplatesAction).not.toHaveBeenCalled();

    fireEvent.click(within(confirmation).getByRole("button", { name: "Confirmer la suppression" }));
    expect(await screen.findByRole("status")).toHaveTextContent("2 gabarits supprimés.");
    expect(deletePersonalTemplatesAction).toHaveBeenCalledExactlyOnceWith(TENANT, [
      { id: templates[0]!.id, revision: 2 }, { id: templates[2]!.id, revision: 5 },
    ]);
    expect(router.refresh).toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Confirmer la suppression des gabarits" })).toBeNull();
    expect(screen.getAllByRole("checkbox").every(box => !(box as HTMLInputElement).checked)).toBe(true);
  });

  it("names the whole list when every template is ticked, and in the singular for one", async () => {
    vi.mocked(deletePersonalTemplatesAction).mockResolvedValue({ ok: true, data: { deleted: templates.map(({ id }) => id), stale: [] } });
    const view = render(<PersonalItemTemplateList tenantId={TENANT} templates={templates} />);
    fireEvent.click(selectAll());
    expect(deleteSelection()).toHaveAccessibleName("Supprimer la sélection (3)");
    fireEvent.click(deleteSelection());
    expect(screen.getByRole("region", { name: "Confirmer la suppression des gabarits" }))
      .toHaveTextContent("Supprimer tous vos gabarits personnels (3) ?");
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));
    expect(await screen.findByRole("status")).toHaveTextContent("3 gabarits supprimés.");
    expect(vi.mocked(deletePersonalTemplatesAction).mock.calls[0]![1]).toHaveLength(3);

    view.rerender(<PersonalItemTemplateList tenantId={TENANT} templates={[templates[1]!]} />);
    vi.mocked(deletePersonalTemplatesAction).mockResolvedValue({ ok: true, data: { deleted: [templates[1]!.id], stale: [] } });
    tick("Sanitaires");
    fireEvent.click(deleteSelection());
    expect(screen.getByRole("region", { name: "Confirmer la suppression des gabarits" })).toHaveTextContent("Supprimer 1 gabarit personnel ?");
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("1 gabarit supprimé."));
  });

  it("says which template changed in the meantime and was kept", async () => {
    vi.mocked(deletePersonalTemplatesAction).mockResolvedValue({ ok: true, data: { deleted: [templates[0]!.id], stale: [templates[1]!.id] } });
    render(<PersonalItemTemplateList tenantId={TENANT} templates={templates} />);
    tick("Chaufferie");
    tick("Sanitaires");
    fireEvent.click(deleteSelection());
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "1 gabarit supprimé. « Sanitaires » a été modifié entre-temps : il n’a pas été supprimé.");
    expect(screen.getByRole("status")).not.toHaveTextContent("Rechargez");
  });

  it("shows the server's refusal and an unreachable server without claiming a deletion", async () => {
    vi.mocked(deletePersonalTemplatesAction).mockResolvedValueOnce({ ok: false,
      error: { status: 409, code: "CONFLICT", message: "L’entreprise active a changé. Rechargez la page.", retryable: false } });
    render(<PersonalItemTemplateList tenantId={TENANT} templates={templates} />);
    tick("Chaufferie");
    fireEvent.click(deleteSelection());
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));
    expect(await screen.findByText("L’entreprise active a changé. Rechargez la page.")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();

    vi.mocked(deletePersonalTemplatesAction).mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fireEvent.click(deleteSelection());
    fireEvent.click(screen.getByRole("button", { name: "Confirmer la suppression" }));
    expect(await screen.findByText("Impossible de joindre le serveur. Rechargez vos gabarits pour vérifier la suppression.")).toBeVisible();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps every template and the selection when the member changes their mind", () => {
    render(<PersonalItemTemplateList tenantId={TENANT} templates={templates} />);
    tick("Sanitaires");
    fireEvent.click(deleteSelection());
    fireEvent.click(screen.getByRole("button", { name: "Conserver les gabarits" }));
    expect(screen.queryByRole("region", { name: "Confirmer la suppression des gabarits" })).toBeNull();
    expect(deletePersonalTemplatesAction).not.toHaveBeenCalled();
    expect(screen.getByRole("checkbox", { name: "Sélectionner « Sanitaires »" })).toBeChecked();
    expect(deleteSelection()).toHaveAccessibleName("Supprimer la sélection (1)");
    expect(screen.getAllByRole("link")).toHaveLength(3);
  });

  it("says the list is empty and offers no selection when there is no template", () => {
    render(<PersonalItemTemplateList tenantId={TENANT} templates={[]} />);
    expect(screen.getByText("Vous n’avez pas encore de gabarit personnel.")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
