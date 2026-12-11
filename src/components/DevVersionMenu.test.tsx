import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { DevVersionMenu } from "./DevVersionMenu";

describe("the development version badge", () => {
  it("says the running version and lists the news when pressed", async () => {
    render(<DevVersionMenu version={{ branch: "main", changes: [
      { commit: "5184fdf", committedAt: "2026-12-09T22:10:00+01:00", subject: "Métré : envoyer les liaisons verticales au devis" },
      { commit: "02c5c12", committedAt: "2026-12-09T21:00:00+01:00", subject: "Base partagée : reçu du poste manuel" },
    ], build: "dev" }} />);
    const badge = screen.getByRole("button", { name: /Version de développement 5184fdf, branche main/u });
    expect(badge).toHaveTextContent("DEVmain · 5184fdf · 09/12 22:10");

    await userEvent.click(badge);
    expect(await screen.findByRole("dialog", { name: "Nouveautés" })).toBeVisible();
    expect(screen.getByText("Métré : envoyer les liaisons verticales au devis")).toBeVisible();
    expect(screen.getByText("Base partagée : reçu du poste manuel")).toBeVisible();
  });

  it("tags the serve:local build LOCAL", () => {
    render(<DevVersionMenu version={{ branch: "main", build: "local", changes: [
      { commit: "5184fdf", committedAt: "2026-12-09T22:10:00+01:00", subject: "Métré : envoyer les liaisons verticales au devis" },
    ] }} />);
    expect(screen.getByRole("button", { name: /Version locale 5184fdf, branche main/u })).toHaveTextContent("LOCALmain · 5184fdf · 09/12 22:10");
  });
});
