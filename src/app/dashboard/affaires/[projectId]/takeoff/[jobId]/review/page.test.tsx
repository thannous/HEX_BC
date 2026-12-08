import { isValidElement, type ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The review's address of a job read against the list (the owner's request, 2026-12-08): the poste's detail is one
// screen on one address, so this page no longer renders it and redirects to its analysis perimeter, every parameter it
// honoured kept; its other views stay. Ways it could mislead: an old link opening another poste, version or plan, the
// suivi's way back or resume lost, a refused job redirected instead of « not found », a view of the review (DPGF,
// comparison, line, historical) sent to the detail, a redirect that leads back here.

vi.mock("server-only", () => ({}));
const navigation = vi.hoisted(() => ({
  notFound: vi.fn(() => { throw new Error("NOT_FOUND"); }),
  redirect: vi.fn((href: string) => { throw new Error(`REDIRECT ${href}`); }),
}));
vi.mock("next/navigation", () => navigation);
vi.mock("@/lib/auth/server", () => ({ getUserContext: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: vi.fn() }));
vi.mock("@/lib/affaires/server", () => ({ fetchAffaireProjectBasic: vi.fn(async () => ({ name: "Affaire fictive" })) }));
vi.mock("@/lib/takeoff/version-access-server", () => ({ resolveTakeoffReviewScope: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(async () => ({ supabase: {}, tenantId: "t" })) }));
vi.mock("@/lib/takeoff/review-link-server", () => ({ readTakeoffReviewLinkFacts: vi.fn() }));
vi.mock("@/lib/takeoff/analysis-review-server", () => ({ openAnalysisReview: vi.fn() }));
vi.mock("@/components/takeoff/TakeoffReviewPage", () => ({ default: function TakeoffReviewPage() { return null; } }));
vi.mock("@/components/takeoff/TakeoffPlanLocationsPanel", () => ({ TakeoffPlanLocationsPanel: () => null }));
vi.mock("@/components/takeoff/TakeoffRequestPlansNav", () => ({ TakeoffRequestPlansNav: () => null }));

import TakeoffReviewPage from "@/components/takeoff/TakeoffReviewPage";
import { getUserContext } from "@/lib/auth/server";
import { openAnalysisReview } from "@/lib/takeoff/analysis-review-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readItemDetailPerimeter } from "@/lib/takeoff/item-detail-address";
import { readTakeoffReviewLinkFacts } from "@/lib/takeoff/review-link-server";
import { resolveTakeoffReviewScope } from "@/lib/takeoff/version-access-server";

import AffaireTakeoffReviewPage from "./page";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const VERSION = "33333333-3333-4333-8333-333333333333";
const ITEM = "44444444-4444-4444-8444-444444444444";
const PLAN = "77777777-7777-4777-8777-777777777777";
const TAKEOFF = `/dashboard/affaires/${PROJECT}/takeoff`;

async function visit(query: Record<string, string | string[]>) {
  try {
    return { element: await AffaireTakeoffReviewPage({ params: Promise.resolve({ projectId: PROJECT, jobId: JOB }),
      searchParams: Promise.resolve(query) }) };
  } catch (error) {
    const message = (error as Error).message;
    if (message === "NOT_FOUND") return { notFound: true as const };
    if (message.startsWith("REDIRECT ")) return { redirect: new URL(message.slice("REDIRECT ".length), "https://app.test") };
    throw error;
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUserContext).mockResolvedValue({ tenantId: "tenant", profile: { id: "member" } } as never);
  vi.mocked(isTakeoffEnabled).mockResolvedValue(true);
  vi.mocked(resolveTakeoffReviewScope).mockResolvedValue({ versionId: VERSION, canEdit: true });
  vi.mocked(readTakeoffReviewLinkFacts).mockResolvedValue({ readsList: true, planKey: PLAN, line: null });
});

