import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { ReadingLine } from "@/lib/takeoff/reading-progress";
import { TakeoffReadingProgress } from "./TakeoffReadingProgress";

afterEach(cleanup);

const running: ReadingLine = {
  name: "Plan A", state: "running", label: "Contrôle indépendant",
  steps: [{ title: "Identification et mesure IA", state: "done" }, { title: "Contrôle indépendant", state: "current" }],
};
const failure: ReadingLine = {
  name: "Plan A", state: "failed", label: "Lecture interrompue", reason: "Contrôle indépendant incomplet.",
  steps: [{ title: "Identification et mesure IA", state: "done" }, { title: "Contrôle indépendant", state: "stopped" }],
};

it("ouvre le détail à l’échec et propose de reprendre le contrôle sur la mesure enregistrée", () => {
  const view = render(<TakeoffReadingProgress compact projectId="affaire" readings={[running]} />);
  const button = () => screen.getByRole("button", { name: "Détail des étapes" });
  fireEvent.click(button());
  expect(button().getAttribute("aria-expanded")).toBe("false");
  const recovery = { jobId: "lecture", mode: "automatic" as const, calls: 1, total: 2 };
  view.rerender(<TakeoffReadingProgress compact projectId="affaire" readings={[{ ...failure, recovery }]} />);
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("list", { name: "Étapes du plan" }).textContent).toContain("Interrompu · Contrôle indépendant");
  expect(screen.getByText("Contrôle indépendant incomplet.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Reprendre le contrôle" }).getAttribute("href"))
    .toBe("/dashboard/affaires/affaire/takeoff?relirePlan=lecture&reprendre=1");
});

it("annonce la relecture complète en absence de sauvegarde et respecte les droits du lecteur", () => {
  const view = render(<TakeoffReadingProgress projectId="affaire" readings={[{ ...failure, rereadJobId: "lecture" }]} />);
  expect(screen.getByText(/Aucune reprise partielle/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Relire ce plan" }).getAttribute("href"))
    .toBe("/dashboard/affaires/affaire/takeoff?relirePlan=lecture");
  view.rerender(<TakeoffReadingProgress projectId="affaire" readings={[failure]} />);
  expect(screen.queryByRole("link")).toBeNull();
});
