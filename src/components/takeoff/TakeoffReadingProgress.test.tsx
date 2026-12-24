import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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

it("explique l’échec avant le détail et propose de reprendre le contrôle sur la mesure enregistrée", () => {
  const view = render(<TakeoffReadingProgress compact projectId="affaire" readings={[running]} />);
  const button = () => screen.getByRole("button", { name: "Détail des étapes" });
  fireEvent.click(button());
  expect(button().getAttribute("aria-expanded")).toBe("false");
  const recovery = { jobId: "lecture", mode: "automatic" as const, calls: 1, total: 2 };
  view.rerender(<TakeoffReadingProgress compact projectId="affaire" readings={[{ ...failure, recovery }]} />);
  expect(button().getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("Mesure conservée")).toBeVisible();
  expect(screen.getByText("Contrôle indépendant interrompu")).toBeVisible();
  fireEvent.click(button());
  expect(button().getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("list", { name: "Étapes du plan" }).textContent).toContain("Interrompu · Contrôle indépendant");
  expect(screen.getByText("Contrôle indépendant incomplet.")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Reprendre le contrôle" }).getAttribute("href"))
    .toBe("/dashboard/affaires/affaire/takeoff?relirePlan=lecture&reprendre=1");
});

it("lie la cause, la quantité provisoire et la reprise au seul plan concerné, en laissant les autres à la revue", () => {
  const recovery = { jobId: "lecture", mode: "automatic" as const, calls: 1, total: 2 };
  const resume = vi.fn();
  const stop = { job: "lecture", name: failure.name, page: 5, reason: "Ouvrage absent du contrôle",
    work: "Canalisation PVC", measurement: { quantity: 12, unit: "m" }, canResume: true };
  render(<TakeoffReadingProgress compact projectId="affaire" readings={[
    { ...failure, issue: "control", recovery },
    { name: "Plan B", state: "review", label: "Prêt à revoir", reviewHref: "/dashboard/affaires/b" },
  ]} controls={[{ ...stop, job: "autre", work: "Autre ouvrage" }, stop]} onResume={resume} />);
  expect(screen.getByText("Canalisation PVC")).toBeVisible();
  expect(screen.getByText(/Page 5/)).toBeVisible();
  expect(screen.getByText("Mesure conservée · 12 m")).toBeVisible();
  expect(screen.queryByText("Autre ouvrage")).toBeNull();
  expect(screen.getByRole("link", { name: "Vérifier les quantités" })).toHaveAttribute("href", "/dashboard/affaires/b");
  fireEvent.click(screen.getByRole("button", { name: "Reprendre le contrôle" }));
  expect(resume).toHaveBeenCalledWith(recovery);
});

it("laisse les autres plans finir et propose la reprise dès que la demande est terminée", () => {
  const recovery = { jobId: "lecture", mode: "automatic" as const, calls: 1, total: 2 };
  const resume = vi.fn();
  const view = render(<TakeoffReadingProgress compact readings={[{ ...failure, recovery }, { ...running, name: "Plan B" }]} onResume={resume} />);
  expect(screen.getByText(/Les autres plans continuent/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Reprendre le contrôle" })).toBeNull();
  view.rerender(<TakeoffReadingProgress compact readings={[{ ...failure, recovery },
    { name: "Plan B", state: "review", label: "Prêt à revoir" }]} onResume={resume} />);
  expect(screen.getByRole("button", { name: "Reprendre le contrôle" })).toBeEnabled();
  expect(resume).not.toHaveBeenCalled();
});

it.each(["access", "uncertain", "document", "changed", "unavailable"] as const)(
  "ne propose aucun nouvel appel au stade %s", issue => {
    const recovery = { jobId: "lecture", mode: "automatic" as const, calls: 1, total: 2 };
    render(<TakeoffReadingProgress compact projectId="affaire" readings={[{ ...failure, recovery, issue }]}
      onResume={vi.fn()} activityHref="/dashboard/affaires/affaire/takeoff" />);
    expect(screen.queryByText(/Reprendre le contrôle|Relire ce plan/)).toBeNull();
    expect(screen.getByRole("link").getAttribute("href")).not.toContain("relirePlan");
  });

it("annonce la relecture complète en absence de sauvegarde et respecte les droits du lecteur", () => {
  const view = render(<TakeoffReadingProgress projectId="affaire" readings={[{ ...failure, rereadJobId: "lecture" }]} />);
  expect(screen.getByText(/recommencera au début de ce plan/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "Relire ce plan" }).getAttribute("href"))
    .toBe("/dashboard/affaires/affaire/takeoff?relirePlan=lecture");
  view.rerender(<TakeoffReadingProgress projectId="affaire" readings={[failure]} />);
  expect(screen.queryByRole("link")).toBeNull();
});
