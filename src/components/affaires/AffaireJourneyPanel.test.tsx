import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { AffaireRegisterSummary } from "@/lib/affaires/register";

vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
}));
vi.mock("@/app/dashboard/_actions/direction", () => ({ updateDirectionAlertStatusAction: vi.fn() }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./AffaireFinishLineActions", () => ({ AffaireFinishLineActions: () => null }));
vi.mock("./AffaireOrderDraftsPanel", () => ({ AffaireOrderDraftsPanel: () => null }));

import { AffairePilotagePanel } from "./AffaireJourneyPanel";

const PROJECT = "5d0c8a51-3f2e-4b7a-9c6d-1e2f3a4b5c6d";
const REGISTER = {
  openQuestionsCount: 2, criticalOpenCount: 1, nonCriticalOpenCount: 1, clarifyWithClientCount: 0,
  openAssumptionCount: 1, openMissingPieceCount: 0,
} as AffaireRegisterSummary;
const ALERT: DirectionSyntheticAlert = {
  alertKey: "alert-1", projectId: PROJECT, projectName: "Résidence fictive", versionId: "version-1", jobId: "job-1",
  latestJobId: null, level: "warning", label: "Quantités hors tendance", reasons: ["Écart de 30 % sur les gaines."],
  status: "to_process", alertIds: ["a-1"], lotLabels: [],
};

function show(overrides: Partial<React.ComponentProps<typeof AffairePilotagePanel>> = {}) {
  return render(<AffairePilotagePanel
    projectId={PROJECT} projectName="Résidence fictive"
    intakeWorkspace={{ documents: [], missingPieces: [], briefDraft: null } as never}
    dpgfSource={null} plansSummary={null} approvalSummary={null} registerSummary={null}
    currentVersion={{ id: "version-1", status: "draft", versionNumber: 1 }} lineCount={0}
    onOpenDocuments={() => undefined}
    studyContent={<p>Bases du devis</p>}
    {...overrides}
  />);
}

describe("the affaire's pilotage", () => {
  it("opens the current stage with its one action, and one other stage at a time", async () => {
    show();
    const pilotage = screen.getByRole("region", { name: "Pilotage de l'affaire" });
    expect(within(pilotage).getByText("Étape 1 sur 3")).toBeVisible();
    const cadrage = within(pilotage).getByRole("button", { name: "1. Cadrage" });
    expect(cadrage).toHaveAttribute("aria-expanded", "true");
    expect(within(pilotage).getByRole("heading", { name: "Documents de l'affaire", level: 3 })).toBeVisible();
    expect(within(pilotage).getByRole("button", { name: "Ouvrir les documents" })).toBeVisible();
    // A stage still ahead cannot be opened before its turn.
    expect(within(pilotage).getByRole("button", { name: "3. Remise" })).toBeDisabled();

    await userEvent.click(within(pilotage).getByRole("button", { name: "2. Étude" }));
    expect(cadrage).toHaveAttribute("aria-expanded", "false");
    expect(within(pilotage).queryByRole("button", { name: "Ouvrir les documents" })).toBeNull();
    expect(within(pilotage).getByRole("link", { name: "Reprendre le devis" })).toHaveAttribute("href", "/dashboard/estimates/version-1/edit");
    await userEvent.click(within(pilotage).getByText("Choisir la base du devis et les métrés"));
    expect(within(pilotage).getByText("Bases du devis")).toBeVisible();
  });

  it("lists the points to handle with their severity in words and where to handle them", () => {
    show({ registerSummary: REGISTER, directionAlerts: [ALERT] });
    const points = screen.getByRole("list", { name: "Points à traiter" });
    const items = within(points).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("1 point critique à arbitrer");
    expect(within(items[0]).getByText("Bloquant")).toBeVisible();
    expect(within(items[0]).getByRole("link", { name: "Ouvrir le registre" })).toHaveAttribute("href", expect.stringContaining("#register"));
    expect(items[1]).toHaveTextContent("Quantités hors tendance");
    expect(within(items[1]).getByText("À trancher")).toBeVisible();
    expect(within(items[1]).getByRole("link", { name: "Ouvrir la revue" })).toHaveAttribute("href", expect.stringContaining("/takeoff/job-1/"));
  });

  it("says nothing of points, total or margin it does not have", () => {
    show({ totalHtCents: 0 });
    expect(screen.queryByRole("list", { name: "Points à traiter" })).toBeNull();
    expect(screen.queryByText("Total HT")).toBeNull();
  });

  it("shows the estimate's total once it has one, and the margin only when it is given", () => {
    const { rerender } = show({ totalHtCents: 1_234_500, lineCount: 3 });
    expect(screen.getByText("Total HT")).toBeVisible();
    expect(screen.getByText(/12\s345,00\s€/)).toBeVisible();
    expect(screen.queryByText(/^Marge/)).toBeNull();
    rerender(<AffairePilotagePanel
      projectId={PROJECT} projectName="Résidence fictive"
      intakeWorkspace={{ documents: [], missingPieces: [], briefDraft: null } as never}
      dpgfSource={null} plansSummary={null} approvalSummary={null} registerSummary={null}
      currentVersion={{ id: "version-1", status: "draft", versionNumber: 1 }} lineCount={3}
      totalHtCents={1_234_500} marginPercent={18.25}
    />);
    expect(screen.getByText("Marge 18,3 %")).toBeVisible();
  });
});
