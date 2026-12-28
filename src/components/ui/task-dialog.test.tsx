import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type * as React from "react";
import { describe, expect, it, vi } from "vitest";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { OneLine } from "@/components/ui/one-line";
import { TaskDialogContent, TaskOutcome, TaskReason, TaskSection } from "@/components/ui/task-dialog";

// Fictional plans and figures.

describe("TaskDialogContent", () => {
  it("is named by its title, or by the name that tells its object, and shows that object under the title", () => {
    const { rerender } = render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu" meta={<OneLine>plan-fictif-rdc.pdf</OneLine>}>
          <p>Corps</p>
        </TaskDialogContent>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Envoyer au devis" })).toHaveTextContent("plan-fictif-rdc.pdf");
    rerender(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" name="Envoyer le plan « plan-fictif-rdc.pdf » au devis" bodyLabel="Aperçu"
          meta={<OneLine>plan-fictif-rdc.pdf</OneLine>}>
          <p>Corps</p>
        </TaskDialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Envoyer le plan « plan-fictif-rdc.pdf » au devis" });
    expect(within(dialog).getByRole("heading", { name: "Envoyer au devis" })).toBeVisible();
    // The name the frame gives is the one the dialog ends up with: its own aria-labelledby, not the title's.
    const labelledBy = dialog.getAttribute("aria-labelledby");
    expect(labelledBy).not.toBeNull();
    expect(document.getElementById(labelledBy!)).toHaveTextContent("Envoyer le plan « plan-fictif-rdc.pdf » au devis");
  });

  it("is described by its outcome while one is shown, its figure and where it goes, not the choices under them", () => {
    const { rerender } = render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu"><p>Calcul de l&apos;aperçu…</p></TaskDialogContent>
      </Dialog>,
    );
    expect(screen.getByRole("dialog", { name: "Envoyer au devis" })).not.toHaveAttribute("aria-describedby");
    rerender(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu">
          <TaskOutcome label="Résultat de l'envoi" figure={{ label: "Postes", value: "3", unit: "partent" }}
            details={[{ term: "Devis", value: "V1", mono: false }]}>
            <label>Découpage <select defaultValue="ensemble"><option value="ensemble">Ensemble</option></select></label>
          </TaskOutcome>
        </TaskDialogContent>
      </Dialog>,
    );
    const dialog = screen.getByRole("dialog", { name: "Envoyer au devis" });
    expect(dialog).toHaveAccessibleDescription(/^Postes\s*3\s*partent\s*Devis\s*V1$/);
  });

  it("lets its title take the focus when the dialog moves it there", () => {
    const title = { current: null as HTMLHeadingElement | null };
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Aperçu de l'application" titleRef={title} bodyLabel="Postes du gabarit"><p>Corps</p></TaskDialogContent>
      </Dialog>,
    );
    title.current?.focus();
    expect(screen.getByRole("heading", { name: "Aperçu de l'application" })).toHaveFocus();
  });

  it("scrolls its body as a region of its own, starts there, and keeps the footer's note and actions apart", async () => {
    const onCancel = vi.fn();
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu de l'envoi" footerNoteId="note"
          footerReassurance="Rien n'est écrit avant votre confirmation."
          actions={<><Button variant="outline" onClick={onCancel}>Annuler</Button><Button aria-describedby="note">Envoyer</Button></>}>
          <p>Corps</p>
        </TaskDialogContent>
      </Dialog>,
    );
    const body = screen.getByRole("region", { name: "Aperçu de l'envoi" });
    expect(body).toHaveTextContent("Corps");
    await waitFor(() => expect(body).toHaveFocus());
    expect(screen.getByRole("button", { name: "Envoyer" })).toHaveAccessibleDescription("Rien n'est écrit avant votre confirmation.");
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("opens in the first field typed into when its task is to type, past the choices before it", async () => {
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Lever le point" bodyLabel="Décision" opensInField
          actions={<Button>Confirmer</Button>}>
          <label><input type="checkbox" /> Relancer le métré</label>
          <label>Motif <textarea disabled /></label>
          <label>Commentaire <textarea /></label>
        </TaskDialogContent>
      </Dialog>,
    );
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Commentaire" })).toHaveFocus());
  });

  it("opens on its body when asked to start in a field it does not have", async () => {
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu" opensInField actions={<Button>Envoyer</Button>}>
          <label><input type="checkbox" /> Garder les deux</label>
        </TaskDialogContent>
      </Dialog>,
    );
    await waitFor(() => expect(screen.getByRole("region", { name: "Aperçu" })).toHaveFocus());
  });

  it("keeps the reason that holds the confirmation back beside a refusal; only the reassurance gives way to it", () => {
    const frame = (footer: { note?: React.ReactNode; alert?: React.ReactNode }) => (
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu" footerNoteId="why" footerNote={footer.note}
          footerReassurance="Rien n'est écrit avant votre confirmation." footerAlert={footer.alert}
          actions={<Button disabled={!!footer.note} aria-describedby="why">Envoyer</Button>} />
      </Dialog>
    );
    const refusal = <p role="alert">Le devis a changé. Rien n&apos;a été écrit.</p>;
    // A refusal, and the preview read again turns out blocked: both are said, and both describe the confirmation.
    const { rerender } = render(frame({ alert: refusal }));
    expect(screen.queryByText("Rien n'est écrit avant votre confirmation.")).toBeNull();
    expect(screen.getByRole("button", { name: "Envoyer" })).toHaveAccessibleDescription("Le devis a changé. Rien n'a été écrit.");
    rerender(frame({ alert: refusal, note: <TaskReason kind="blocking">Aucune ligne retenue à envoyer.</TaskReason> }));
    expect(screen.getByRole("alert")).toHaveTextContent("Le devis a changé. Rien n'a été écrit.");
    // The reason is said in the footer's live region: a reason that appears after a re-read is announced.
    expect(screen.getByRole("status")).toHaveTextContent("Aucune ligne retenue à envoyer.");
    expect(screen.getByRole("button", { name: "Envoyer" }))
      .toHaveAccessibleDescription("Le devis a changé. Rien n'a été écrit. Aucune ligne retenue à envoyer.");
    rerender(frame({}));
    expect(screen.getByRole("status")).toHaveTextContent("Rien n'est écrit avant votre confirmation.");
  });

  it("sends focus to the action that replaces the focused confirmation, never leaving it lost in the dialog", async () => {
    const frame = (sent: boolean) => (
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu" footerReassurance="Rien n'est écrit avant votre confirmation."
          actions={<><Button variant="outline">Annuler</Button>{sent ? <a href="/devis">Ouvrir le devis</a> : <Button>Envoyer</Button>}</>} />
      </Dialog>
    );
    const { rerender } = render(frame(false));
    const confirm = screen.getByRole("button", { name: "Envoyer" });
    await waitFor(() => expect(screen.getByRole("region", { name: "Aperçu" })).toHaveFocus());
    act(() => confirm.focus());
    rerender(frame(true));
    expect(screen.getByRole("link", { name: "Ouvrir le devis" })).toHaveFocus();
  });

  // The second review: focus that fell from « Annuler » (disabled while a request runs) landed on the confirmation once
  // the actions came back, where an Enter would confirm.
  it("sends focus that falls from « Annuler » to the body, never to the confirmation", async () => {
    const frame = (pending: boolean) => (
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Appliquer un gabarit" bodyLabel="Postes du gabarit"
          actions={<><Button variant="outline" disabled={pending}>Annuler</Button><Button loading={pending}>Confirmer l&apos;application</Button></>}>
          <p>Corps</p>
        </TaskDialogContent>
      </Dialog>
    );
    const { rerender } = render(frame(false));
    const body = screen.getByRole("region", { name: "Postes du gabarit" });
    await waitFor(() => expect(body).toHaveFocus());
    act(() => screen.getByRole("button", { name: "Annuler" }).focus());
    rerender(frame(true));
    expect(body).toHaveFocus();
    rerender(frame(false));
    expect(body).toHaveFocus();
    expect(screen.getByRole("button", { name: "Confirmer l'application" })).not.toHaveFocus();
  });

  it("gives focus back to the confirmation it fell from once the confirmation can take it again", async () => {
    const frame = (pending: boolean) => (
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Appliquer un gabarit" bodyLabel="Postes du gabarit"
          actions={<><Button variant="outline" disabled={pending}>Annuler</Button><Button loading={pending}>Confirmer l&apos;application</Button></>}>
          <p>Corps</p>
        </TaskDialogContent>
      </Dialog>
    );
    const { rerender } = render(frame(false));
    await waitFor(() => expect(screen.getByRole("region", { name: "Postes du gabarit" })).toHaveFocus());
    act(() => screen.getByRole("button", { name: "Confirmer l'application" }).focus());
    rerender(frame(true));
    rerender(frame(false));
    expect(screen.getByRole("button", { name: "Confirmer l'application" })).toHaveFocus();
  });

  it("leaves focus where the member put it when an action is replaced", async () => {
    const frame = (sent: boolean) => (
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu"
          actions={sent ? <a href="/devis">Ouvrir le devis</a> : <Button>Envoyer</Button>}><p>Corps</p></TaskDialogContent>
      </Dialog>
    );
    const { rerender } = render(frame(false));
    const body = screen.getByRole("region", { name: "Aperçu" });
    act(() => screen.getByRole("button", { name: "Envoyer" }).focus());
    act(() => body.focus());
    rerender(frame(true));
    expect(body).toHaveFocus();
  });

  it("says a reason that holds the confirmation back in words, its sign left to the eye", () => {
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu" footerNoteId="why"
          footerNote={<TaskReason kind="blocking">Aucune ligne retenue à envoyer.</TaskReason>}
          actions={<Button disabled aria-describedby="why">Envoyer</Button>} />
      </Dialog>,
    );
    expect(screen.getByText("Aucune ligne retenue à envoyer.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Envoyer" })).toHaveAccessibleDescription("Aucune ligne retenue à envoyer.");
  });
});

