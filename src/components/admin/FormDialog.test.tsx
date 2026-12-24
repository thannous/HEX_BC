import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FormDialog } from "@/components/admin/FormDialog";

/**
 * Failure modes guarded here (a form of the administration opened from a button):
 *  1. what was typed is thrown away by Escape, « Annuler » or the cross without a question;
 *  2. an untouched form asks a question for nothing;
 *  3. a refused write closes the form, or does not say why;
 *  4. the focus does not start in the first field, or does not come back to the button.
 */

function Harness({ error, onSubmit = vi.fn() }: { error?: string; onSubmit?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Nouveau taux</button>
      <FormDialog open={open} onClose={() => setOpen(false)} title="Nouveau taux" submitLabel="Créer" pending={false} error={error}
        onSubmit={(event) => { event.preventDefault(); onSubmit(); }}>
        <label>Taux <input type="text" defaultValue="1" /></label>
      </FormDialog>
    </>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("FormDialog", () => {
  it("starts in its first field, closes freely while untouched, and gives the focus back (2, 4)", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm");
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Nouveau taux" }));
    await vi.waitFor(() => expect(screen.getByLabelText("Taux")).toHaveFocus());
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(confirm).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Nouveau taux" })).toHaveFocus());
  });

  it("asks before throwing away what was typed, however it is left (1)", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Nouveau taux" }));
    const dialog = await screen.findByRole("dialog", { name: "Nouveau taux" });
    await user.type(screen.getByLabelText("Taux"), ",2");
    await user.keyboard("{Escape}");
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Fermer" }));
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(dialog).toBeInTheDocument();
    expect(screen.getByLabelText("Taux")).toHaveValue("1,2");
    confirm.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Annuler" }));
    await vi.waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("submits, and stays open with the reason of a refusal (3)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness error="Le taux doit être un nombre positif." onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Nouveau taux" }));
    await user.click(await screen.findByRole("button", { name: "Créer" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(screen.getByRole("alert")).toHaveTextContent("Le taux doit être un nombre positif.");
    expect(screen.getByRole("dialog", { name: "Nouveau taux" })).toBeVisible();
  });
});
