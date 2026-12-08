import { beforeEach, describe, expect, it, vi } from "vitest";

// The analysis perimeter opened in place (« Périmètre », « Cette analyse »): the takeoff page's own opening, on the poste
// shown. Ways it could mislead: an argument that is not an identifier handed to the opening, the poste or the version
// named otherwise than the page names them, a refusal (scope, access, a poste the analysis does not hold) read as a
// success or as a failure of another kind.

vi.mock("server-only", () => ({}));
const perimeter = vi.hoisted(() => ({ openAnalysisPerimeter: vi.fn() }));
vi.mock("@/lib/takeoff/analysis-perimeter-server", () => perimeter);
vi.mock("@/lib/takeoff/analysis-review-server", () => ({ readAnalysisReviewPage: vi.fn() }));

import { ApiError } from "@/lib/http/api-response";

import { openAnalysisPerimeterAction } from "./takeoff-analysis-review";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const JOB = "22222222-2222-4222-8222-222222222222";
const PLAN = "33333333-3333-4333-8333-333333333333";
const ITEM = "44444444-4444-4444-8444-444444444444";
const VERSION = "55555555-5555-4555-8555-555555555555";
const ANALYSIS = { jobId: JOB, planKey: PLAN };

beforeEach(() => {
  vi.clearAllMocks();
  perimeter.openAnalysisPerimeter.mockResolvedValue({ analysis: ANALYSIS, navigation: null });
});

describe("openAnalysisPerimeterAction", () => {
  it("opens the analysis on the poste shown, as the takeoff page's address names it", async () => {
    expect(await openAnalysisPerimeterAction(PROJECT, JOB, PLAN, null, ITEM)).toEqual({ ok: true, data: ANALYSIS });
    const [input] = perimeter.openAnalysisPerimeter.mock.calls[0]!;
    expect(input).toMatchObject({ projectId: PROJECT, jobId: JOB, planKey: PLAN, versionId: undefined });
    expect(Object.fromEntries(input.search)).toEqual({ poste: ITEM });
  });

  it("names the estimate version given, to the scope check and on the address read", async () => {
    await openAnalysisPerimeterAction(PROJECT, JOB, PLAN, VERSION, ITEM);
    const [input] = perimeter.openAnalysisPerimeter.mock.calls[0]!;
    expect(input.versionId).toBe(VERSION);
    expect(Object.fromEntries(input.search)).toEqual({ poste: ITEM, versionId: VERSION });
  });

  const invalid: Array<[string, Parameters<typeof openAnalysisPerimeterAction>]> = [
    ["the affaire", ["affaire", JOB, PLAN, null, ITEM]],
    ["the analysis", [PROJECT, "", PLAN, null, ITEM]],
    ["the plan", [PROJECT, JOB, "plan-rdc", null, ITEM]],
    ["the poste", [PROJECT, JOB, PLAN, null, ""]],
    ["the version", [PROJECT, JOB, PLAN, "v2", ITEM]],
  ];
  it.each(invalid)("refuses %s that is not an identifier (400), opening nothing", async (_case, args) => {
    expect(await openAnalysisPerimeterAction(...args)).toEqual({ ok: false, status: 400, message: "Analyse invalide." });
    expect(perimeter.openAnalysisPerimeter).not.toHaveBeenCalled();
  });

  it("reads every refusal of the opening as the page's « not found » (404)", async () => {
    perimeter.openAnalysisPerimeter.mockResolvedValue(null);
    expect(await openAnalysisPerimeterAction(PROJECT, JOB, PLAN, null, ITEM))
      .toEqual({ ok: false, status: 404, message: "Cette analyse ne liste pas ce poste." });
  });

  it.each([401, 403, 404, 409] as const)("keeps the status of a refusal the opening throws (%i)", async (status) => {
    perimeter.openAnalysisPerimeter.mockRejectedValue(new ApiError({ status, code: "REFUSED", message: "x" }));
    expect(await openAnalysisPerimeterAction(PROJECT, JOB, PLAN, null, ITEM))
      .toEqual({ ok: false, status, message: "Impossible de lire les postes de cette analyse." });
  });

  it("answers 500 for any other failure, without its message", async () => {
    perimeter.openAnalysisPerimeter.mockRejectedValue(new Error("connexion perdue (fictif)"));
    expect(await openAnalysisPerimeterAction(PROJECT, JOB, PLAN, null, ITEM))
      .toEqual({ ok: false, status: 500, message: "Impossible de lire les postes de cette analyse." });
  });
});