describe("TaskOutcome", () => {
  it("reads the figure first, draws the bar only with two parts, and lists where it goes", () => {
    const { rerender } = render(
      <TaskOutcome label="Résultat de l'envoi" figure={{ label: "Postes", value: "3", unit: "partent" }} barLabel="Postes"
        segments={[{ value: 3, tone: "ink", label: "Partent" }, { value: 20, tone: "soft", label: "Restent" }]}
        details={[{ term: "Devis", value: "V1" }, { term: "Statut", value: "Brouillon", mono: false }]} />,
    );
    const outcome = screen.getByRole("region", { name: "Résultat de l'envoi" });
    expect(within(outcome).getByRole("img", { name: "Postes" })).toHaveAccessibleDescription("Partent : 3, Restent : 20");
    expect(within(outcome).getByText("V1")).toBeVisible();
    rerender(
      <TaskOutcome label="Résultat de l'envoi" figure={{ value: "3", unit: "partent" }}
        segments={[{ value: 3, tone: "ink", label: "Partent" }, { value: 0, tone: "soft", label: "Restent" }]} />,
    );
    expect(screen.queryByRole("img")).toBeNull();
  });
});

describe("TaskSection", () => {
  it("is named by its title and shows its count beside it", () => {
    render(<TaskSection id="part" title="Ce qui part" count="3 postes"><p>Lavabo</p></TaskSection>);
    expect(screen.getByRole("region", { name: /Ce qui part/ })).toHaveTextContent("3 postes");
  });
});
