import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { TakeoffApiError } from "@/lib/takeoff/client-http";
import { HAND_ANALYSIS_REFUSALS, type HandAnalysisPlan } from "@/lib/takeoff/hand-analysis-contracts";

const client = vi.hoisted(() => ({ read: vi.fn(), open: vi.fn() }));
vi.mock("@/lib/takeoff/hand-analysis-client", () => ({ readHandAnalysisPlans: client.read, openHandAnalysis: client.open }));

import { HandAnalysisOpenControl } from "./HandAnalysisOpenControl";
import { ItemDetailHandAnalysis } from "./item-detail/ItemDetailHandAnalysis";
import { TakeoffPreparationHandAnalysis } from "./TakeoffPreparationHandAnalysis";

const PROJECT = "20000000-0000-4000-8000-000000000001";
const FILE = "40000000-0000-4000-8000-000000000001";
const JOB = "60000000-0000-4000-8000-000000000001";

function plan(values: Partial<HandAnalysisPlan> = {}): HandAnalysisPlan {
  return { plan_file_id: FILE, plan_key: "plan-a", name: "Plan fictif RDC", page_count: 9, pages: [2, 7], state: "open",
    job_id: null, reason: null, ...values };
}

beforeEach(() => {
  client.read.mockReset();
  client.open.mockReset();
});
afterEach(cleanup);

