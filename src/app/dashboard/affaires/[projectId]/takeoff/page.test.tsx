import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The poste's detail on its one address (the owner's request, 2026-12-08): the takeoff page renders the analysis
// perimeter (`postePlan={plan}&posteAnalyse={job}`) the review's page rendered, opened with the same checks. Ways it could
// mislead: an analysis listed that the review refused (« not found » there), an address with two meanings guessed, the
// suivi's way back lost, another screen than the detail's for the same poste.

vi.mock("server-only", () => ({}));
const navigation = vi.hoisted(() => ({
  notFound: vi.fn(() => { throw new Error("NOT_FOUND"); }),
  redirect: vi.fn((href: string) => { throw new Error(`REDIRECT ${href}`); }),
}));
vi.mock("next/navigation", () => navigation);
vi.mock("@/lib/auth/server", () => ({ getUserContext: vi.fn() }));
vi.mock("@/lib/affaires/access-server", () => ({ canWriteAffaireItemList: vi.fn(async () => true) }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: vi.fn() }));
vi.mock("@/lib/takeoff/launch-request-server", () => ({ isTakeoffLaunchActive: vi.fn(async () => true) }));
vi.mock("@/lib/affaires/server", () => ({ fetchAffaireProjectBasic: vi.fn(async () => ({ id: "p", name: "Affaire fictive" })),
  fetchAffaireQuantityReviewHeader: vi.fn() }));
vi.mock("@/lib/takeoff/sent-count-proof-server", () => ({ readSentCountProofKey: vi.fn(async () => null) }));
vi.mock("@/lib/takeoff/analysis-point-proof-server", () => ({ readTakeoffAnalysisPointProof: vi.fn() }));
vi.mock("@/lib/takeoff/earlier-analysis-server", () => ({ readEarlierTakeoffAnalysis: vi.fn() }));
vi.mock("@/lib/takeoff/analysis-perimeter-server", () => ({ openAnalysisPerimeter: vi.fn() }));
vi.mock("@/lib/takeoff/object-reading/offered-server", () => ({ objectReadingOffered: vi.fn(async () => false) }));
vi.mock("@/lib/takeoff/object-reading/screen-server", () => ({ readObjectSheet: vi.fn() }));
vi.mock("../_components/TakeoffScreens", () => ({
  TakeoffItemDetailScreen: function Screen() { return null; },
  ObjectReadingScreen: () => null,
  AffaireQuantityReview: () => null,
}));
vi.mock("@/components/takeoff/TakeoffEarlierAnalysis", () => ({ TakeoffEarlierAnalysisScreen: () => null }));
vi.mock("../_components/AffaireTakeoffContent", () => ({ AffaireTakeoffContent: () => null }));

import { TakeoffItemDetailScreen } from "../_components/TakeoffScreens";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { getUserContext } from "@/lib/auth/server";
import { openAnalysisPerimeter } from "@/lib/takeoff/analysis-perimeter-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { isTakeoffLaunchActive } from "@/lib/takeoff/launch-request-server";
import { objectReadingOffered } from "@/lib/takeoff/object-reading/offered-server";
import { readObjectSheet } from "@/lib/takeoff/object-reading/screen-server";

import AffaireTakeoffPage from "./page";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const VERSION = "33333333-3333-4333-8333-333333333333";
const ITEM = "44444444-4444-4444-8444-444444444444";
const PLAN = "77777777-7777-4777-8777-777777777777";
const OTHER_PLAN = "78787878-7878-4878-8878-787878787878";
const ANALYSIS = { jobId: JOB, planKey: PLAN } as never;
const NAVIGATION = { selectionKey: `job:${JOB}`, returnHref: "/suivi", resumeItemId: null };

async function visit(query: Record<string, string | string[] | undefined>) {
  try {
    return { element: await AffaireTakeoffPage({ params: Promise.resolve({ projectId: PROJECT }), searchParams: Promise.resolve(query) }) };
  } catch (error) {
    if ((error as Error).message === "NOT_FOUND") return { notFound: true as const };
    throw error;
  }
}

/** The screen the page renders, found in its tree. */
function screenOf(node: ReactNode): ReactElement<Record<string, unknown>> | null {
  if (!isValidElement(node)) return null;
  if (node.type === TakeoffItemDetailScreen) return node as ReactElement<Record<string, unknown>>;
  const children = (node.props as { children?: ReactNode }).children;
  for (const child of Array.isArray(children) ? children : [children]) {
    const found = screenOf(child);
    if (found) return found;
  }
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getUserContext).mockResolvedValue({ tenantId: "tenant", profile: { id: "member" } } as never);
  vi.mocked(isTakeoffEnabled).mockResolvedValue(true);
  vi.mocked(openAnalysisPerimeter).mockResolvedValue({ analysis: ANALYSIS, navigation: NAVIGATION });
});

