import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";

const { updateStatus, toast } = vi.hoisted(() => ({
  updateStatus: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/app/dashboard/_actions/direction", () => ({ updateDirectionAlertStatusAction: updateStatus }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
}));
vi.mock("@/components/affaires/AffaireFinishLineActions", () => ({ AffaireFinishLineActions: () => null }));
vi.mock("@/components/affaires/AffaireOrderDraftsPanel", () => ({ AffaireOrderDraftsPanel: () => null }));

import { AffairePilotagePanel } from "@/components/affaires/AffaireJourneyPanel";
import { RiskAlertBanner } from "./RiskAlertBanner";

// A fictional affaire and its alert.
const ALERT: DirectionSyntheticAlert = {
  alertKey: "projet-1:version-1:quantity-gap", projectId: "projet-1", projectName: "Résidence fictive",
  versionId: "version-1", jobId: "job-1", latestJobId: null, level: "warning", label: "Quantités hors tendance",
  reasons: ["Écart de 30 % sur les gaines."], status: "to_process", alertIds: ["a-1", "a-2"], lotLabels: [],
};

function showOnHub(alert: DirectionSyntheticAlert) {
  render(<AffairePilotagePanel
    projectId="projet-1" projectName="Résidence fictive"
    intakeWorkspace={{ documents: [], missingPieces: [], briefDraft: null } as never}
    dpgfSource={null} plansSummary={null} approvalSummary={null} registerSummary={null}
    currentVersion={{ id: "version-1", status: "draft", versionNumber: 1 }} lineCount={0}
    directionAlerts={[alert]}
  />);
  return within(screen.getByRole("list", { name: "Points à traiter" })).getByRole("listitem");
}

beforeEach(() => {
  updateStatus.mockReset().mockResolvedValue({ ok: true });
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("an alert decided on the affaire's page", () => {
  it("offers « Assumer » and « Fausse alerte » while it is to handle, beside its review", () => {
    const point = showOnHub(ALERT);
    expect(within(point).getByRole("link", { name: "Ouvrir la revue" })).toBeVisible();
    expect(within(point).getByRole("button", { name: "Assumer" })).toBeVisible();
    expect(within(point).getByRole("button", { name: "Fausse alerte" })).toBeVisible();
    expect(within(point).queryByRole("button", { name: "Remettre à traiter" })).toBeNull();
  });

  it("asks for the note before confirming, sends the decision, then gives the focus back", async () => {
    const point = showOnHub(ALERT);
    await userEvent.click(within(point).getByRole("button", { name: "Fausse alerte" }));
    const note = within(point).getByRole("textbox", { name: "Note de décision" });
    expect(note).toHaveFocus();
    const confirm = within(point).getByRole("button", { name: "Confirmer" });
    expect(confirm).toBeDisabled();
    await userEvent.type(note, "   ");
    expect(confirm).toBeDisabled();

    await userEvent.type(note, " Gaines comptées deux fois sur le plan fictif. ");
    await userEvent.click(confirm);
    expect(updateStatus).toHaveBeenCalledWith({
      projectId: "projet-1", versionId: "version-1", jobId: "job-1", alertIds: ["a-1", "a-2"],
      status: "false_positive", reviewNote: "Gaines comptées deux fois sur le plan fictif.",
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith({ title: "Statut mis à jour pour Résidence fictive." }));
    expect(within(point).queryByRole("textbox")).toBeNull();
    expect(within(point).getByRole("button", { name: "Fausse alerte" })).toHaveFocus();
  });

  it("cancels without writing and keeps the note form open when the update fails", async () => {
    const point = showOnHub(ALERT);
    await userEvent.click(within(point).getByRole("button", { name: "Assumer" }));
    await userEvent.click(within(point).getByRole("button", { name: "Annuler" }));
    expect(updateStatus).not.toHaveBeenCalled();
    expect(within(point).getByRole("button", { name: "Assumer" })).toHaveFocus();

    updateStatus.mockRejectedValueOnce(new Error("refusé"));
    await userEvent.click(within(point).getByRole("button", { name: "Assumer" }));
    await userEvent.type(within(point).getByRole("textbox", { name: "Note de décision" }), "Hypothèse validée.");
    await userEvent.click(within(point).getByRole("button", { name: "Confirmer" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({ title: "Impossible de mettre à jour cette alerte." }));
    expect(within(point).getByRole("textbox", { name: "Note de décision" })).toBeVisible();
  });

  it("puts a decided alert back to handle without a note", async () => {
    const point = showOnHub({ ...ALERT, status: "assumed" });
    expect(within(point).getByText("Assumée")).toBeVisible();
    expect(within(point).queryByRole("button", { name: "Assumer" })).toBeNull();
    await userEvent.click(within(point).getByRole("button", { name: "Remettre à traiter" }));
    expect(updateStatus).toHaveBeenCalledWith({
      projectId: "projet-1", versionId: "version-1", jobId: "job-1", alertIds: ["a-1", "a-2"], status: "to_process",
    });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith({ title: "Alerte remise « À traiter » pour Résidence fictive." }));
    await waitFor(() => expect(within(point).getByRole("button", { name: "Remettre à traiter" })).toHaveFocus());
  });

  it("only links to the review when the alert has no job or no alert to update", () => {
    const point = showOnHub({ ...ALERT, alertKey: "projet-1:version-1:discount-unavailable", jobId: null, alertIds: [] });
    expect(within(point).getByRole("link", { name: "Ouvrir la revue" })).toBeVisible();
    expect(within(point).queryByRole("button")).toBeNull();
  });
});

describe("the direction dashboard's banner", () => {
  it("decides through the same editing: note required, then the call", async () => {
    render(<RiskAlertBanner alerts={[ALERT]} />);
    const banner = screen.getByRole("region", { name: "Alertes de portefeuille" });
    await userEvent.click(within(banner).getByRole("button", { name: "Marquer comme assumée" }));
    const confirm = within(banner).getByRole("button", { name: "Confirmer l’hypothèse" });
    expect(confirm).toBeDisabled();
    await userEvent.type(within(banner).getByRole("textbox", { name: "Note de décision" }), "Hypothèse validée.");
    await userEvent.click(confirm);
    expect(updateStatus).toHaveBeenCalledWith(expect.objectContaining({ status: "assumed", reviewNote: "Hypothèse validée." }));
    await waitFor(() => expect(within(banner).getByRole("button", { name: "Marquer comme assumée" })).toHaveFocus());
  });
});
