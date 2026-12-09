import { beforeEach, describe, expect, it, vi } from "vitest";

// The opening of the analysis perimeter (the owner's request, 2026-12-08), moved from the review's page, which rendered
// the screen, so that the takeoff page now applies exactly its checks. Ways it could open what the review refused: a
// version or carry-over the review's scope refuses, a job not read against the list or with no plan, the list of
// another plan than the one the job read, a poste named twice, not an identifier or not held by the analysis; or the
// suivi's resume and its way back honoured for another selection.

vi.mock("server-only", () => ({}));
const deps = vi.hoisted(() => ({
  resolveTakeoffReviewScope: vi.fn(),
  getAuthenticatedTakeoffContext: vi.fn(),
  readTakeoffReviewLinkFacts: vi.fn(),
  openAnalysisReview: vi.fn(),
  requireAffaireAccess: vi.fn(),
}));
vi.mock("@/lib/takeoff/version-access-server", () => ({ resolveTakeoffReviewScope: deps.resolveTakeoffReviewScope }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: deps.getAuthenticatedTakeoffContext }));
vi.mock("@/lib/takeoff/review-link-server", () => ({ readTakeoffReviewLinkFacts: deps.readTakeoffReviewLinkFacts }));
vi.mock("@/lib/takeoff/analysis-review-server", () => ({ openAnalysisReview: deps.openAnalysisReview }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: deps.requireAffaireAccess }));

import { analysisPerimeterPlan, openAnalysisPerimeter, readTakeoffReviewAccess } from "@/lib/takeoff/analysis-perimeter-server";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const VERSION = "33333333-3333-4333-8333-333333333333";
const ITEM = "44444444-4444-4444-8444-444444444444";
const OTHER_ITEM = "45454545-4545-4545-8545-454545454545";
const PLAN = "77777777-7777-4777-8777-777777777777";
const OTHER_PLAN = "78787878-7878-4878-8878-787878787878";
const REQUEST = "88888888-8888-4888-8888-888888888888";

function opened(itemId: string | null, focusFound = itemId !== null, offset = 0) {
  return { jobId: JOB, requestId: REQUEST, planKey: PLAN, planName: "Plan fictif", at: "2026-11-21T09:00:00.000Z", listSource: null,
    listRevision: 1, method: null, versionId: VERSION,
    initial: { page: { lines: [], total: 30, offset, limit: 25, focusFound }, canReview: true, names: {}, plans: [], evidence: {},
      withdrawnCount: 0, notFoundCount: 0, firstNotFoundItemId: null, firstFoundItemId: null, listRevisionId: null } };
}

const open = (search: string, planKey = PLAN, versionId: string | undefined = VERSION) =>
  openAnalysisPerimeter({ projectId: PROJECT, jobId: JOB, planKey, versionId, search: new URLSearchParams(search) });

beforeEach(() => {
  vi.clearAllMocks();
  deps.resolveTakeoffReviewScope.mockResolvedValue({ versionId: VERSION, canEdit: true });
  deps.getAuthenticatedTakeoffContext.mockResolvedValue({ supabase: {}, tenantId: "tenant" });
  deps.readTakeoffReviewLinkFacts.mockResolvedValue({ readsList: true, planKey: PLAN, line: null });
  deps.requireAffaireAccess.mockResolvedValue({});
  deps.openAnalysisReview.mockImplementation(async (_p: string, _j: string, _plan: string, _v: string, itemId: string | null) =>
    opened(itemId));
});