describe("HandAnalysisOpenControl", () => {
  it("opens the plan only after a confirmation naming it, its pages, and no reading nor cost", async () => {
    const onOpened = vi.fn();
    client.open.mockResolvedValue({ job_id: JOB, plan_key: "plan-a", answer_count: 3, replayed: false });
    render(<HandAnalysisOpenControl projectId={PROJECT} plan={plan()} onOpened={onOpened} />);
    fireEvent.click(screen.getByRole("button", { name: "Mesurer ce plan à la main" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Mesurer ce plan à la main ?" });
    expect(dialog.textContent).toContain("« Plan fictif RDC »");
    expect(dialog.textContent).toContain("ses pages 2 et 7");
    expect(dialog.textContent).toContain("Aucune lecture automatique, aucun coût.");
    expect(dialog.textContent).not.toMatch(/introuvable|incertain|n’a rien trouvé|n'a rien trouvé/i);
    expect(client.open).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Ouvrir à la main" }));
    await waitFor(() => expect(onOpened).toHaveBeenCalledExactlyOnceWith({ jobId: JOB, planKey: "plan-a" }));
    expect(client.open).toHaveBeenCalledExactlyOnceWith(PROJECT,
      { intent_key: expect.stringMatching(/^[0-9a-f-]{36}$/), plan_file_id: FILE, pages: [2, 7] });
  });

  it("retries with the same intention key after a lost answer, and says why it failed", async () => {
    client.open.mockRejectedValueOnce(new Error("La réponse du serveur n’est pas arrivée."))
      .mockResolvedValueOnce({ job_id: JOB, plan_key: "plan-a", answer_count: 3, replayed: true });
    const onOpened = vi.fn();
    render(<HandAnalysisOpenControl projectId={PROJECT} plan={plan({ pages: null })} onOpened={onOpened} />);
    fireEvent.click(screen.getByRole("button", { name: "Mesurer ce plan à la main" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("ses 9 pages");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ouvrir à la main" }));
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", "La réponse du serveur n’est pas arrivée.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ouvrir à la main" }));
    await waitFor(() => expect(onOpened).toHaveBeenCalledTimes(1));
    const [first, second] = client.open.mock.calls.map(([, request]) => request.intent_key);
    expect(second).toBe(first);
  });

  it("goes to the plan's analysis when it was opened meanwhile", async () => {
    client.open.mockRejectedValue(new TakeoffApiError("Ce plan a déjà une analyse.", 409, { jobId: JOB },
      "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED"));
    const onOpened = vi.fn();
    render(<HandAnalysisOpenControl projectId={PROJECT} plan={plan()} onOpened={onOpened} />);
    fireEvent.click(screen.getByRole("button", { name: "Mesurer ce plan à la main" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Ouvrir à la main" }));
    await waitFor(() => expect(onOpened).toHaveBeenCalledExactlyOnceWith({ jobId: JOB, planKey: "plan-a" }));
  });
});

describe("ItemDetailHandAnalysis", () => {
  it("offers the action on an open plan, says why on an unavailable one, and nothing once analysed", () => {
    const { rerender, container } = render(<ItemDetailHandAnalysis projectId={PROJECT} plan={plan()} onOpened={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Mesurer ce plan à la main" })).toBeTruthy();
    const reason = "Ce plan n’est pas confirmé tel quel dans « Paramètres du métré » : confirmez-le pour le mesurer à la main.";
    rerender(<ItemDetailHandAnalysis projectId={PROJECT} plan={plan({ state: "unavailable", reason })} onOpened={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(reason)).toBeTruthy();
    rerender(<ItemDetailHandAnalysis projectId={PROJECT} plan={plan({ state: "analysed", job_id: JOB })} onOpened={vi.fn()} />);
    expect(container.textContent).toBe("");
    rerender(<ItemDetailHandAnalysis projectId={PROJECT} plan={null} onOpened={vi.fn()} />);
    expect(container.textContent).toBe("");
  });
});

describe("TakeoffPreparationHandAnalysis", () => {
  const source = takeoffPreparationSourceSchema.parse({
    kind: "plan", document_id: FILE, document_name: "RDC.pdf", active: true, confirmed: false, pages: [],
    source_version: "v1", revision: null,
  });

  it("ignores excluded plans, reference-only plans and an empty selection", async () => {
    const { container, rerender } = render(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[]} />);
    rerender(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[
      { ...source, active: false },
      { ...source, plan_scope: "reference" },
      { ...source, reviewed_views: [{ page: 1, kind: "synoptique" }] },
    ]} />);
    expect(client.read).not.toHaveBeenCalled();
    expect(container.textContent).toBe("");
  });

  it("explains the missing list for the current group, then offers only its measurement plans", async () => {
    const outside = plan({ plan_file_id: "outside", state: "unavailable",
      reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED });
    const reference = plan({ plan_file_id: "reference", name: "Schéma" });
    const sources = [source, { ...source, document_id: "outside", active: false },
      { ...source, document_id: "reference", plan_scope: "reference" as const }];
    const confirmation = { disabled: false, busy: false, run: vi.fn() };
    client.read.mockResolvedValueOnce({ offered: true, plans: [outside, reference,
      plan({ state: "unavailable", reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NO_LIST })] });
    const props = { projectId: PROJECT, sources, confirmation };
    const { rerender } = render(<TakeoffPreparationHandAnalysis {...props} refreshKey="first" />);
    const link = await screen.findByRole("link", { name: "Ouvrir la liste des postes" });
    expect(link.getAttribute("href")).toBe(`/dashboard/affaires/${PROJECT}?view=takeoff&postes=liste#postes-a-mesurer`);
    expect(screen.queryByRole("button", { name: "Confirmer sans lancer" })).toBeNull();
    expect(screen.queryByText(/Schéma/)).toBeNull();
    client.read.mockResolvedValueOnce({ offered: true, plans: [outside, reference, plan()] });
    rerender(<TakeoffPreparationHandAnalysis {...props} refreshKey="return" />);
    await screen.findByRole("button", { name: "Mesurer ce plan à la main" });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByText(/Schéma/)).toBeNull();
    rerender(<TakeoffPreparationHandAnalysis {...props} sources={[]} />);
    expect(screen.queryByRole("region", { name: "Mesure à la main" })).toBeNull();
  });

  it("lists the plans that may be opened by hand, apart from the launch", async () => {
    client.read.mockResolvedValue({ offered: true, plans: [plan(),
      plan({ plan_file_id: "40000000-0000-4000-8000-000000000002", name: "Plan fictif R+1", state: "analysed", job_id: JOB })] });
    render(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} />);
    const section = await screen.findByRole("region", { name: "Mesure à la main" });
    expect(section.textContent).toContain("Plan fictif RDC");
    expect(section.textContent).toContain("Aucune lecture automatique, aucun coût.");
    expect(section.textContent).not.toContain("Plan fictif R+1");
    expect(within(section).getAllByRole("button", { name: "Mesurer ce plan à la main" })).toHaveLength(1);
  });

  it("confirms the plans not confirmed yet without launching anything, then lists them", async () => {
    const unconfirmed = plan({ state: "unavailable", reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED });
    client.read.mockResolvedValue({ offered: true, plans: [unconfirmed] });
    const run = vi.fn(async () => undefined);
    const { rerender } = render(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} confirmation={{ disabled: false, busy: false, run }} />);
    const section = await screen.findByRole("region", { name: "Mesure à la main" });
    expect(section.textContent).toContain("Un plan n’est pas encore confirmé.");
    expect(section.textContent).toContain("« Confirmer sans lancer » le prépare pour la mesure à la main.");
    expect(section.textContent).toContain("Aucune lecture automatique, aucun coût.");
    expect(within(section).queryByRole("button", { name: "Mesurer ce plan à la main" })).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Confirmer sans lancer" }));
    expect(run).toHaveBeenCalledTimes(1);
    // While the panel confirms or may not confirm, the action waits.
    rerender(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} confirmation={{ disabled: false, busy: true, run }} />);
    expect((screen.getByRole("button", { name: "Confirmer sans lancer" }) as HTMLButtonElement).disabled).toBe(true);
    // Without the panel's confirmation (an item's detail), a plan not confirmed is not offered here.
    cleanup();
    const { container } = render(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} />);
    await waitFor(() => expect(client.read).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  it("reads the plans again when the preparation is saved, so a cleared confirmation offers « Confirmer sans lancer »", async () => {
    const confirmation = { disabled: false, busy: false, run: vi.fn(async () => undefined) };
    client.read.mockResolvedValueOnce({ offered: true, plans: [plan()] });
    const { rerender } = render(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} confirmation={confirmation} refreshKey="0:3:2026-12-09T10:00:00Z" />);
    const section = await screen.findByRole("region", { name: "Mesure à la main" });
    expect(within(section).getByRole("button", { name: "Mesurer ce plan à la main" })).toBeTruthy();
    // The same revision and confirmation: nothing is read again.
    rerender(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} confirmation={confirmation} refreshKey="0:3:2026-12-09T10:00:00Z" />);
    expect(client.read).toHaveBeenCalledTimes(1);
    // A save (revision 4) clears the confirmation: the plan is no longer confirmed, and the section says so.
    client.read.mockResolvedValueOnce({ offered: true,
      plans: [plan({ state: "unavailable", reason: HAND_ANALYSIS_REFUSALS.TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED })] });
    rerender(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} confirmation={confirmation} refreshKey="0:4:" />);
    expect(await within(section).findByRole("button", { name: "Confirmer sans lancer" })).toBeTruthy();
    expect(within(section).queryByRole("button", { name: "Mesurer ce plan à la main" })).toBeNull();
    expect(client.read).toHaveBeenCalledTimes(2);
  });

  it("shows nothing when the hand analysis is not offered to the member", async () => {
    client.read.mockResolvedValue({ offered: false, plans: [] });
    const { container } = render(<TakeoffPreparationHandAnalysis projectId={PROJECT} sources={[source]} />);
    await waitFor(() => expect(client.read).toHaveBeenCalled());
    expect(container.textContent).toBe("");
  });
});
