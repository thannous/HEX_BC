import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AffaireAssignment } from "./AffaireAssignment";
import AffairesEmptyState from "./AffairesEmptyState";
import { AffaireSubmissionSummary } from "./AffaireSubmissionSummary";
import { RiskPortfolioDashboard } from "@/components/direction/RiskPortfolioDashboard";
import type { DirectionPortfolioCard } from "@/lib/direction/server";

const { user, read, assign, refresh } = vi.hoisted(() => ({
  user: { tenant_role: "admin", full_name: "Jean Fictif" }, read: vi.fn(), assign: vi.fn(), refresh: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("@/lib/auth/user-context", () => ({ useOptionalUserContext: () => ({ profile: user }) }));
vi.mock("@/components/approvals/ApprovalQueueStateActions", () => ({ ApprovalQueueStateActions: () => null }));
vi.mock("@/app/dashboard/_actions/direction", () => ({
  readDirectionProjectOwnerAction: read, assignDirectionProjectOwnerAction: assign,
}));

const assignment = {
  projectName: "Bureau fictif",
  current: { label: "Emma Fictive", userId: "engineer-1", role: "engineer" },
  candidates: [{ label: "Nina Fictive", userId: "engineer-2", role: "engineer" }],
};

beforeEach(() => {
  vi.clearAllMocks();
  user.tenant_role = "admin";
  read.mockResolvedValue(assignment);
  assign.mockResolvedValue({ ok: true });
});

describe("transmission d’une affaire", () => {
  it("explains the change of access and only transfers after explicit confirmation", async () => {
    const actor = userEvent.setup();
    render(<AffaireAssignment projectId="p1" />);
    expect(await screen.findByText("Emma Fictive")).toBeVisible();
    await actor.click(screen.getByRole("button", { name: "Affecter le chiffrage" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    const confirm = dialog.getByRole("button", { name: "Confirmer l’affectation" });
    expect(confirm).toBeDisabled();
    await actor.selectOptions(dialog.getByLabelText("Nouveau responsable"), "engineer-2");
    expect(dialog.getByRole("status")).toHaveTextContent("Emma Fictive perdra l’accès");
    expect(dialog.getByText(/Le brief peut nécessiter une actualisation/)).toBeVisible();
    expect(assign).not.toHaveBeenCalled();
    await actor.click(confirm);
    expect(assign).toHaveBeenCalledWith({ projectId: "p1", ownerUserId: "engineer-2", expectedOwnerUserId: "engineer-1" });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("keeps the form open with the reason for a refused transfer", async () => {
    const actor = userEvent.setup();
    assign.mockResolvedValue({ ok: false, message: "Taux de main-d’œuvre à vérifier" });
    render(<AffaireAssignment projectId="p1" />);
    await actor.click(screen.getByRole("button", { name: "Affecter le chiffrage" }));
    await actor.selectOptions(await screen.findByLabelText("Nouveau responsable"), "engineer-2");
    await actor.click(screen.getByRole("button", { name: "Confirmer l’affectation" }));
    expect(await screen.findByText("Taux de main-d’œuvre à vérifier")).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirmer l’affectation" })).toBeDisabled();
  });

  it("never shows an assignment action to a director", async () => {
    user.tenant_role = "director";
    render(<AffaireAssignment projectId="p1" />);
    expect(await screen.findByText("Emma Fictive")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Affecter le chiffrage" })).toBeNull();
  });

  it("describes empty assignments to an engineer without reading the team roster", () => {
    user.tenant_role = "engineer";
    render(<><AffairesEmptyState emptyVariant="no-data" /><AffaireAssignment projectId="p1" /></>);
    expect(screen.getByText("Aucune affaire ne vous est affectée")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Affecter le chiffrage" })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("surfaces the schedule and deadline without treating a received document as a requested deliverable", async () => {
    user.tenant_role = "engineer";
    const open = vi.fn();
    render(<AffaireSubmissionSummary projectId="p1" deadline="2027-01-22T11:00:00.000Z" onOpenDossier={open}
      documents={[
        { fileName: "DPGF fictive.xlsx", detectedCategory: "dpgf", uploadStatus: "uploaded" },
        { fileName: "Ancien.xlsx", detectedCategory: "dpgf", isBeingDeleted: true },
        { fileName: "RC.pdf", detectedCategory: "annexes", extractedMetadata: {} },
      ] as never} />);
    expect(screen.getByText(/22 janv. 2027.*12:00/)).toBeVisible();
    expect(screen.getByText(/DPGF fictive/)).toBeVisible();
    expect(screen.queryByText(/Ancien/)).toBeNull();
    expect(screen.getByText(/RC.pdf/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Vérifier le dossier" }));
    expect(open).toHaveBeenCalledOnce();
  });

  it("distinguishes unknown risk from unverified submission and missing deadline from internal target", async () => {
    const card: DirectionPortfolioCard = {
      projectId: "p1", versionId: "v1", versionStatus: "draft", projectName: "Immeuble test", ownerUserId: "u1",
      clientName: null, ownerName: null, amountHtCents: 0, marginBp: null, riskScore: null, coveragePercent: null,
      openHypothesesCount: 0, approvalStatus: "not_required", submissionDeadlineAt: null, internalTargetAt: "2026-12-19T11:00:00Z",
      exceptionCount: 0, latestJobId: null, cycleId: null, reviewerState: null, lotLabels: [], alerts: [],
    };
    render(<RiskPortfolioDashboard cards={[card]} />);
    expect(screen.getByText("Risque non évalué")).toBeVisible();
    expect(screen.getByText("Envoi à vérifier")).toBeVisible();
    expect(screen.queryByText(/0\/100/)).toBeNull();
    expect(screen.getByText("À renseigner")).toBeVisible();
    expect(screen.getByText(/19 déc. 2026/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Voir les motifs/ }));
    expect(screen.getByText(/vérifier les prix/)).toBeVisible();
  });
});
