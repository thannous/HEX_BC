import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/takeoff/manual-poste-client", () => ({ readManualPosteRemoval: vi.fn(), removeManualPoste: vi.fn() }));

import { RemoveManualPoste } from "@/components/takeoff/item-detail/RemoveManualPoste";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { readManualPosteRemoval, removeManualPoste } from "@/lib/takeoff/manual-poste-client";

// « Supprimer ce poste »: the confirmation reads what goes with the poste (or why it stays) and sends what it showed.
// Fictional identifiers.

const PROJECT = "7c1e0000-0000-4000-8000-000000000020";
const ITEM = "33333333-3333-4333-8333-333333333333";

const preview = (values: Record<string, unknown> = {}) => ({
  item_id: ITEM, label: "Siphon de sol (fictif)", list_revision: 4, traces: 2, marks: 3, refusal: null, reason: null, ...values });

function mount() {
  const onRemoved = vi.fn();
  render(<RemoveManualPoste projectId={PROJECT} itemId={ITEM} label="Siphon de sol (fictif)" onRemoved={onRemoved} />);
  return onRemoved;
}

beforeEach(() => {
  vi.mocked(readManualPosteRemoval).mockReset();
  vi.mocked(removeManualPoste).mockReset();
});

describe("RemoveManualPoste", () => {
  it("counts the tracés and marks that go with the poste and removes it as confirmed", async () => {
    const user = userEvent.setup();
    let answer: (value: ReturnType<typeof preview>) => void = () => {};
    vi.mocked(readManualPosteRemoval).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    vi.mocked(removeManualPoste).mockResolvedValueOnce({ item_id: ITEM, list_revision: 5, traces: 2, marks: 3, replayed: false });
    const onRemoved = mount();

    await user.click(screen.getByRole("button", { name: "Supprimer ce poste" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Supprimer ce poste ?" });
    expect(dialog).toHaveTextContent("« Siphon de sol (fictif) » sera retiré de la liste des postes.");
    // One live region, there from the check on, announces the count; the dialog's description reads it.
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Vérification du poste…");
    answer(preview());
    await waitFor(() => expect(status).toHaveTextContent("2 tracés et 3 repères seront retirés."));
    expect(screen.getByRole("status")).toBe(status);
    expect(dialog).toHaveAccessibleDescription(expect.stringContaining("2 tracés et 3 repères seront retirés."));
    expect(readManualPosteRemoval).toHaveBeenCalledWith(PROJECT, ITEM);

    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    await waitFor(() => expect(onRemoved).toHaveBeenCalledWith({ itemId: ITEM, label: "Siphon de sol (fictif)" }));
    expect(removeManualPoste).toHaveBeenCalledWith(PROJECT, ITEM, { intent_key: expect.stringMatching(/^[0-9a-f-]{36}$/),
      expected_revision: 4, traces: 2, marks: 3 });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("says why a poste with a retained quantity stays, and offers no removal", async () => {
    const user = userEvent.setup();
    vi.mocked(readManualPosteRemoval).mockResolvedValueOnce(preview({ refusal: "TAKEOFF_POSTE_REMOVAL_RETAINED",
      reason: "Retirez d’abord la quantité retenue." }));
    const onRemoved = mount();

    await user.click(screen.getByRole("button", { name: "Supprimer ce poste" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Retirez d’abord la quantité retenue.");
    expect(screen.getByRole("button", { name: "Supprimer" })).toBeDisabled();
    expect(screen.queryByText(/seront retirés/)).toBeNull();
    expect(removeManualPoste).not.toHaveBeenCalled();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  it("keeps its intention key across a lost answer and reads again what changed after a refusal", async () => {
    const user = userEvent.setup();
    vi.mocked(readManualPosteRemoval).mockResolvedValueOnce(preview({ traces: 0, marks: 0 }))
      .mockResolvedValueOnce(preview({ traces: 1, marks: 0 }));
    vi.mocked(removeManualPoste)
      .mockRejectedValueOnce(new TakeoffApiError("La réponse du serveur n’est pas arrivée.", 0, null, null))
      .mockRejectedValueOnce(new TakeoffApiError("Les tracés ou les repères du poste ont changé : vérifiez de nouveau ce qui sera retiré.",
        409, null, "TAKEOFF_POSTE_REMOVAL_CHANGED"));
    const onRemoved = mount();

    await user.click(screen.getByRole("button", { name: "Supprimer ce poste" }));
    expect(await screen.findByText("Aucun tracé ni repère n’est rattaché à ce poste.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Supprimer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("La réponse du serveur n’est pas arrivée.");
    await user.click(screen.getByRole("button", { name: "Supprimer" }));

    expect(await screen.findByText("1 tracé sera retiré.")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("ont changé");
    const [first, second] = vi.mocked(removeManualPoste).mock.calls.map(([, , request]) => request.intent_key);
    expect(second).toBe(first);
    expect(readManualPosteRemoval).toHaveBeenCalledTimes(2);
    expect(onRemoved).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toBeVisible();
  });
});
