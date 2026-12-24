import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const update = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));
const nothing = vi.hoisted(() => () => null);

vi.mock("next/navigation", () => ({
  useRouter: () => router, usePathname: () => "/dashboard/affaires/p", useSearchParams: () => new URLSearchParams("view=estimate"),
}));
vi.mock("next/dynamic", () => ({ default: () => nothing }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/app/dashboard/affaires/_actions/cockpit", () => ({
  recordCockpitCommandAction: vi.fn(), updateCockpitCommandPreferenceAction: update,
}));
// The hub's own panels are not what this file checks: only its command bar is drawn.
vi.mock("./AffaireHubHeader", () => ({ AffaireHubHeader: nothing }));
vi.mock("./AffaireHubActionBar", () => ({ AffaireHubActionBar: nothing, AffaireHubFirstVersionActionBar: nothing }));
vi.mock("./AffaireHubSections", () => ({ DpgfSourceCard: nothing, FinancialSummaryCard: nothing, VersionTimelineCard: nothing }));
vi.mock("./AffaireFlowHierarchyPanel", () => ({ AffaireFlowHierarchyPanel: nothing }));
vi.mock("./AffaireEmptyDossierStep", () => ({ AffaireEmptyDossierStep: nothing }));
vi.mock("./AffaireRegisterCard", () => ({ AffaireRegisterCard: nothing }));
vi.mock("./IntakeWorkspace", () => ({ IntakeWorkspace: nothing }));
vi.mock("./DceWorkspace", () => ({ DceWorkspace: nothing }));
vi.mock("./BriefDraftCard", () => ({ BriefDraftCard: nothing }));
vi.mock("./AffaireTakeoffZone", () => ({ AffaireTakeoffZone: nothing }));
vi.mock("./PlansMetresCard", () => ({ PlansMetresCard: nothing }));
vi.mock("./MarginAnalysisWidget", () => ({ MarginAnalysisWidget: nothing }));
vi.mock("@/components/cockpit/CockpitDecisionSuggestionCard", () => ({ CockpitDecisionSuggestionCard: nothing }));

import type { CockpitSuggestion } from "@/lib/cockpit/suggestions";
import { AffaireHub } from "./AffaireHub";

it("gives an unsaved cockpit preference back, and says so in the screen's own sentence", async () => {
  const suggestion: CockpitSuggestion = {
    actionId: "prepare-validation", label: "Préparer la validation", intent: "prepare_validation", preview: "", requiresConfirmation: false,
    target: { type: "surface", surfaceId: "approval-submit" } as unknown as CockpitSuggestion["target"],
    confirmTone: "info", priority: 1, isPinned: false, isHidden: false,
  };
  const version = { id: "v", projectId: "p", versionNumber: 1, status: "draft" as const, totalHtCents: 100, marginMultiplier: null,
    marginPercent: null, updatedAt: "2026-12-04T10:00:00.000Z", calcEngineVersion: 3 as const };
  let fail: (cause: unknown) => void = () => undefined;
  update.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));

  window.history.replaceState(null, "", "/dashboard/affaires/p?view=estimate");
  render(<AffaireHub liveDossier={false} timeline={null} dpgfSource={null} cockpitSuggestions={[suggestion]} summary={{
    project: { id: "p", name: "Résidence fictive", reference: null, clientName: null }, currentVersion: version,
    acceptedVersion: null, versionsCount: 1, lineCount: 2, affaireHasLines: true,
  }} />);
  fireEvent.click(screen.getByRole("button", { name: "Gérer" }));
  const pinned = await screen.findByRole("checkbox", { name: "Épinglée" });
  fireEvent.click(pinned);
  await waitFor(() => expect(pinned).toBeChecked());

  fail(Object.assign(new Error("Minified React error #441"), { digest: "123" }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith({
    title: "Préférence cockpit non enregistrée", description: "Impossible de sauvegarder la préférence.",
  }));
  expect(screen.getByRole("checkbox", { name: "Épinglée" })).not.toBeChecked();
});
