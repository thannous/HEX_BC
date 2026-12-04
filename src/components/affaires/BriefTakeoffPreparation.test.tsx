import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BriefTakeoffPreparation } from "@/components/affaires/BriefTakeoffPreparation";
import { BRIEF_REVIEW_SECTIONS, type AffaireIntakeBriefDraft } from "@/lib/affaires/intake";

const { confirmBrief, readChoices, panel, save } = vi.hoisted(() => ({ confirmBrief: vi.fn(), readChoices: vi.fn(), panel: vi.fn(), save: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ confirmAffaireBrief: confirmBrief, readAffaireBriefChoices: readChoices }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: vi.fn() }) }));
vi.mock("@/lib/affaires/analysis-progress-wake", () => ({ wakeAnalysisProgress: vi.fn() }));
vi.mock("@/components/takeoff/LazyTakeoffPreparationPanel", () => ({
  LazyTakeoffPreparationPanel: (props: { launchDisabled?: boolean; onRegisterSave?: (save: () => Promise<number | null>) => void }) => {
    panel(props);
    props.onRegisterSave?.(save);
    return <p>Préparation du métré</p>;
  },
}));

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const PLAN_SET_ID = "33333333-3333-4333-8333-333333333333";
const brief = {
  status: "a_confirmer", updatedAt: "2026-12-04T10:00:00.000Z", assumptions: ["Hypothèse fictive"], missingElements: [], vigilancePoints: [],
} as unknown as AffaireIntakeBriefDraft;

function show(reviewed: readonly string[], onReviewBrief = vi.fn(), onConfirmed = vi.fn(), analysisAvailable = true) {
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <BriefTakeoffPreparation projectId={PROJECT_ID} profileId="profil-fictif" brief={brief} reviewedSections={[...reviewed] as never}
      planSetId={PLAN_SET_ID} analysisAvailable={analysisAvailable} pageNavigating={false} onRegisterSave={vi.fn()} onBusyChange={vi.fn()}
      onReviewBrief={onReviewBrief} onConfirmed={onConfirmed} />
  </SWRConfig>);
  return { onReviewBrief, onConfirmed };
}

beforeEach(() => {
  for (const mock of [confirmBrief, readChoices, panel, save]) mock.mockReset();
  confirmBrief.mockResolvedValue({ ok: true });
  save.mockResolvedValue(6);
  readChoices.mockResolvedValue({ notice: null, plans: [{ id: "44444444-4444-4444-8444-444444444444", version: "a".repeat(64), name: "Plan fictif.pdf", state: "not_analysed", planSetId: PLAN_SET_ID }] });
});
afterEach(cleanup);

describe("BriefTakeoffPreparation", () => {
  it("says in one line that the launch confirms the brief, and confirms it alone or goes back to it", async () => {
    const user = userEvent.setup();
    const { onReviewBrief, onConfirmed } = show(BRIEF_REVIEW_SECTIONS);
    expect(await screen.findByText("Le brief sera confirmé au lancement.")).toBeVisible();
    expect(screen.queryByText("Brief à confirmer")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retour au brief" }));
    expect(onReviewBrief).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Confirmer le brief sans lancer" }));
    await waitFor(() => expect(confirmBrief).toHaveBeenCalledWith({ projectId: PROJECT_ID, reviewedSections: [...BRIEF_REVIEW_SECTIONS],
      expectedUpdatedAt: brief.updatedAt, plans: [], payerNotice: null }));
    expect(save).toHaveBeenCalled();
    expect(onConfirmed).toHaveBeenCalledWith(false);
  });

  it("asks to validate the brief's sections first and offers only to review it", async () => {
    const user = userEvent.setup();
    const { onReviewBrief } = show(BRIEF_REVIEW_SECTIONS.slice(1));
    expect(screen.getByText("Validez les quatre rubriques du brief avant de lancer le métré.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Confirmer le brief sans lancer" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Revoir le brief" }));
    expect(onReviewBrief).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(panel).toHaveBeenLastCalledWith(expect.objectContaining({ launchDisabled: true })));
  });

  it("says the brief can be confirmed alone when no analysis can be launched with it", async () => {
    show(BRIEF_REVIEW_SECTIONS, vi.fn(), vi.fn(), false);
    expect(screen.getByText("Le brief peut être confirmé sans lancer le métré.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Confirmer le brief sans lancer" })).toBeEnabled();
  });
});
