import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  });

  it("lets its title take the focus when the dialog moves it there", () => {
    const title = { current: null as HTMLHeadingElement | null };
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Aperçu de l’application" titleRef={title} bodyLabel="Postes du gabarit"><p>Corps</p></TaskDialogContent>
      </Dialog>,
    );
    title.current?.focus();
    expect(screen.getByRole("heading", { name: "Aperçu de l’application" })).toHaveFocus();
  });

  it("scrolls its body as a region of its own, starts there, and keeps the footer's note and actions apart", async () => {
    const onCancel = vi.fn();
    render(
      <Dialog open onOpenChange={() => undefined}>
        <TaskDialogContent title="Envoyer au devis" bodyLabel="Aperçu de l’envoi" footerNoteId="note"
          footerNote="Rien n’est écrit avant votre confirmation." footerAlert={<p role="alert">Réponse perdue.</p>}
          actions={<><Button variant="outline" onClick={onCancel}>Annuler</Button><Button disabled aria-describedby="note">Envoyer</Button></>}>
          <p>Corps</p>
        </TaskDialogContent>
      </Dialog>,
    );
    const body = screen.getByRole("region", { name: "Aperçu de l’envoi" });
    expect(body).toHaveTextContent("Corps");
    await waitFor(() => expect(body).toHaveFocus());
    expect(screen.getByRole("button", { name: "Envoyer" })).toHaveAccessibleDescription("Rien n’est écrit avant votre confirmation.");
    expect(screen.getByRole("alert")).toHaveTextContent("Réponse perdue.");
    fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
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
      <TaskOutcome label="Résultat de l’envoi" figure={{ label: "Postes", value: "3", unit: "partent" }} barLabel="Postes"
        segments={[{ value: 3, tone: "ink", label: "Partent" }, { value: 20, tone: "soft", label: "Restent" }]}
        details={[{ term: "Devis", value: "V1" }, { term: "Statut", value: "Brouillon", mono: false }]} />,
    );
    const outcome = screen.getByRole("region", { name: "Résultat de l’envoi" });
    expect(within(outcome).getByRole("img", { name: "Postes" })).toHaveAccessibleDescription("Partent : 3, Restent : 20");
    expect(within(outcome).getByText("V1")).toBeVisible();
    rerender(
      <TaskOutcome label="Résultat de l’envoi" figure={{ value: "3", unit: "partent" }}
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
