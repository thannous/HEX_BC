import { describe, expect, it, vi } from "vitest";

import { PLAN_REVIEW_RESUME_ITEM, planReviewHref, readPlanReviewContext, readPlanReviewProgress, rememberPlanReviewProgress } from "@/lib/takeoff/plan-review-navigation";
import { takeoffDpgfExceptionsHref, takeoffReviewHref } from "@/lib/takeoff/review-href";

// The links to a takeoff's review were written by hand in each screen; the journeys compare them as strings, so the
// builder keeps their exact shape: the version first, then the review mode, the view, the DPGF view and the line.

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const JOB_ID = "22222222-2222-4222-8222-222222222222";
const VERSION_ID = "33333333-3333-4333-8333-333333333333";
const LINE_ID = "44444444-4444-4444-8444-444444444444";
const REVIEW = `/dashboard/affaires/${PROJECT_ID}/takeoff/${JOB_ID}/review`;
const ids = { projectId: PROJECT_ID, jobId: JOB_ID, versionId: VERSION_ID };

describe("takeoffReviewHref", () => {
  it("uses an affaire-only URL without an empty parameter", () => {
    expect(takeoffReviewHref({ projectId: PROJECT_ID, jobId: JOB_ID })).toBe(REVIEW);
    expect(takeoffReviewHref({ ...ids, versionId: null, targeted: true, line: LINE_ID }))
      .toBe(`${REVIEW}/targeted?line=${LINE_ID}`);
  });

  it("opens the review on the estimate version", () => {
    expect(takeoffReviewHref(ids)).toBe(`${REVIEW}?versionId=${VERSION_ID}`);
  });

  it("opens the targeted review, on a line when one is named", () => {
    expect(takeoffReviewHref({ ...ids, targeted: true })).toBe(`${REVIEW}/targeted?versionId=${VERSION_ID}`);
    expect(takeoffReviewHref({ ...ids, targeted: true, line: LINE_ID }))
      .toBe(`${REVIEW}/targeted?versionId=${VERSION_ID}&line=${LINE_ID}`);
    expect(takeoffReviewHref({ ...ids, targeted: true, questions: true })).toBe(`${REVIEW}/targeted?versionId=${VERSION_ID}&questions=1`);
    expect(takeoffReviewHref({ ...ids, targeted: true, questions: "ecartes", sheet: LINE_ID })).toBe(`${REVIEW}/targeted?versionId=${VERSION_ID}&questions=ecartes&feuille=${LINE_ID}`);
  });

  it("keeps the order version, mode, view, DPGF view, line", () => {
    expect(takeoffReviewHref({ ...ids, line: LINE_ID, view: "dpgf", reviewMode: "production" }))
      .toBe(`${REVIEW}?versionId=${VERSION_ID}&reviewMode=production&view=dpgf&line=${LINE_ID}`);
  });

  it("encodes the query values", () => {
    expect(takeoffReviewHref({ ...ids, versionId: "a b&c", line: "x/y" }))
      .toBe(`${REVIEW}?versionId=a%20b%26c&line=x%2Fy`);
  });
});

describe("takeoffDpgfExceptionsHref", () => {
  it("opens the DPGF exceptions, after the review mode when one is named", () => {
    expect(takeoffDpgfExceptionsHref(ids)).toBe(`${REVIEW}?versionId=${VERSION_ID}&view=dpgf&dpgfView=exceptions_only`);
    expect(takeoffDpgfExceptionsHref({ ...ids, reviewMode: "validation" }))
      .toBe(`${REVIEW}?versionId=${VERSION_ID}&reviewMode=validation&view=dpgf&dpgfView=exceptions_only`);
  });
});

