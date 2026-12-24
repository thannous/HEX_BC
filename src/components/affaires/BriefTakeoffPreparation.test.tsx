import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BriefTakeoffPreparation } from "@/components/affaires/BriefTakeoffPreparation";
import { BRIEF_REVIEW_SECTIONS, type AffaireIntakeBriefDraft } from "@/lib/affaires/intake";

const { confirmBrief, readChoices, panel, save, toastSuccess } = vi.hoisted(() => ({ confirmBrief: vi.fn(), readChoices: vi.fn(), panel: vi.fn(),
  save: vi.fn(), toastSuccess: vi.fn() }));
vi.mock("@/app/dashboard/affaires/_actions/intake", () => ({ confirmAffaireBrief: confirmBrief, readAffaireBriefChoices: readChoices }));
vi.mock("@/components/feedback/toast-provider", () => ({ useToast: () => ({ success: toastSuccess }) }));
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

function show(reviewed: readonly string[], onReviewBrief = vi.fn(), onConfirmed = vi.fn(), analysisAvailable = true,
  more: { waitingPieces?: string[]; onOpenDocuments?: () => void; launchHold?: "not_activated" | "analysis_running" | "no_plan" } = {}) {
  render(<SWRConfig value={{ provider: () => new Map() }}>
    <BriefTakeoffPreparation projectId={PROJECT_ID} profileId="profil-fictif" brief={brief} reviewedSections={[...reviewed] as never}
      planSetId={PLAN_SET_ID} analysisAvailable={analysisAvailable} pageNavigating={false} onRegisterSave={vi.fn()} onBusyChange={vi.fn()}
      onReviewBrief={onReviewBrief} onConfirmed={onConfirmed} {...more} />
  </SWRConfig>);
  return { onReviewBrief, onConfirmed };
}

beforeEach(() => {
  for (const mock of [confirmBrief, readChoices, panel, save, toastSuccess]) mock.mockReset();
  confirmBrief.mockResolvedValue({ ok: true });
  save.mockResolvedValue(6);
  readChoices.mockResolvedValue({ notice: null, plans: [{ id: "44444444-4444-4444-8444-444444444444", version: "a".repeat(64), name: "Plan fictif.pdf", state: "not_analysed", planSetId: PLAN_SET_ID }] });
});
afterEach(cleanup);

describe("BriefTakeoffPreparation", () => {
  // Dogfood N32: with the plan launch off, the held launch said « Aucun plan n’est actuellement disponible… ».
  it("holds the launch with the reason the server gives, not with a sentence about the plans", async () => {
    readChoices.mockResolvedValue({ notice: null, plans: [], unavailable: "plan_launch_inactive" });
    show(BRIEF_REVIEW_SECTIONS);
    await waitFor(() => expect(panel).toHaveBeenLastCalledWith(expect.objectContaining({ launchDisabled: true,
      briefConfirmation: expect.objectContaining({ plans: undefined }),
      launchNotice: "Le lancement par plan est indisponible pour l’instant. Les plans du dossier ne sont pas en cause." })));
  });

  it("says why the affaire's takeoff is held when the zone does not open the launch", async () => {
    show(BRIEF_REVIEW_SECTIONS, vi.fn(), vi.fn(), false, { launchHold: "analysis_running" });
    await waitFor(() => expect(panel).toHaveBeenLastCalledWith(expect.objectContaining({ launchDisabled: true,
      launchNotice: "Une analyse de cette affaire est déjà en cours : attendez sa fin pour lancer le métré." })));
    expect(readChoices).not.toHaveBeenCalled();
  });

  // Dogfood N52: the refusal came after the click, far from the button, and named no piece.
  it("names the pieces that wait for their analysis before the launch, with the way to the documents", async () => {
    const onOpenDocuments = vi.fn();
    show(BRIEF_REVIEW_SECTIONS, vi.fn(), vi.fn(), true, { waitingPieces: ["Réseau fictif.pdf"], onOpenDocuments });
    const notice = await screen.findByText(/« Réseau fictif\.pdf » est encore à classer dans le dossier\./);
    expect(notice).toBeVisible();
    // The band above no longer says the brief can be confirmed, just over the piece that refuses it.
    expect(screen.getByText("Le brief se confirme une fois les pièces du dossier classées ou retirées.")).toBeVisible();
    expect(screen.queryByText("Le brief sera confirmé au lancement.")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Ouvrir les documents" }));
    expect(onOpenDocuments).toHaveBeenCalledTimes(1);
  });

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

  // The reason says why and what to do; the title says once that the takeoff did not start.
  it("says once that the takeoff did not start, beside the reason the request gives", async () => {
    const message = "La confirmation du dossier n’a engagé aucun forfait ChatGPT. Un métreur peut le prendre en charge.";
    confirmBrief.mockResolvedValue({ ok: true, takeoff: { requestId: "r", state: "blocked", reason: "MANDATE_REQUIRED", message, action: "none", actionLabel: null } });
    show(BRIEF_REVIEW_SECTIONS);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Confirmer le brief sans lancer" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith({ title: "Brief confirmé, métré non démarré.", description: message }));
  });

  it("leaves the plan list clear after a successful combined confirmation and launch", async () => {
    const { onConfirmed } = show(BRIEF_REVIEW_SECTIONS);
    await waitFor(() => expect(panel.mock.lastCall?.[0].briefConfirmation.plans).toHaveLength(1));
    const { plans, onLaunch } = panel.mock.lastCall![0].briefConfirmation;
    await act(async () => onLaunch(1, "measure_all", plans, null));
    expect(onConfirmed).toHaveBeenCalledWith(true);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("says the brief confirmed alone when its takeoff is being checked", async () => {
    confirmBrief.mockResolvedValue({ ok: true, takeoff: { requestId: "r", state: "evaluating", reason: null, message: null, action: "none", actionLabel: null } });
    show(BRIEF_REVIEW_SECTIONS);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Confirmer le brief sans lancer" }));
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith({ title: "Brief confirmé." }));
  });

  it("shows the server's own refusal of the confirmation and stays on the preparation", async () => {
    confirmBrief.mockResolvedValue({ ok: false, message: "Le brief a changé. Actualisez avant de le confirmer." });
    const { onConfirmed } = show(BRIEF_REVIEW_SECTIONS);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Confirmer le brief sans lancer" }));
    expect(await screen.findByText("Le brief a changé. Actualisez avant de le confirmer.")).toBeVisible();
    expect(onConfirmed).not.toHaveBeenCalled();
  });

  it("asks to validate the brief's sections first and offers only to review it", async () => {
    const user = userEvent.setup();
    const { onReviewBrief } = show(BRIEF_REVIEW_SECTIONS.slice(1));
    expect(screen.getByText("Terminez la revue du brief avant de lancer le métré.")).toBeVisible();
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
