import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const saveDecision = vi.hoisted(() => vi.fn(async () => ({})));
const navigation = vi.hoisted(() => ({
  router: { replace: vi.fn(), push: vi.fn(), refresh: vi.fn(), prefetch: vi.fn() },
  searchParams: new URLSearchParams("reviewMode=production&view=dpgf"),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => navigation.router,
  useSearchParams: () => navigation.searchParams,
  usePathname: () => "/dashboard/affaires/project/takeoff/job/review",
}));
vi.mock("@/components/feedback/toast-provider", () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}));
vi.mock("@/lib/auth/user-context", () => ({
  useUserContext: () => ({ profile: { tenant_role: "admin" } }),
  useOptionalUserContext: () => null,
}));
vi.mock("@/hooks/useFeatureFlag", () => ({ useFeatureFlag: () => ({ enabled: false, value: null }) }));
vi.mock("@/lib/takeoff/page-contributions-client", () => ({
  fetchTakeoffJobPageContributions: vi.fn(() => new Promise(() => undefined)),
  fetchLaunchPageContributions: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock("@/lib/takeoff/client", async (importActual) => ({
  ...await importActual<typeof import("@/lib/takeoff/client")>(),
  fetchTakeoffReview: vi.fn(),
  listTakeoffJobs: vi.fn(async () => ({ jobs: [], pagination: { limit: 100, offset: 0, total: 0 } })),
  fetchAllTakeoffDpgfComparison: vi.fn(),
  fetchTakeoffDpgfSummary: vi.fn(() => new Promise(() => undefined)),
  fetchTakeoffRiskRadar: vi.fn(() => new Promise(() => undefined)),
  saveTakeoffReviewDecision: saveDecision,
  patchTakeoffItems: vi.fn(),
}));

import TakeoffReviewPage from "@/components/takeoff/TakeoffReviewPage";
import { notifyControlUpdated } from "@/lib/affaires/analysis-progress-wake";
import { fetchAllTakeoffDpgfComparison, fetchTakeoffDpgfSummary, fetchTakeoffReview, patchTakeoffItems } from "@/lib/takeoff/client";
import type { TakeoffDpgfComparisonResponse, TakeoffDpgfComparisonRow, TakeoffJobDetailResponse, TakeoffJobItem } from "@/lib/takeoff/types";

const JOB_ID = "11111111-1111-4111-8111-111111111111";
const VERSION_ID = "22222222-2222-4222-8222-222222222222";

function row(lineId: string, label: string, position: number): TakeoffDpgfComparisonRow {
  return {
    line_id: lineId, line_label: label,
    dpgf: { estimate_item_id: lineId, title: label, description: null, quantity: 12, unit: "m2", source_page: 1, source_file_name: "dpgf.xlsx", position },
    linked_takeoff_items: [], dpgf_quantity: 12, takeoff_quantity: 12, quantity_unit: "m2", matching_score: 0.98, confidence_score: 0.93,
    review_status: "reliable_match", proofs: [], suggested_decision: "keep_takeoff", applied_decision: null, delta_absolute: 0,
    delta_percent: 0, is_exception: false, manual_link_count: 0, matched_by: "auto", risk: null,
  };
}
const comparison = (labelB: string): TakeoffDpgfComparisonResponse => ({
  version_id: VERSION_ID, job_id: JOB_ID, view: "all", threshold: 0.8,
  summary: { reliable_matches: 2, to_confirm: 0, significant_gaps: 0, forced_manual: 0, lines_without_proof: 0, unused_takeoff_items: 0, total_lines: 2 },
  rows: [row("33333333-3333-4333-8333-333333333331", "Cloison BA13", 1), row("33333333-3333-4333-8333-333333333332", labelB, 2)],
  manual_link_candidates: [], unused_takeoff_items: [], pagination: { page_size: 200, next_cursor: null, total: 2 },
});
const excludedLine = { id: "44444444-4444-4444-8444-444444444444", designation: "Ballon ECS", quantity: 1, unit: "u",
  confidence: 0.9, evidence: "Symbole repéré « Ballon ECS »", source_file_name: "plan-fictif.pdf", source_page: 2,
  metadata: {}, is_excluded: true, exclusion_reason: "Comptage à vérifier sur le plan.", is_verified: false,
  verified_at: null, verified_by: null, created_at: "2026-02-25T09:00:00.000Z", updated_at: "2026-02-25T09:00:00.000Z",
  rule_results: [], rules_evaluated_at: "2026-02-25T09:00:00.000Z", rules_stale: false } as unknown as TakeoffJobItem;
const JOB = {
  job: { id: JOB_ID, estimate_version_id: VERSION_ID, source_file_name: null, plan_set_id: null, level: "A", status: "completed", version_number: 1 },
  result: { confidence: 0.84, tables: [] },
  items: { data: [], pagination: { limit: 200, offset: 0, total: 0 } },
} as unknown as TakeoffJobDetailResponse;

/**
 * Each read of the comparison waits until the test answers it. An aborted read fails as fetch does, unless
 * `answersOnceAborted`: its answer was already on its way, and still lands.
 */
function heldComparisonReads({ answersOnceAborted = false } = {}) {
  const pending: Array<{ resolve: (data: TakeoffDpgfComparisonResponse) => void }> = [];
  vi.mocked(fetchAllTakeoffDpgfComparison).mockImplementation((_jobId, _query, options) => new Promise((resolve, reject) => {
    const read = { resolve };
    pending.push(read);
    if (answersOnceAborted) return;
    options?.signal?.addEventListener("abort", () => {
      pending.splice(pending.indexOf(read), 1);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    });
  }));
  return {
    count: () => pending.length,
    answerOldest: (data: TakeoffDpgfComparisonResponse) => pending.shift()?.resolve(data),
    answerNewest: (data: TakeoffDpgfComparisonResponse) => pending.pop()?.resolve(data),
    answerAll: (data: TakeoffDpgfComparisonResponse) => pending.splice(0).forEach((read) => read.resolve(data)),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(fetchTakeoffDpgfSummary).mockReset();
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=dpgf");
});

it("refreshes the open plan after a decision in the analysis panel, not after a decision on another plan", async () => {
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=items");
  const detail = (line: TakeoffJobItem) => ({ ...JOB, items: { data: [line], pagination: { limit: 200, offset: 0, total: 1 } } });
  vi.mocked(fetchTakeoffReview).mockResolvedValueOnce(detail(excludedLine)).mockResolvedValueOnce(
    detail({ ...excludedLine, is_excluded: false, exclusion_reason: null, is_verified: true }));
  render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={null} />);
  expect(await screen.findByRole("button", { name: "Inclure Ballon ECS" })).toBeVisible();
  act(() => notifyControlUpdated("another-job"));
  expect(fetchTakeoffReview).toHaveBeenCalledOnce();
  act(() => notifyControlUpdated(JOB_ID));
  expect(await screen.findByRole("button", { name: "Exclure Ballon ECS" })).toBeVisible();
  expect(screen.getByText(/· Vérifié/)).toBeVisible();
});

it("does not keep a failed summary when the same review is reused without a destination", async () => {
  navigation.searchParams = new URLSearchParams();
  const included = { ...excludedLine, is_excluded: false, exclusion_reason: null };
  vi.mocked(fetchTakeoffReview).mockResolvedValue({ ...JOB, items: { data: [included], pagination: { limit: 200, offset: 0, total: 1 } } });
  vi.mocked(fetchTakeoffDpgfSummary).mockRejectedValueOnce(new Error("indisponible"));
  const review = (version: string | null) => <TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={version} />;
  const { rerender } = render(review(VERSION_ID));
  const error = "Impossible de charger la comparaison DPGF.";
  expect(await screen.findByText(error)).toBeVisible();
  rerender(review(null));
  expect(screen.queryByText(error)).toBeNull();
  expect(fetchTakeoffDpgfSummary).toHaveBeenCalledOnce();
});

it("reads only counters outside the DPGF tab and discards them when the version changes", async () => {
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=items");
  vi.mocked(fetchTakeoffReview).mockResolvedValue(JOB);
  const nextId = "55555555-5555-4555-8555-555555555555";
  const summary = { projection: "summary" as const, view: "all" as const, job_id: JOB_ID, summary: comparison("Mur").summary };
  vi.mocked(fetchTakeoffDpgfSummary)
    .mockResolvedValueOnce({ ...summary, version_id: VERSION_ID })
    .mockResolvedValueOnce({ ...summary, version_id: nextId });
  const reads = heldComparisonReads();
  const review = (version: string) => <TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={version} />;
  const { rerender } = render(review(VERSION_ID));
  await waitFor(() => expect(fetchTakeoffDpgfSummary).toHaveBeenCalledTimes(1));
  rerender(review(nextId));
  await waitFor(() => expect(fetchTakeoffDpgfSummary).toHaveBeenCalledTimes(2));
  expect(fetchTakeoffDpgfSummary).toHaveBeenLastCalledWith(JOB_ID, { version_id: nextId, view: "all" },
    { signal: expect.any(AbortSignal) });
  expect(fetchAllTakeoffDpgfComparison).not.toHaveBeenCalled();
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=dpgf");
  rerender(review(nextId));
  await waitFor(() => expect(reads.count()).toBe(1));
  expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledWith(JOB_ID, { version_id: nextId, page_size: 200, view: "all" },
    { signal: expect.any(AbortSignal) });
});

it("does not automatically download every page again when the detail read after a summary fails", async () => {
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=items");
  vi.mocked(fetchTakeoffReview).mockResolvedValue(JOB);
  vi.mocked(fetchTakeoffDpgfSummary).mockResolvedValue({
    projection: "summary", job_id: JOB_ID, version_id: VERSION_ID, view: "all", summary: comparison("Mur").summary,
  });
  vi.mocked(fetchAllTakeoffDpgfComparison).mockRejectedValue(new Error("dernière page indisponible"));
  const review = () => <TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} />;
  const { rerender } = render(review());
  await waitFor(() => expect(fetchTakeoffDpgfSummary).toHaveBeenCalledOnce());
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=dpgf");
  rerender(review());
  expect(await screen.findByText("Impossible de charger la comparaison DPGF.")).toBeVisible();
  expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledOnce();
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=items");
  rerender(review());
  await waitFor(() => expect(fetchTakeoffDpgfSummary).toHaveBeenCalledTimes(2));
  vi.mocked(fetchAllTakeoffDpgfComparison).mockResolvedValue(comparison("Mur"));
  navigation.searchParams = new URLSearchParams("reviewMode=production&view=dpgf");
  rerender(review());
  // The detailed table itself loads on demand after the request succeeds.
  await waitFor(() => expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2));
  await act(async () => { await vi.dynamicImportSettled(); });
  expect(await screen.findByLabelText("Justification humaine")).toBeVisible();
  expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2);
});

