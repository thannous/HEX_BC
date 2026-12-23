import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";

import { WorkspaceNotes, type WorkspaceNotesEntry } from "@/components/workspace";

afterEach(cleanup);

const RULES: WorkspaceNotesEntry = { key: "rules", kind: "info", content: "Règles à recalculer." };
const BLOCKER: WorkspaceNotesEntry = { key: "send", kind: "blocker", id: "send-status", content: "Deux lignes à décider avant l’envoi." };
const CONTRIBUTION: WorkspaceNotesEntry = { key: "contribution", kind: "contribution", content: <button type="button">Rouvrir la contribution</button> };
const FAILURE: WorkspaceNotesEntry = { key: "error", kind: "error", content: "Le contexte n’a pas été relu." };

describe("WorkspaceNotes", () => {
  it("shows the most important entry whatever the order given, and opens the others", async () => {
    const user = userEvent.setup({ delay: null });
    render(<WorkspaceNotes notes={[RULES, BLOCKER, false, CONTRIBUTION, FAILURE]} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Le contexte n’a pas été relu.");
    expect(screen.getByText("Règles à recalculer.")).not.toBeVisible();

    const more = screen.getByRole("button", { name: "3 autres points" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(more).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "Rouvrir la contribution" })).toBeVisible();
    expect(screen.getByText("Règles à recalculer.")).toBeVisible();
  });

  it("keeps what an entry holds when a more important one arrives, and still describes its control while folded", () => {
    const { rerender } = render(
      <><button type="button" aria-describedby="send-status">Envoyer</button><WorkspaceNotes notes={[CONTRIBUTION, BLOCKER]} /></>,
    );
    const held = screen.getByRole("button", { name: "Rouvrir la contribution" });
    expect(screen.getByRole("button", { name: "1 autre point" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Envoyer" })).toHaveAccessibleDescription("Deux lignes à décider avant l’envoi.");
    rerender(<><button type="button" aria-describedby="send-status">Envoyer</button><WorkspaceNotes notes={[CONTRIBUTION, BLOCKER, FAILURE]} /></>);
    expect(held).toBeInTheDocument();
    expect(held).not.toBeVisible();
  });

  it("stays mounted with nothing to say, so the next entry is announced", () => {
    const { rerender } = render(<WorkspaceNotes notes={[]} />);
    const status = screen.getByRole("status");
    const alert = screen.getByRole("alert");
    expect(status).toBeEmptyDOMElement();
    expect(alert).toBeEmptyDOMElement();
    rerender(<WorkspaceNotes notes={[BLOCKER]} />);
    expect(status).toHaveTextContent("Deux lignes à décider avant l’envoi.");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    rerender(<WorkspaceNotes notes={[BLOCKER, FAILURE]} />);
    expect(alert).toHaveTextContent("Le contexte n’a pas été relu.");
  });

  it("reads an error once: in the alert, not in the status", () => {
    render(<WorkspaceNotes notes={[RULES, FAILURE]} />);
    expect(screen.getByRole("status")).not.toHaveTextContent("Le contexte n’a pas été relu.");
    expect(screen.getByRole("alert")).not.toContainElement(screen.getByRole("status", { hidden: true }));
    expect(screen.getByRole("status")).not.toContainElement(screen.getByRole("alert"));
  });
});
