import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What each screen shows when its server action does not go through: the sentence of a refusal, and for a failure the
// screen's own, never the text React puts in place of the server's in production.
const actions = vi.hoisted(() => ({ create: vi.fn(), favorite: vi.fn(), exportReview: vi.fn(), planSet: vi.fn(), deletePlanSet: vi.fn() }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => router, usePathname: () => "/dashboard/affaires", useSearchParams: () => new URLSearchParams(location.search),
}));
vi.mock("@/components/navigation/NavigationFeedback", () => ({
  NavigationLink: ({ href, children }: React.ComponentProps<"a">) => <a href={href}>{children}</a>,
  useFeedbackRouter: () => router,
}));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => toast }));
vi.mock("@/components/feedback/confirm-provider", () => ({ useConfirm: () => async () => true }));
vi.mock("@/app/dashboard/affaires/_actions/quick-create-affaire", () => ({ initializeAffaireDraft: actions.create }));
vi.mock("@/app/dashboard/affaires/_actions/favorites", () => ({ toggleAffaireFavoriteAction: actions.favorite }));
vi.mock("@/app/dashboard/affaires/_actions/manager-queue", () => ({ fetchAffaireManagerQueueSummaryAction: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/dense-table-expand", () => ({ fetchAffaireDenseExpandData: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/register", () => ({ fetchAffaireRegisterReviewExportAction: actions.exportReview }));
vi.mock("@/app/dashboard/affaires/[projectId]/plans/_actions/plan-sets", () => ({
  createPlanSetAction: actions.planSet, deletePlanSetAction: actions.deletePlanSet,
}));
vi.mock("@/lib/takeoff/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/takeoff/client")>()), fetchPlanSetsForProject: vi.fn(async () => []),
}));
vi.mock("./AffaireProjectDetailsCard", () => ({
  AffaireProjectDetailsCard: ({ onProjectNameChange, errorMessage, footer }: {
    onProjectNameChange: (name: string) => void; errorMessage: string | null; footer: React.ReactNode;
  }) => <><button type="button" onClick={() => onProjectNameChange("Affaire fictive")}>Nommer</button><p>{errorMessage}</p>{footer}</>,
}));

import { ProjectPlanCenter } from "@/components/takeoff/ProjectPlanCenter";
import { AffaireOnboardingClient } from "./AffaireOnboardingClient";
import { AffairesPageClient } from "./AffairesPageClient";
import { RegisterExportActions } from "./register/RegisterExportActions";
import { fetchPlanSetsForProject } from "@/lib/takeoff/client";
import type { PlanSetListItem } from "@/lib/takeoff/types";
import type { AffaireListItem, AffairePageDataResult } from "./types";

const masked = () => Object.assign(new Error("Minified React error #441"), { digest: "123" });
const refusal = { ok: false, message: "Accès refusé à cette affaire." };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("a new affaire", () => {
  function create() {
    render(<AffaireOnboardingClient />);
    fireEvent.click(screen.getByRole("button", { name: "Nommer" }));
    fireEvent.click(screen.getByRole("button", { name: "Créer l’affaire" }));
  }

  it("shows the reason of a refusal", async () => {
    actions.create.mockResolvedValue(refusal);
    create();
    expect(await screen.findByText(refusal.message)).toBeVisible();
  });

  it("shows its own sentence for a failure", async () => {
    actions.create.mockRejectedValue(masked());
    create();
    expect(await screen.findByText("Impossible de créer l'affaire.")).toBeVisible();
    expect(screen.queryByText(/Minified React/)).toBeNull();
  });
});

