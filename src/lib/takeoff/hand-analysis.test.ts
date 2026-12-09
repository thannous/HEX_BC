import { describe, expect, it } from "vitest";

import { buildHandAnalysisSnapshot, retainedHandAnalysisPages, type HandAnalysisPlanFile } from "./hand-analysis";
import { describeHandAnalysisPages, HAND_ANALYSIS_REFUSALS } from "./hand-analysis-contracts";
import { createEmptyTakeoffPreparation } from "./preparation";
import { parsePreparationSnapshot } from "./preparation-source-loader";
import { getPreparationPlanSourceVersion, toPreparationPlanSource } from "./preparation-sources";

// The snapshot a hand analysis seals and the pages it opens. Fictional identifiers.

const MEMBER = "22222222-2222-4222-8222-222222222222";
const SET = "33333333-3333-4333-8333-333333333333";
const FILE = "44444444-4444-4444-8444-444444444444";
const SHA = "a".repeat(64);
const file: HandAnalysisPlanFile = {
  id: FILE, plan_set_id: SET, file_path: `tenant/${SET}/${FILE}/plan-fictif.pdf`, file_name: "plan-fictif.pdf",
  file_size_bytes: 1234, file_hash: null, page_count: null, updated_at: "2026-12-09T08:00:00+00:00",
  metadata: { original_file_name: "Plan fictif - plomberie R+1.pdf" },
};

describe("buildHandAnalysisSnapshot", () => {
  it("seals this one plan, its bytes' digest and its pages, without any engine", () => {
    const snapshot = buildHandAnalysisSnapshot({ file, contentSha256: SHA, pages: [2, 3], confirmedBy: MEMBER,
      confirmedAt: "2026-12-09T09:00:00.000Z" });
    expect(snapshot).toMatchObject({ schema_version: 1, preparation_revision: 1, confirmed_by: MEMBER,
      readiness: { can_launch: true } });
    expect(snapshot).not.toHaveProperty("execution_selection");
    expect(snapshot.preparation.processing).toEqual({ level: null, provider: "auto" });
    expect(snapshot.preparation.destination).toMatchObject({ kind: "analysis_only", estimate_version_id: null });
    expect(snapshot.preparation.sources).toHaveLength(1);
    expect(snapshot.preparation.sources[0]).toMatchObject({ document_id: FILE, kind: "plan", active: true, confirmed: true,
      plan_set_id: SET, file_path: file.file_path, page_count: null, content_hash: SHA, pages: [2, 3],
      source_updated_at: file.updated_at, document_name: "Plan fictif - plomberie R+1.pdf" });
  });

  it("is read back by the readers of an analysis's plan as a reading's snapshot is", () => {
    const snapshot = buildHandAnalysisSnapshot({ file, contentSha256: SHA, pages: [], confirmedBy: MEMBER,
      confirmedAt: "2026-12-09T09:00:00.000Z" });
    const stored = JSON.parse(JSON.stringify(snapshot)) as unknown;
    expect(parsePreparationSnapshot(stored)?.preparation.sources[0]).toMatchObject({ document_id: FILE, content_hash: SHA, pages: [] });
  });
});

describe("retainedHandAnalysisPages", () => {
  const draft = (pages: number[], version = getPreparationPlanSourceVersion(file)) => ({ ...createEmptyTakeoffPreparation(),
    sources: [{ ...toPreparationPlanSource(file), source_version: version, pages }] });

  it("opens the whole plan when nothing is retained", () => {
    expect(retainedHandAnalysisPages(null, file)).toBeNull();
    expect(retainedHandAnalysisPages(draft([]), file)).toBeNull();
  });

  it("opens the pages retained for this very copy, in ascending order", () => {
    expect(retainedHandAnalysisPages(draft([7, 2, 2]), file)).toEqual([2, 7]);
  });

  it("ignores the pages retained for another copy of the plan", () => {
    expect(retainedHandAnalysisPages(draft([2], "0".repeat(64)), file)).toBeNull();
  });
});

describe("the words of a hand analysis", () => {
  it("names the pages the confirmation opens", () => {
    expect(describeHandAnalysisPages(null, 4)).toBe("ses 4 pages");
    expect(describeHandAnalysisPages(null, 1)).toBe("sa page unique");
    expect(describeHandAnalysisPages(null, null)).toBe("toutes ses pages");
    expect(describeHandAnalysisPages([3], 9)).toBe("sa page 3");
    expect(describeHandAnalysisPages([2, 5, 7], 9)).toBe("ses pages 2, 5 et 7");
  });

  it("never words a refusal as a reading that failed", () => {
    for (const sentence of Object.values(HAND_ANALYSIS_REFUSALS)) expect(sentence).not.toMatch(/introuvable|incertain/i);
  });
});
