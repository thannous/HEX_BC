import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AffaireAssignment } from "./AffaireAssignment";
import AffairesEmptyState from "./AffairesEmptyState";
import { AffaireSubmissionSummary } from "./AffaireSubmissionSummary";
import { RiskPortfolioDashboard } from "@/components/direction/RiskPortfolioDashboard";
import type { DirectionPortfolioCard } from "@/lib/direction/server";

const { user, read, assign, refresh } = vi.hoisted(() => ({
  user: { id: "admin-1", tenant_role: "admin", full_name: "Jean Fictif" }, read: vi.fn(), assign: vi.fn(), refresh: vi.fn(),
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
  it("explains all four profiles without offering an implicit transfer", async () => {
    const actor = userEvent.setup();
    render(<AffaireAssignment projectId="p1" />);
    const toggle = await screen.findByRole("button", { name: /Chargé d’affaires.*Emma Fictive/ });
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Affecter le chiffrage" })).toBeNull();
    toggle.focus();
    await actor.keyboard("{Enter}");
    const table = within(await screen.findByRole("table", { name: "Accès à cette affaire par profil" }));
    expect(table.getAllByRole("columnheader").map(cell => cell.textContent))
      .toEqual(["Profil", "Ouvrir", "Modifier la fiche", "Affecter le chiffrage"]);
    expect(table.getAllByRole("rowheader")).toHaveLength(4);
    for (const [name, values] of [
      [/Administrateur/, ["Oui", "Oui", "Oui"]],
      [/Directeur/, ["Oui", "Non", "Non"]],
      [/Ingénieur.*Si responsable/, ["Oui", "Oui", "Non"]],
      [/Lecteur/, ["Non", "Non", "Non"]],
    ] as const) {
      expect(within(table.getByRole("row", { name })).getAllByRole("cell").map(cell => cell.textContent)).toEqual(values);
    }
    await actor.keyboard("{Escape}");
    expect(screen.queryByRole("table")).toBeNull();
    expect(assign).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("keeps the assignment shortcut and reveals the full account only in the options for an email fallback", async () => {
    const old = window.location.href;
    try {
      window.history.replaceState(null, "", "#affectation");
      read.mockResolvedValueOnce({ ...assignment, current: { label: "admin@example.test", userId: "admin-1", role: "admin" } });
      render(<AffaireAssignment projectId="p1" />);
      expect(await screen.findByRole("button", { name: /Chargé d’affaires.*Vous/ })).toHaveAttribute("id", "affectation");
      expect(await screen.findByText(/admin@example.test/)).toBeVisible();
      expect(screen.getByRole("button", { name: "Affecter le chiffrage" })).toBeVisible();
      expect(assign).not.toHaveBeenCalled();
    } finally {
      window.history.replaceState(null, "", old);
    }
  });

  it("explains the change of access and only transfers after explicit confirmation", async () => {
    const actor = userEvent.setup();
    render(<AffaireAssignment projectId="p1" />);
    expect(await screen.findByText("Emma Fictive")).toBeVisible();
    await actor.click(screen.getByRole("button", { name: /Chargé d’affaires/ }));
    await actor.click(screen.getByRole("button", { name: "Affecter le chiffrage" }));
    const dialog = within(await screen.findByRole("alertdialog"));
    const confirm = dialog.getByRole("button", { name: "Confirmer l’affectation" });
    expect(confirm).toBeDisabled();
    await actor.selectOptions(dialog.getByLabelText("Nouveau responsable"), "engineer-2");
    expect(dialog.getByRole("status")).toHaveTextContent("Emma Fictive perdra l’accès");
    expect(dialog.getByText(/Le brief pourra demander une actualisation/)).toBeVisible();
    expect(assign).not.toHaveBeenCalled();
    await actor.click(confirm);
    expect(assign).toHaveBeenCalledWith({ projectId: "p1", ownerUserId: "engineer-2", expectedOwnerUserId: "engineer-1" });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("keeps the form open with the reason for a refused transfer", async () => {
    const actor = userEvent.setup();
    assign.mockResolvedValue({ ok: false, message: "Taux de main-d’œuvre à vérifier" });
    render(<AffaireAssignment projectId="p1" />);
    await actor.click(screen.getByRole("button", { name: /Chargé d’affaires/ }));
    await actor.click(screen.getByRole("button", { name: "Affecter le chiffrage" }));
    await actor.selectOptions(await screen.findByLabelText("Nouveau responsable"), "engineer-2");
    await actor.click(screen.getByRole("button", { name: "Confirmer l’affectation" }));
    expect(await screen.findByText("Taux de main-d’œuvre à vérifier")).toBeVisible();
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirmer l’affectation" })).toBeDisabled();
  });

  it("keeps a former engineer's read-only owner exception after a change to viewer", async () => {
    user.tenant_role = "viewer";
    render(<AffaireAssignment projectId="p1" />);
    await userEvent.click(screen.getByRole("button", { name: /Chargé d’affaires/ }));
    const viewer = await screen.findByRole("row", { name: /Lecteur.*Si responsable/ });
    expect(within(viewer).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["Oui", "Non", "Non"]);
    expect(screen.queryByRole("button", { name: "Affecter le chiffrage" })).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("never shows an assignment action to a director", async () => {
    user.tenant_role = "director";
    render(<AffaireAssignment projectId="p1" />);
    expect(await screen.findByText("Emma Fictive")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Chargé d’affaires/ }));
    expect(await screen.findByRole("table")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Affecter le chiffrage" })).toBeNull();
  });

  it("describes empty assignments to an engineer without reading the team roster", async () => {
    user.tenant_role = "engineer";
    render(<><AffairesEmptyState emptyVariant="no-data" /><AffaireAssignment projectId="p1" /></>);
    expect(screen.getByText("Aucune affaire ne vous est affectée")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /Chargé d’affaires.*Jean Fictif/ }));
    expect(await screen.findByRole("table")).toBeVisible();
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
      clientName: null, ownerName: null, amountHtCents: 0, marginBp: null, missingPrices: null, riskScore: null, coveragePercent: null,
      openHypothesesCount: 0, approvalStatus: "not_required", submissionDeadlineAt: null, internalTargetAt: "2026-12-19T11:00:00Z",
      exceptionCount: 0, latestJobId: null, cycleId: null, reviewerState: null, lotLabels: [], alerts: [],
    };
    render(<RiskPortfolioDashboard cards={[card]} />);
    // Nothing in a column of the page: said once by the title, in the words of the row.
    expect(screen.getByText("Risques non évalués · dates de remise à renseigner · couverture DPGF à vérifier")).toBeVisible();
    expect(screen.getByRole("link", { name: "Vérifier la remise" })).toHaveAttribute("href", "/dashboard/affaires/p1?view=submission");
    expect(screen.queryByText(/0\/100/)).toBeNull();
    expect(screen.queryByText("Date de remise")).toBeNull();
    expect(screen.getByText(/19 déc. 2026/)).toBeVisible();
    expect(screen.getByText(/^0,00/)).toBeVisible();
    cleanup();
    // One file with a risk: each row then says its own, evaluated or not.
    render(<RiskPortfolioDashboard cards={[card, { ...card, projectId: "p2", riskScore: 82, coveragePercent: 80,
      submissionDeadlineAt: "2027-01-22T11:00:00.000Z" }]} />);
    expect(screen.queryByText(/^Risques non évalués/)).toBeNull();
    expect(screen.getByText("À renseigner")).toBeVisible();
    expect(screen.getByText("À vérifier")).toBeVisible();
    expect(screen.getByText(/22 janv. 2027/)).toBeVisible();
    expect(screen.getByText("Risque non évalué")).toBeVisible();
    expect(screen.getByText("Risque critique · 82/100")).toBeVisible();
  });

  it("assigns a file from its « … » menu, for those who may assign only", async () => {
    const card = { projectId: "p1", versionId: "v1", versionStatus: "draft", projectName: "Immeuble test", ownerUserId: "u1",
      clientName: null, ownerName: null, amountHtCents: 0, marginBp: null, missingPrices: null, riskScore: 10, coveragePercent: null,
      openHypothesesCount: 0, approvalStatus: "not_required", submissionDeadlineAt: null, internalTargetAt: null,
      exceptionCount: 0, latestJobId: null, cycleId: null, reviewerState: null, lotLabels: [], alerts: [] } as DirectionPortfolioCard;
    const actor = userEvent.setup();
    render(<RiskPortfolioDashboard cards={[card]} />);
    await actor.click(screen.getByRole("button", { name: "Actions pour Immeuble test" }));
    await actor.click(await screen.findByRole("menuitem", { name: "Affecter le chiffrage" }));
    expect(await screen.findByRole("alertdialog", { name: "Affecter le chiffrage" })).toBeVisible();
    cleanup();
    user.tenant_role = "director";
    render(<RiskPortfolioDashboard cards={[card]} />);
    expect(screen.queryByRole("button", { name: "Actions pour Immeuble test" })).toBeNull();
  });

  it("shows no margin while purchase prices are missing, and says how many", () => {
    const card = {
      projectId: "p1", versionId: "v1", versionStatus: "draft", projectName: "Immeuble test", ownerUserId: "u1",
      clientName: null, ownerName: null, amountHtCents: 100_00, marginBp: 10_000, missingPrices: 196, riskScore: null, coveragePercent: null,
      openHypothesesCount: 0, approvalStatus: "required", submissionDeadlineAt: null, internalTargetAt: null,
      exceptionCount: 0, latestJobId: null, cycleId: null, reviewerState: null, lotLabels: [], alerts: [],
    } satisfies DirectionPortfolioCard;
    const { rerender } = render(<RiskPortfolioDashboard cards={[card]} />);
    expect(screen.getByText("196 prix d’achat manquants")).toBeVisible();
    expect(screen.queryByText(/100.*%/)).toBeNull();
    rerender(<RiskPortfolioDashboard cards={[{ ...card, marginBp: 2_310, missingPrices: 0 }]} />);
    expect(screen.queryByText(/prix d’achat/)).toBeNull();
    expect(screen.getByText(/23,1.*%/)).toBeVisible();
  });
});