// TI-721, written before the fix: « Rafraîchir » emptied the comparison, so the tab showed its loading state in place
// of the line being typed, and the emptied comparison started a second read beside the refresh's own. The read that
// answered last replaced the comparison shown again, and the decision typed meanwhile with it. Each read is held
// until the test answers it, in the order where the late one is the refresh's.
describe("TakeoffReviewPage, refreshing the DPGF comparison (TI-721)", () => {
  async function saveWhileReading() {
    vi.mocked(fetchTakeoffReview).mockResolvedValue(JOB);
    const reads = heldComparisonReads();
    const saved = Promise.withResolvers<void>();
    saveDecision.mockImplementationOnce(async () => { await saved.promise; return {}; });
    const review = (version: string, job = JOB_ID) => <TakeoffReviewPage projectId="project" jobId={job} versionId={version} />;
    const screenView = render(review(VERSION_ID));
    await waitFor(() => expect(reads.count()).toBe(1));
    reads.answerAll(comparison("Plafond suspendu"));
    fireEvent.click(await screen.findByRole("button", { name: /Plafond suspendu/ }));
    fireEvent.click(screen.getByRole("button", { name: "Corriger manuellement" }));
    fireEvent.change(screen.getByLabelText("Justification humaine"), { target: { value: "Relevé sur site" } });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer la décision" }));
    expect(saveDecision).toHaveBeenCalledOnce();
    return { ...screenView, reads, review, finish: () => act(async () => { saved.resolve(); }) };
  }

  it.each(["version", "job"])("keeps the active read when a decision lands for a previous %s", async change => {
    const { reads, review, rerender, finish } = await saveWhileReading();
    const other = "55555555-5555-4555-8555-555555555555";
    const version = change === "version" ? other : VERSION_ID;
    const job = change === "job" ? other : JOB_ID;
    rerender(review(version, job));
    await waitFor(() => expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2));
    const signal = vi.mocked(fetchAllTakeoffDpgfComparison).mock.calls[1][2]?.signal;
    await finish();
    expect(signal?.aborted).toBe(false);
    expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2);
    reads.answerAll({ ...comparison("Nouvelle destination"), version_id: version, job_id: job });
    expect(await screen.findByRole("button", { name: /Nouvelle destination/ })).toBeVisible();
  });

  it("refreshes the current filter when a decision lands for the same version", async () => {
    const { reads, review, rerender, finish } = await saveWhileReading();
    navigation.searchParams = new URLSearchParams("reviewMode=production&view=dpgf&dpgfView=exceptions_only");
    rerender(review(VERSION_ID));
    await waitFor(() => expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2));
    await finish();
    expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(3);
    expect(fetchAllTakeoffDpgfComparison).toHaveBeenLastCalledWith(JOB_ID, expect.objectContaining({ view: "exceptions_only" }),
      { signal: expect.any(AbortSignal) });
    expect(reads.count()).toBe(1);
    const updated = comparison("Écart après décision");
    reads.answerAll({ ...updated, view: "exceptions_only", rows: updated.rows.map(item => ({ ...item, is_exception: true })) });
    expect(await screen.findByRole("button", { name: /Écart après décision/ })).toBeVisible();
  });

  it("keeps the new draft when returning while a save refreshes the comparison off-tab", async () => {
    const summary = Promise.withResolvers<Awaited<ReturnType<typeof fetchTakeoffDpgfSummary>>>();
    vi.mocked(fetchTakeoffDpgfSummary).mockReturnValue(summary.promise);
    const { reads, review, rerender, finish } = await saveWhileReading();
    navigation.searchParams = new URLSearchParams("reviewMode=production&view=items");
    rerender(review(VERSION_ID));
    await finish();
    navigation.searchParams = new URLSearchParams("reviewMode=production&view=dpgf");
    rerender(review(VERSION_ID));
    const input = await screen.findByLabelText("Justification humaine");
    fireEvent.change(input, { target: { value: "Nouvelle justification" } });
    await act(async () => summary.resolve({
      projection: "summary", job_id: JOB_ID, version_id: VERSION_ID, view: "all", summary: comparison("Mur").summary,
    }));
    expect(input).toBeInTheDocument();
    reads.answerAll(comparison("Plafond relu"));
    await screen.findByRole("button", { name: /Plafond relu/ });
    expect(screen.getByLabelText("Justification humaine")).toHaveValue("Nouvelle justification");
    expect(fetchTakeoffDpgfSummary).not.toHaveBeenCalled();
    expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2);
  });

  it("does not start a read after leaving the review during a save", async () => {
    const { unmount, finish } = await saveWhileReading();
    unmount();
    await finish();
    expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledOnce();
  });

  it("reads the comparison once and keeps the decision being typed, whatever the order of the answers", async () => {
    vi.mocked(fetchTakeoffReview).mockResolvedValue(JOB);
    const reads = heldComparisonReads();
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} />);
    await waitFor(() => expect(reads.count()).toBe(1));
    reads.answerAll(comparison("Plafond suspendu"));

    const reason = await screen.findByLabelText("Justification humaine");
    fireEvent.change(reason, { target: { value: "Relevé sur site" } });
    fireEvent.click(screen.getByRole("button", { name: "Rafraîchir" }));

    expect(screen.getByLabelText("Justification humaine")).toHaveValue("Relevé sur site");
    expect(screen.getByText(/actualisation…/)).toBeVisible();
    reads.answerNewest(comparison("Plafond suspendu, relu"));
    fireEvent.change(await screen.findByLabelText("Justification humaine"), { target: { value: "Relevé sur site, cote 2,40 m" } });
    reads.answerAll(comparison("Plafond suspendu, relu trop tard"));

    await screen.findByRole("button", { name: /Plafond suspendu, relu/ });
    expect(screen.getByLabelText("Justification humaine")).toHaveValue("Relevé sur site, cote 2,40 m");
    expect(screen.queryByText(/relu trop tard/)).toBeNull();
    expect(fetchAllTakeoffDpgfComparison).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["RENDU_CLASSEMENT_PARTIEL", "Plan fictif.pdf, page 1 — Rendu partiel du classement (annotations du PDF omises). Vérifiez les groupes sur le plan original."],
    ["PAGE_VECTEUR_REFUSEE", "Plan fictif.pdf — La page 1 ne peut pas être lue en entier : une partie du dessin est coupée ou abîmée dans le fichier."],
    ["PAGE_VECTEUR_NON_LUE", "Plan fictif.pdf — Les tracés ne sont pas mesurés sur la page 61 : une analyse en mesure 60 pages au plus. Relancez l’analyse sur cette page ou mesurez à la main."],
  ])("shows on the review page the warning of a page read or drawn in part (%s)", async (code, message) => {
    vi.mocked(fetchTakeoffReview).mockResolvedValue({ ...JOB, result: { ...JOB.result!,
      warnings: [{ code, severity: "warning", message }] } });
    vi.mocked(fetchAllTakeoffDpgfComparison).mockResolvedValue(comparison("Mur"));
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} />);
    expect(await screen.findByText(message)).toBeVisible();
  });

  it("shows the read asked for last, even when an earlier read answers after it", async () => {
    vi.mocked(fetchTakeoffReview).mockResolvedValue(JOB);
    const reads = heldComparisonReads({ answersOnceAborted: true });
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} />);
    await waitFor(() => expect(reads.count()).toBe(1));
    reads.answerAll(comparison("Plafond suspendu"));
    await screen.findByLabelText("Justification humaine");

    fireEvent.click(screen.getByRole("button", { name: "Rafraîchir" }));
    fireEvent.click(screen.getByRole("button", { name: "Rafraîchir" }));
    expect(reads.count()).toBe(2);
    reads.answerOldest(comparison("Plafond suspendu, première relecture"));
    await waitFor(() => expect(reads.count()).toBe(1));
    expect(screen.queryByRole("button", { name: /première relecture/ })).toBeNull();
    expect(screen.getByText(/actualisation…/)).toBeVisible();

    reads.answerNewest(comparison("Plafond suspendu, seconde relecture"));
    expect(await screen.findByRole("button", { name: /seconde relecture/ })).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/actualisation…/)).toBeNull());
    expect(screen.queryByRole("button", { name: /première relecture/ })).toBeNull();
  });
});

