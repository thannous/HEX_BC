import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const { openSurface, openDrive } = vi.hoisted(() => ({ openSurface: vi.fn(), openDrive: vi.fn() }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
}));
vi.mock("@/lib/cockpit/events", () => ({ dispatchCockpitOpenSurface: openSurface }));
vi.mock("./GoogleDriveImport", () => ({ openGoogleDriveImport: openDrive }));

import { AffaireCreatedOnboardingBanner } from "./AffaireCreatedOnboardingBanner";
import { AffaireEmptyDossierStep } from "./AffaireEmptyDossierStep";

describe("an affaire without any piece", () => {
  it("names its first step among the affaire's steps and offers each source", async () => {
    render(<AffaireEmptyDossierStep projectId="project-1" manualEstimateHref="/dashboard/estimates/new?projectId=project-1" />);
    const card = screen.getByRole("region", { name: "Ajoutez le dossier de consultation" });
    expect(within(card).getByText("Étape 1 sur 6 · Dossier")).toBeVisible();
    const steps = within(card).getAllByRole("listitem");
    expect(steps).toHaveLength(6);
    expect(steps[0]).toHaveAttribute("aria-current", "step");
    expect(steps[0]).toHaveTextContent("Dossier");

    await userEvent.click(within(card).getByRole("button", { name: "Sélectionner les fichiers depuis l'ordinateur" }));
    expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({ projectId: "project-1", surfaceId: "intake-upload", triggerFilePicker: true }));
    await userEvent.click(within(card).getByRole("button", { name: "Choisir dans Drive" }));
    expect(openDrive).toHaveBeenCalledWith("project-1");
    expect(within(card).getByRole("link", { name: "Continuer en manuel" })).toHaveAttribute("href", "/dashboard/estimates/new?projectId=project-1");
  });
});

describe("the affaire just created", () => {
  it("numbers the three ways to go on, each with its action, and closes", async () => {
    const handlers = { onDismiss: vi.fn(), onScrollToIntake: vi.fn(), onOpenImportFlow: vi.fn() };
    render(<AffaireCreatedOnboardingBanner {...handlers} manualEstimateHref="/dashboard/estimates/v1/edit?entry=manual" />);
    const ways = screen.getByRole("list", { name: "Comment continuer" });
    const items = within(ways).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[0]).toHaveTextContent("Déposez votre dossier");
    await userEvent.click(within(ways).getByRole("button", { name: "Déposer" }));
    expect(handlers.onScrollToIntake).toHaveBeenCalled();
    expect(within(ways).getByRole("link", { name: "Ouvrir le devis" })).toHaveAttribute("href", "/dashboard/estimates/v1/edit?entry=manual");
    await userEvent.click(within(ways).getByRole("button", { name: "Importer la DPGF" }));
    expect(handlers.onOpenImportFlow).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Fermer" }));
    expect(handlers.onDismiss).toHaveBeenCalled();
  });
});