describe("contextual plan review", () => {
  const selectionKey = `request:${VERSION_ID}`;

  it("returns to the activity with its filters, without the level an old link still names", () => {
    const url = new URL(planReviewHref({ ...ids, selectionKey, returnQuery: "tab=jobs&status=done&level=A" }), "http://localhost");
    const back = new URL(readPlanReviewContext(PROJECT_ID, JOB_ID, url.searchParams)!.returnHref, "http://localhost");
    expect(back.searchParams.get("status")).toBe("done");
    expect(back.searchParams.has("level")).toBe(false);
  });

  it("keeps the PDF selected when opening and returning from a grouped reading", () => {
    const url = new URL(planReviewHref({...ids, selectionKey, returnQuery:"view=takeoff", file:{id:LINE_ID,name:"Feuille Ouest.pdf"}}), "http://localhost");
    expect(url.searchParams.get("planLu")).toBe(LINE_ID);
    expect(url.searchParams.get("nomPlanLu")).toBe("Feuille Ouest.pdf");
    expect(readPlanReviewContext(PROJECT_ID, JOB_ID, url.searchParams)?.returnHref).toContain(`copieSuivie=${LINE_ID}`);
  });
  it("returns to the same affaire and preserves the embedded follow-up filters", () => {
    const url = new URL(planReviewHref({ ...ids, selectionKey, itemId: LINE_ID,
      returnQuery: "view=takeoff&metreDetails=1&status=action_required&tab=jobs&offset=20&next=https%3A%2F%2Fexample.org&launch=1" }), "http://localhost");
    expect(url.pathname).toBe(REVIEW);
    expect(url.searchParams.get("versionId")).toBe(VERSION_ID);
    expect(url.searchParams.has("poste")).toBe(false);
    expect(readPlanReviewContext(PROJECT_ID, JOB_ID, url.searchParams)).toEqual({ selectionKey, resumedItemId: LINE_ID,
      returnHref: `/dashboard/affaires/${PROJECT_ID}?view=takeoff&metreDetails=1&tab=jobs&status=action_required&offset=20`
        + `&lectureAnalyse=request%3A${VERSION_ID}&planSuivi=${JOB_ID}#metre` });
  });

  it("preserves only explicit, unambiguous plan filters and sorting on the way back", () => {
    const back = (filter: string) => {
      const url = new URL(planReviewHref({ ...ids, selectionKey, returnQuery: `view=takeoff&${filter}` }), "http://localhost");
      return readPlanReviewContext(PROJECT_ID, JOB_ID, url.searchParams)?.returnHref;
    };
    expect(back("plansAVerifier=1")).toContain("plansAVerifier=1");
    expect(back("plansAVerifier=1&plansAVerifier=1")).not.toContain("plansAVerifier");
    expect(back("plansAVerifier=0")).not.toContain("plansAVerifier");
    expect(back("plansAnomalies=1&triPlans=postes")).toContain("plansAnomalies=1&triPlans=postes");
    expect(back("plansAVerifier=1&triPlans=anomalies")).toContain("plansAVerifier=1&triPlans=anomalies");
    expect(back("plansAVerifier=1&plansAnomalies=1")).not.toMatch(/plansAnomalies|plansAVerifier/);
    expect(back("triPlans=postes&triPlans=anomalies")).not.toContain("triPlans");
    expect(back("triPlans=autre")).not.toContain("triPlans");
  });

  it("drops ambiguous resume hints and does not accept a mismatched standalone reading", () => {
    const url = new URL(planReviewHref({ ...ids, selectionKey: `job:${JOB_ID}`, itemId: LINE_ID, returnQuery: "tab=jobs" }), "http://localhost");
    url.searchParams.append(PLAN_REVIEW_RESUME_ITEM, LINE_ID);
    expect(readPlanReviewContext(PROJECT_ID, JOB_ID, url.searchParams)).toMatchObject({ resumedItemId: null,
      returnHref: `/dashboard/affaires/${PROJECT_ID}/takeoff?tab=jobs&lectureAnalyse=job%3A${JOB_ID}&planSuivi=${JOB_ID}` });
    expect(readPlanReviewContext(PROJECT_ID, LINE_ID, url.searchParams)).toBeNull();
  });

  it("scopes the remembered item and keeps a document fallback when browser storage fails", () => {
    vi.stubGlobal("window", { get localStorage() { throw new Error("Unavailable storage"); } });
    try {
      const progress = { jobId: JOB_ID, itemId: LINE_ID };
      rememberPlanReviewProgress("tenant:member", PROJECT_ID, selectionKey, progress);
      expect(readPlanReviewProgress("tenant:member", PROJECT_ID, selectionKey)).toEqual(progress);
      expect(readPlanReviewProgress("tenant:reader", PROJECT_ID, selectionKey)).toBeNull();
      expect(readPlanReviewProgress("tenant:member", VERSION_ID, selectionKey)).toBeNull();
      expect(readPlanReviewProgress("tenant:member", PROJECT_ID, `job:${JOB_ID}`)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