describe("the register's export", () => {
  async function exportReview() {
    render(<RegisterExportActions projectId="p" versionId={null} />);
    fireEvent.click(screen.getByRole("button", { name: "Actions du registre" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Exporter la revue" }));
  }

  it.each([
    ["the reason of a refusal", () => actions.exportReview.mockResolvedValue(refusal), refusal.message],
    ["its own sentence for a failure", () => actions.exportReview.mockRejectedValue(masked()), "Impossible d'exporter la revue du registre."],
  ])("shows %s", async (_name, answer, description) => {
    answer();
    await exportReview();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({ title: "Export impossible", description }));
    expect(toast.success).not.toHaveBeenCalled();
  });
});

describe("a new plan set", () => {
  it.each([
    ["the reason of a refusal", () => actions.planSet.mockResolvedValue(refusal), refusal.message],
    ["its own sentence for a failure", () => actions.planSet.mockRejectedValue(masked()), "Impossible de créer le jeu de plans."],
  ])("keeps the form open and shows %s", async (_name, answer, text) => {
    answer();
    render(<ProjectPlanCenter projectId="p" projectName="Résidence fictive" initialPlanSets={[]} />);
    fireEvent.click(await screen.findByRole("button", { name: "Créer un jeu de plans" }));
    fireEvent.change(await screen.findByLabelText("Nom du jeu"), { target: { value: "Plans fictifs" } });
    fireEvent.submit(screen.getByLabelText("Nom du jeu").closest("form")!);
    expect(await screen.findByText(text)).toBeVisible();
    expect(screen.getByLabelText("Nom du jeu")).toHaveValue("Plans fictifs");
    expect(screen.queryByText(/Minified React/)).toBeNull();
  });
});

describe("the deletion of a plan set", () => {
  const planSet: PlanSetListItem = {
    id: "s-1", created_at: "2026-12-04T10:00:00.000Z", updated_at: "2026-12-04T10:00:00.000Z", tenant_id: "t", project_id: "p-with-plans",
    estimate_version_id: null, name: "Plans fictifs", description: null, metadata: {}, created_by: null, file_count: 1, total_size_bytes: 1,
  };

  it.each([
    ["the reason of a refusal", () => actions.deletePlanSet.mockResolvedValue(refusal), refusal.message],
    ["its own sentence for a failure", () => actions.deletePlanSet.mockRejectedValue(masked()), "Impossible de supprimer le jeu de plans."],
  ])("shows %s", async (_name, answer, description) => {
    answer();
    vi.mocked(fetchPlanSetsForProject).mockResolvedValueOnce([planSet]);
    render(<ProjectPlanCenter projectId={planSet.project_id} projectName="Résidence fictive" initialPlanSets={[planSet]} />);
    fireEvent.click(await screen.findByRole("button", { name: 'Actions du jeu "Plans fictifs"' }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Supprimer le jeu" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({ title: "Suppression impossible", description }));
    expect(screen.queryByText(/supprimé/)).toBeNull();
  });
});

describe("a favourite", () => {
  const item: AffaireListItem = {
    projectId: "p-1", projectName: "Résidence fictive", projectReference: null, projectClient: null, isFavorite: false,
    versionCount: 1, hasCurrentVersion: true, currentVersionId: "v-1", currentVersionNumber: 1, currentStatus: "draft",
    currentTotalHtCents: 0, currentCurrency: "EUR", currentUpdatedAt: "2026-12-04T10:00:00.000Z", acceptedVersionId: null,
    acceptedVersionNumber: null, hasDpgf: false, currentApprovalStatus: null,
  };
  const data = {
    list: { items: [item], pageSize: 20, nextCursor: null, hasNextPage: false },
    counters: { totalCount: 1, filteredCount: 1, statusCounts: { draft: 1, sent: 0, accepted: 0, archived: 0 } },
  } as unknown as AffairePageDataResult;

  it("returns to the exact preceding filtered page when a link supplies only a cursor", async () => {
    history.replaceState(null, "", "?q=tube&cursor=direct");
    try {
      render(<AffairesPageClient initialData={{ ...data, list: { ...data.list, previousCursor: "prior" } }} initialQ="tube" initialStatuses={[]} initialFavoritesOnly={false} initialManager="all"
        initialCursor="direct" initialSize={20} initialSort="updatedAt" initialDir="desc" />);
      fireEvent.click(screen.getByRole("button", { name: "Précédent" }));
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/dashboard/affaires?q=tube&cursor=prior", { scroll: false }));
    } finally {
      history.replaceState(null, "", "/");
    }
  });

  it("goes back to what it was, and says so in the screen's own sentence", async () => {
    actions.favorite.mockRejectedValue(masked());
    render(<AffairesPageClient initialData={data} initialQ="" initialStatuses={[]} initialFavoritesOnly={false} initialManager="all"
      initialCursor={null} initialSize={20} initialSort="updatedAt" initialDir="desc" />);
    fireEvent.click(screen.getAllByRole("button", { name: "Ajouter aux favoris" })[0]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith({
      title: "Favori non enregistré", description: "Impossible de mettre à jour le favori.",
    }));
    expect(screen.getAllByRole("button", { name: "Ajouter aux favoris" })[0]).toHaveAttribute("aria-pressed", "false");
  });
});