describe("the takeoff page's poste detail", () => {
  it("renders the analysis perimeter with the review's opening, the poste optional", async () => {
    for (const query of [{ postePlan: PLAN, posteAnalyse: JOB, poste: ITEM, versionId: VERSION }, { postePlan: PLAN, posteAnalyse: JOB }]) {
      const screen = screenOf((await visit(query)).element);
      expect(screen?.props).toMatchObject({ projectId: PROJECT, analysis: ANALYSIS, reviewNavigation: NAVIGATION });
      expect(openAnalysisPerimeter).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: PROJECT, jobId: JOB, planKey: PLAN,
        versionId: query.versionId }));
    }
  });

  it("renders the same screen, with no analysis, over the whole affaire or one plan", async () => {
    for (const query of [{ poste: ITEM }, { poste: ITEM, postePlan: PLAN }]) {
      const screen = screenOf((await visit(query)).element);
      expect(screen?.props.analysis).toBeUndefined();
    }
    expect(openAnalysisPerimeter).not.toHaveBeenCalled();
  });

  it.each([
    ["the opening refuses it (scope, job, plan, poste)", { postePlan: OTHER_PLAN, posteAnalyse: JOB, poste: ITEM }, true],
    ["an analysis over the whole affaire", { posteAnalyse: JOB, poste: ITEM }, false],
    ["an analysis given twice", { postePlan: PLAN, posteAnalyse: [JOB, JOB], poste: ITEM }, false],
    ["a version given twice", { postePlan: PLAN, posteAnalyse: JOB, versionId: [VERSION, VERSION] }, false],
  ])("is « not found » when %s", async (_case, query, opens) => {
    if (opens) vi.mocked(openAnalysisPerimeter).mockResolvedValue(null);
    expect(await visit(query)).toEqual({ notFound: true });
    if (!opens) expect(openAnalysisPerimeter).not.toHaveBeenCalled();
  });
});

describe("« Compter les objets » on the takeoff page", () => {
  const SHEET = { planFileId: PLAN, name: "Plan fictif.pdf", pageCount: 2, projectName: "Affaire fictive", canWrite: true, plan: null };

  it("opens the sheet asked for, its page checked against the plan's", async () => {
    vi.mocked(readObjectSheet).mockResolvedValue(SHEET);
    const { element } = await visit({ objets: PLAN, page: "2" }) as { element: ReactElement<Record<string, unknown>> };
    expect(element.props).toEqual({ projectId: PROJECT, sheet: SHEET, page: 2 });
    for (const query of [{ objets: PLAN, page: "3" }, { objets: PLAN, page: "0" }, { objets: "plan" }, { objets: [PLAN, PLAN] }]) {
      expect(await visit(query)).toEqual({ notFound: true });
    }
  });

  it("is « not found » while the company does not have it, and says any other failure", async () => {
    vi.mocked(readObjectSheet).mockRejectedValueOnce(Object.assign(new Error("Le comptage n’est pas ouvert."), { status: 404 }));
    expect(await visit({ objets: PLAN })).toEqual({ notFound: true });
    vi.mocked(readObjectSheet).mockRejectedValueOnce(Object.assign(new Error("lecture impossible"), { status: 500 }));
    await expect(visit({ objets: PLAN })).rejects.toThrow("lecture impossible");
  });

  it("tells the poste's detail whether the company has it", async () => {
    vi.mocked(objectReadingOffered).mockResolvedValueOnce(true);
    expect(screenOf((await visit({ poste: ITEM })).element)?.props.objectsOffered).toBe(true);
    expect(objectReadingOffered).toHaveBeenCalledWith("tenant");
    expect(screenOf((await visit({ poste: ITEM })).element)?.props.objectsOffered).toBe(false);
  });
});

describe("the takeoff page's reads", () => {
  it("reads the automatic start's activation only for a former launch link and for the zone", async () => {
    await visit({ postePlan: PLAN, posteAnalyse: JOB, poste: ITEM });
    await visit({ poste: ITEM });
    expect(isTakeoffLaunchActive).not.toHaveBeenCalled();

    await expect(visit({ launch: "1", launchPlanSet: PLAN })).rejects.toThrow(/^REDIRECT /u);
    expect(isTakeoffLaunchActive).toHaveBeenCalledTimes(1);

    // Off: the former link opens the zone, which is told so from the same read.
    vi.mocked(isTakeoffLaunchActive).mockClear().mockResolvedValueOnce(false);
    const zone = (await visit({ launch: "1" })).element as ReactElement<{ launchRequestsActive: boolean }>;
    expect(zone.props.launchRequestsActive).toBe(false);
    expect(isTakeoffLaunchActive).toHaveBeenCalledTimes(1);
  });

  it("reads the affaire's name alongside the perimeter's opening, and still answers « not found » for a refused perimeter", async () => {
    let opened!: (value: Awaited<ReturnType<typeof openAnalysisPerimeter>>) => void;
    vi.mocked(openAnalysisPerimeter).mockReturnValueOnce(new Promise((resolve) => { opened = resolve; }));
    const page = visit({ postePlan: PLAN, posteAnalyse: JOB, poste: ITEM });
    await vi.waitFor(() => expect(openAnalysisPerimeter).toHaveBeenCalled());
    expect(fetchAffaireProjectBasic).toHaveBeenCalledWith(PROJECT);
    opened({ analysis: ANALYSIS, navigation: null });
    expect(screenOf((await page).element)?.props.analysis).toBe(ANALYSIS);

    vi.mocked(openAnalysisPerimeter).mockResolvedValueOnce(null);
    vi.mocked(fetchAffaireProjectBasic).mockRejectedValueOnce(new Error("lecture refusée"));
    expect(await visit({ postePlan: PLAN, posteAnalyse: JOB, poste: ITEM })).toEqual({ notFound: true });
  });
});