describe("the review's address of a job read against the list", () => {
  it("redirects to the analysis perimeter of the poste's detail, on the plan the job read and its reading", async () => {
    const { redirect } = await visit({});
    expect(redirect?.pathname).toBe(TAKEOFF);
    expect(readItemDetailPerimeter(redirect!.searchParams)).toEqual({ kind: "analysis", planKey: PLAN, jobId: JOB });
    expect(redirect?.searchParams.get("plan")).toBe(PLAN);
    expect(redirect?.searchParams.get("lecture")).toBe(JOB);
    // Opened at its start: the analysis's own first poste, which the detail chooses.
    expect(redirect?.searchParams.has("poste")).toBe(false);
    // The opening itself is the takeoff page's: nothing of the analysis is read twice.
    expect(openAnalysisReview).not.toHaveBeenCalled();
  });

  it("keeps the poste asked for, the estimate version, the suivi's way back and resume, and the evidence named", async () => {
    const { redirect } = await visit({ poste: ITEM, versionId: VERSION, suiviLecture: `job:${JOB}`, suiviFiltres: "tab=jobs",
      posteRepris: ITEM, page: "4" });
    expect(Object.fromEntries(["poste", "versionId", "suiviLecture", "suiviFiltres", "posteRepris", "page"]
      .map((name) => [name, redirect!.searchParams.get(name)]))).toEqual({ poste: ITEM, versionId: VERSION, suiviLecture: `job:${JOB}`,
      suiviFiltres: "tab=jobs", posteRepris: ITEM, page: "4" });
    expect(resolveTakeoffReviewScope).toHaveBeenCalledWith({ projectId: PROJECT, jobId: JOB, versionId: VERSION });
  });

  // Review of the branch (finding 4): an old link ends on what it opened, never on a view the takeoff page reads.
  it("leaves behind what the review did not read: the affaire's quantity review, the launch options", async () => {
    const { redirect } = await visit({ poste: ITEM, revue: "affaire", launch: "1", launchPlanSet: PLAN });
    expect(redirect?.pathname).toBe(TAKEOFF);
    expect(redirect?.searchParams.get("poste")).toBe(ITEM);
    for (const name of ["revue", "launch", "launchPlanSet"]) expect(redirect?.searchParams.has(name)).toBe(false);
  });

  it("refuses as before what its access check refuses: a version given twice, a job or version out of scope", async () => {
    expect(await visit({ versionId: [VERSION, VERSION] })).toEqual({ notFound: true });
    vi.mocked(resolveTakeoffReviewScope).mockResolvedValue(null);
    expect(await visit({})).toEqual({ notFound: true });
  });

  it.each([
    ["the DPGF view", { view: "dpgf" }, `${TAKEOFF}?postePlan=${PLAN}&posteDecision=pending&lien=ecarts&lienAnalyse=${JOB}`],
    ["an estimate line", { line: ITEM }, `${TAKEOFF}?postePlan=${PLAN}&lien=ligne&lienAnalyse=${JOB}`],
  ])("leaves %s to its own destination", async (_case, query, expected) => {
    const { redirect } = await visit(query);
    expect(redirect && `${redirect.pathname}${redirect.search}`).toBe(expected);
  });

  it("renders the review itself for a comparison of readings and for a job not read against the list", async () => {
    const compare = await visit({ view: "compare", reviewMode: "production", versionId: VERSION });
    expect(isValidElement(compare.element)).toBe(true);
    const review = ((compare.element as ReactElement<{ children: ReactElement[] }>).props.children)[0]!;
    expect(review.type).toBe(TakeoffReviewPage);
    vi.mocked(readTakeoffReviewLinkFacts).mockResolvedValue({ readsList: false });
    const historical = await visit({ poste: ITEM });
    expect(((historical.element as ReactElement<{ children: ReactElement[] }>).props.children)[0]!.type).toBe(TakeoffReviewPage);
  });

  it("leaves a job read against the list that published no plan to the table, as before", async () => {
    vi.mocked(readTakeoffReviewLinkFacts).mockResolvedValue({ readsList: true, planKey: null, line: null });
    const { redirect } = await visit({});
    expect(redirect?.pathname).toBe(TAKEOFF);
    expect(redirect?.searchParams.has("posteAnalyse")).toBe(false);
  });
});