describe("openAnalysisPerimeter", () => {
  it("opens the analysis with the review's scope, its facts, and the poste asked for", async () => {
    const result = await open(`poste=${ITEM.toUpperCase()}`);
    expect(deps.resolveTakeoffReviewScope).toHaveBeenCalledWith({ projectId: PROJECT, jobId: JOB, versionId: VERSION });
    expect(deps.readTakeoffReviewLinkFacts).toHaveBeenCalledWith(expect.objectContaining({ projectId: PROJECT, jobId: JOB, versionId: VERSION }));
    expect(deps.openAnalysisReview).toHaveBeenCalledWith(PROJECT, JOB, PLAN, VERSION, ITEM, undefined);
    expect(result).toEqual({ analysis: opened(ITEM), navigation: null });
    // The affaire's access check the opening makes, started with the review's own.
    expect(deps.requireAffaireAccess).toHaveBeenCalledWith(PROJECT, "read");
  });

  it.each([
    ["the review's scope refuses the job or its version", () => deps.resolveTakeoffReviewScope.mockResolvedValue(null), ""],
    ["the job did not read the list", () => deps.readTakeoffReviewLinkFacts.mockResolvedValue({ readsList: false }), ""],
    ["the job published no plan", () => deps.readTakeoffReviewLinkFacts.mockResolvedValue({ readsList: true, planKey: null, line: null }), ""],
    ["a poste is named twice", () => undefined, `poste=${ITEM}&poste=${OTHER_ITEM}`],
    ["a poste is not an identifier", () => undefined, "poste=lavabo"],
    ["the analysis does not hold the poste", () => deps.openAnalysisReview.mockResolvedValue(opened(ITEM, false)), `poste=${ITEM}`],
  ])("refuses as « not found » when %s", async (_case, arrange, search) => {
    arrange();
    expect(await open(search)).toBeNull();
  });

  it("refuses the list of a plan the job did not read, before reading anything of the analysis", async () => {
    expect(await open(`poste=${ITEM}`, OTHER_PLAN)).toBeNull();
    expect(deps.openAnalysisReview).not.toHaveBeenCalled();
  });

  it("names no view of the review with the takeoff page's own parameters", async () => {
    expect(await open(`poste=${ITEM}&view=takeoff`)).not.toBeNull();
  });

  it("resumes the suivi's poste and keeps its way back for the suivi's own selection only", async () => {
    const suivi = (selection: string) => `suiviLecture=${selection}&suiviFiltres=${encodeURIComponent("tab=jobs")}&posteRepris=${ITEM}`;
    // The opening keeps the resumed poste's page when the analysis says so, else reads its first page (analysis-review-server).
    deps.openAnalysisReview.mockImplementation(async (_p: string, _j: string, _plan: string, _v: string, itemId: string | null,
      keepFocus?: (analysis: ReturnType<typeof opened>) => boolean) => {
      const focused = opened(itemId, itemId !== null, itemId ? 25 : 0);
      return !itemId || !keepFocus || keepFocus(focused) ? focused : opened(null);
    });
    const own = await open(suivi(`request:${REQUEST}`));
    expect(deps.openAnalysisReview).toHaveBeenLastCalledWith(PROJECT, JOB, PLAN, VERSION, ITEM, expect.any(Function));
    expect(own?.analysis.initial.page).toMatchObject({ offset: 25, focusFound: true });
    expect(own?.navigation).toMatchObject({ selectionKey: `request:${REQUEST}`, resumeItemId: ITEM });
    expect(own?.navigation?.returnHref).toContain(`lectureAnalyse=request%3A${REQUEST}`);

    // Another selection: no way back to it, and the analysis opens at its start when the resumed poste moved its page;
    // one opening, its first page read again.
    deps.openAnalysisReview.mockClear();
    const other = await open(suivi(`request:${OTHER_ITEM}`));
    expect(deps.openAnalysisReview).toHaveBeenCalledTimes(1);
    expect(other?.analysis.initial.page).toMatchObject({ offset: 0, focusFound: false });
    expect(other?.navigation).toBeNull();

    // The resumed poste not found by the suivi's own selection: at its start too, no poste to resume.
    deps.openAnalysisReview.mockImplementation(async (_p: string, _j: string, _plan: string, _v: string, itemId: string | null,
      keepFocus?: (analysis: ReturnType<typeof opened>) => boolean) => {
      const focused = opened(itemId, false, itemId ? 25 : 0);
      return !itemId || !keepFocus || keepFocus(focused) ? focused : opened(null);
    });
    const lost = await open(suivi(`request:${REQUEST}`));
    expect(lost?.analysis.initial.page).toMatchObject({ offset: 0, focusFound: false });
    expect(lost?.navigation).toMatchObject({ selectionKey: `request:${REQUEST}`, resumeItemId: null });
  });

  it("decides, for the review's page, which addresses this screen lists: none naming a view of the review", async () => {
    const access = await readTakeoffReviewAccess({ projectId: PROJECT, jobId: JOB, versionId: VERSION, search: new URLSearchParams() });
    expect(analysisPerimeterPlan(access!, new URLSearchParams(`poste=${ITEM}`))).toBe(PLAN);
    for (const name of ["reviewMode", "view", "dpgfView", "compareWith", "threshold", "line"]) {
      expect(analysisPerimeterPlan(access!, new URLSearchParams(`${name}=x`))).toBeNull();
    }
  });
});