// The independent review of the redrawn review: the page returned its loading and error states before rendering the
// request's plans, so « Plan 1 sur 3 de cette analyse », the next plan and the missing ones were gone while the job was
// read and when its read failed, and their own read waited for the job's. Written before the fix.
describe("TakeoffReviewPage, the plans of the request", () => {
  const plans = { mounts: 0 };
  function PlansOfTheRequest() {
    useEffect(() => { plans.mounts += 1; }, []);
    return <nav aria-label="Plans de cette analyse">Plan 1 sur 3 de cette analyse</nav>;
  }

  it("shows them from the first paint, while the job is read, and keeps the same ones once it is", async () => {
    plans.mounts = 0;
    let answer: (job: TakeoffJobDetailResponse) => void = () => undefined;
    vi.mocked(fetchTakeoffReview).mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    vi.mocked(fetchAllTakeoffDpgfComparison).mockResolvedValue(comparison("Mur"));
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} plansNav={<PlansOfTheRequest />} />);

    expect(screen.getByRole("status", { name: "Chargement de la revue" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "Plans de cette analyse" })).toHaveTextContent("Plan 1 sur 3 de cette analyse");
    answer(JOB);
    await waitFor(() => expect(screen.queryByRole("status", { name: "Chargement de la revue" })).toBeNull());
    expect(screen.getByRole("navigation", { name: "Plans de cette analyse" })).toBeVisible();
    expect(plans.mounts).toBe(1);
  });

  it("returns to the filtered sheet and selected PDF of a grouped reading", async () => {
    const fileId = "33333333-3333-4333-8333-333333333333";
    navigation.searchParams = new URLSearchParams({
      suiviLecture: `job:${JOB_ID}`, suiviFiltres: "view=takeoff&plansAVerifier=1", planLu: fileId,
    });
    vi.mocked(fetchTakeoffReview).mockResolvedValue(JOB);
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} />);
    const back = await screen.findByRole("link", { name: "Métrés" });
    expect(back).toHaveAttribute("href", expect.stringContaining("?view=takeoff&plansAVerifier=1&"));
    expect(back).toHaveAttribute("href", expect.stringContaining(`planSuivi=${JOB_ID}&copieSuivie=${fileId}#metre`));
  });

  it("keeps them above the error when the job cannot be read", async () => {
    vi.mocked(fetchTakeoffReview).mockRejectedValue(new Error("lecture refusée"));
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} plansNav={<PlansOfTheRequest />} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Impossible de charger les lignes.");
    expect(screen.getByRole("navigation", { name: "Plans de cette analyse" })).toHaveTextContent("Plan 1 sur 3 de cette analyse");
    expect(screen.getByRole("link", { name: "Métrés de l’affaire" })).toBeVisible();
  });
});

