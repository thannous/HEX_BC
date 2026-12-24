import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { StepsBar } from "@/components/ui/steps-bar";

afterEach(cleanup);

describe("StepsBar", () => {
  it("reads every step, the current one marked, and says « terminée » only of a step given as done", () => {
    render(<StepsBar label="Étapes de l’import" steps={[
      { id: "file", title: "Fichier", state: "done" },
      { id: "columns", title: "Colonnes", state: "upcoming" },
      { id: "check", title: "Contrôle", state: "current" },
    ]} />);
    const steps = within(screen.getByRole("list", { name: "Étapes de l’import" })).getAllByRole("listitem");
    expect(steps[0]).toHaveTextContent(/1\.\s*Fichier\s*\(terminée\)/);
    expect(steps[1]).not.toHaveTextContent("terminée");
    expect(steps[2]).toHaveAttribute("aria-current", "step");
  });

  it("is a navigation when its steps lead somewhere", () => {
    render(<StepsBar label="Étapes du DPGF" steps={[
      { id: "import", title: "Import", state: "upcoming", href: "/dashboard/imports" },
      { id: "match", title: "Correspondances", state: "current", href: "/dashboard/mappings" },
    ]} />);
    const links = within(screen.getByRole("navigation", { name: "Étapes du DPGF" })).getAllByRole("link");
    expect(links[0]).toHaveAttribute("href", "/dashboard/imports");
    expect(links[1]).toHaveAttribute("aria-current", "step");
  });
});