// Written with the fix: « Valider cette ligne » on an excluded line signed it and left it excluded, and « Réintégrer »
// then withdrew the signature. The validation now includes the line, in two saves: the server refuses a validation
// sent with the inclusion of a line the rules read.
describe("TakeoffReviewPage, validating an excluded line", () => {
  it("saves the inclusion alone, then the validation, and shows the line validated", async () => {
    navigation.searchParams = new URLSearchParams("reviewMode=validation");
    const stored = excludedLine;
    vi.mocked(fetchTakeoffReview).mockResolvedValue({ ...JOB, items: { data: [stored], pagination: { limit: 200, offset: 0, total: 1 } } });
    let saved = stored;
    vi.mocked(patchTakeoffItems).mockImplementation(async (_jobId, body) => {
      saved = { ...saved, ...body.items[0].fields, updated_at: `2026-02-25T09:0${vi.mocked(patchTakeoffItems).mock.calls.length}:00.000Z` } as TakeoffJobItem;
      return { results: [{ item_id: saved.id, success: true, item: saved }], succeeded: 1, failed: 0 };
    });
    render(<TakeoffReviewPage projectId="project" jobId={JOB_ID} versionId={VERSION_ID} />);

    fireEvent.click(await screen.findByRole("button", { name: /^Actions pour / }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Valider cette ligne" }));
    await waitFor(() => expect(patchTakeoffItems).toHaveBeenCalledTimes(2));
    const sent = vi.mocked(patchTakeoffItems).mock.calls.map(([, body]) => body.items[0]);
    expect(sent[0]).toMatchObject({ updated_at: "2026-02-25T09:00:00.000Z", fields: { is_excluded: false, exclusion_reason: null } });
    expect(sent[0].fields).not.toHaveProperty("is_verified");
    expect(sent[1]).toEqual({ item_id: stored.id, updated_at: "2026-02-25T09:01:00.000Z", fields: { is_verified: true } });
    await waitFor(() => expect(screen.getByText("Aucune exception à traiter sur les lignes retenues.")).toBeVisible());
    expect(screen.queryByRole("button", { name: "Réintégrer" })).toBeNull();
  });
});
