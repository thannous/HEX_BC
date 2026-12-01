import { beforeAll, describe, expect, it } from "vitest";

import { OVERVIEW_DETAIL_PLANS, buildOverviewDetailPdf, type OverviewDetailSheet } from "../../../../e2e/army/takeoff/overview-detail-plans-fixture";
import { zoneCoverageGuidance } from "@/lib/takeoff/targeted-review";
import { readRuleInputs } from "@/lib/takeoff/rules/contracts";
import { evaluateTakeoffRules, type RuleLine, type RulePage } from "@/lib/takeoff/rules/evaluate";
import { buildTakeoffVectorPersistence } from "@/lib/takeoff/vectors/worker-persistence-server";
import { readTakeoffVectorPages } from "@/lib/takeoff/vectors/worker-server";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

const { designation, expected, level, runs, sheets } = OVERVIEW_DETAIL_PLANS;
const COVERAGE = "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN";

describe("D14 on two separately scaled fictional PDFs", () => {
  const pages: RulePage[] = [];
  const lines: RuleLine[] = [];
  let overview: RuleLine;
  let detail: RuleLine;
  let reviewItem: Parameters<typeof zoneCoverageGuidance>[0];

  beforeAll(async () => {
    const documents = await Promise.all((["overview", "detail"] as const).map(async (sheet: OverviewDetailSheet) => {
      const { fileName } = sheets[sheet];
      const bytes = Uint8Array.from(await buildOverviewDetailPdf(sheet)).buffer;
      const document = { kind: "job_upload", job_id: sheet } as const;
      const outcomes = await readTakeoffVectorPages({ fileName, mimeType: "application/pdf", bytes,
        originalPdfSources: [{ fileName, bytes, pages: [1], document }] });
      expect(outcomes.map((outcome) => outcome.error)).toEqual([null]);
      return { sheet, ...buildTakeoffVectorPersistence(outcomes, []) };
    }));
    for (const [order, measured] of documents.entries()) {
      const { sheet, pages: [page], items, geometries } = measured;
      pages.push({ key: page.id, job_id: sheet, order, ...page.reading.location, scale: page.reading.scale,
        denominator: page.reading.scale.denominator, anchors: page.rule_anchors });
      for (const item of items) {
        const geometry = geometries.find((row) => row.takeoff_item_id === item.id)?.geometry;
        if (!geometry) throw new Error(`Missing geometry for ${sheet} / ${item.designation}`);
        lines.push({ id: item.id, job_id: sheet, page_key: page.id, designation: item.designation,
          unit: item.unit, quantity: item.quantity, is_excluded: item.designation !== designation, frozen: false,
          inputs: readRuleInputs(item.metadata), geometry });
        if (sheet === "overview" && item.designation === designation) {
          reviewItem = { ...item, is_excluded: false, is_verified: false };
        }
      }
    }
    overview = getLine("overview", designation);
    detail = getLine("detail", designation);
  });

  function getLine(sheet: OverviewDetailSheet, name: string) {
    const line = lines.find((line) => line.job_id === sheet && line.designation === name);
    if (!line) throw new Error(`Missing reading for ${sheet} / ${name}`);
    return line;
  }

  function evaluateOverview(quantity: number, geometry = overview.geometry, peers = lines) {
    const { results } = evaluateTakeoffRules({ pages, lines: peers.map((line) =>
      line.id === overview.id ? { ...line, quantity, geometry } : line) });
    return results.get(overview.id) ?? [];
  }

  it("reads the two title-block scales, common dashed axes and the isolated legend from the PDFs", () => {
    expect(pages.map((page) => [page.level, page.zone, page.scale?.status, page.denominator])).toEqual([
      [level, "Z1", "format", 100], [level, "Z2", "format", 50],
    ]);
    expect([overview.quantity, detail.quantity]).toEqual([expected.overview_m, expected.detail_m]);
    expect(lines.filter((line) => line.designation !== designation).map((line) => [line.job_id, line.quantity]))
      .toEqual([["detail", runs.legend.length_m]]);
    expect(evaluateOverview(overview.quantity).find((rule) => rule.rule === "zone_overlap")).toMatchObject({
      code: "ZONE_OVERLAP_DUPLICATE",
      details: { overlap_m: expected.shared_m, partners: [expect.objectContaining({ item_id: detail.id, plan: "enlarged" })] },
    });
  });

  it("warns for the missing branch but neither for the notch nor because of the sample", () => {
    const rule = (peers: RuleLine[]) => evaluateOverview(overview.quantity, overview.geometry, peers)
      .find((entry) => entry.rule === "zone_coverage");
    const coverage = rule(lines);
    const withoutLegend = rule([overview, detail]);
    expect([
      [coverage?.code, coverage?.details?.uncovered_m],
      [withoutLegend?.code, withoutLegend?.details?.uncovered_m],
    ]).toEqual([[COVERAGE, runs.missing.length_m], [COVERAGE, runs.missing.length_m]]);
    expect(coverage?.reason).toContain("Z2");
  });

  it("keeps a sample three centimetres outside the detail from activating coverage for the whole network", () => {
    const sample = lines.find((line) => line.designation !== designation)!;
    const walls = pages.find((page) => page.job_id === "detail")!.anchors!.lines;
    const x = Math.min(...walls.flatMap(([x0, , x1]) => [x0, x1])) + 0.4;
    const y = Math.min(...walls.flatMap(([, y0, , y1]) => [y0, y1])) - 0.03;
    const outside: RuleLine = { ...sample, geometry: { ...sample.geometry!, segments_m: [[x, y, x + 3, y]] } };
    const results = evaluateOverview(overview.quantity, overview.geometry, [overview, outside]);
    expect(results.find((rule) => rule.rule === "zone_coverage")).toBeUndefined();
  });

  it("attributes coverage to each measured centreline separately", () => {
    const geometry = overview.geometry!;
    const [left, bottom] = sheets.overview.offset;
    const sheetHeight = OVERVIEW_DETAIL_PLANS.pageSize_pt[1];
    const metresPerPoint = MM_PER_POINT * sheets.overview.denominator / 1000;
    const toBuilding = ([x, y]: readonly number[]) => [x - left * metresPerPoint, (sheetHeight - bottom) * metresPerPoint - y];
    const cases = [
      [runs.common, "ZONE_COVERAGE_COMPLETE", null],
      [runs.return, "ZONE_COVERAGE_COMPLETE", null],
      [runs.riser, "ZONE_COVERAGE_COMPLETE", null],
      [runs.dashed, "ZONE_COVERAGE_COMPLETE", null],
      [runs.missing, COVERAGE, 3],
      [runs.notch, null, null],
      [runs.beyondDetail, null, null],
    ] as const;
    const observed = cases.map(([run]) => {
      const samePoint = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.001;
      const segment = geometry.segments_m.find((axis) => {
        const [start, end] = [toBuilding(axis.slice(0, 2)), toBuilding(axis.slice(2))];
        return (samePoint(start, run.from) && samePoint(end, run.to)) || (samePoint(end, run.from) && samePoint(start, run.to));
      });
      if (!segment) throw new Error(`The overview did not draw the axis from ${run.from.join(",")} to ${run.to.join(",")}.`);
      const coverage = evaluateOverview(overview.quantity, { ...geometry, segments_m: [segment] })
        .find((entry) => entry.rule === "zone_coverage");
      return [coverage?.code ?? null, coverage?.details?.uncovered_m ?? null];
    });
    expect(observed).toEqual(cases.map(([, code, length]) => [code, length]));
  });

  it("offers the exact guided reduction after removing only the duplicate", () => {
    const quantity = overview.quantity - expected.shared_m;
    const rule_results = evaluateOverview(quantity);
    expect(rule_results.find((rule) => rule.rule === "zone_overlap")?.code).toBe("ZONE_OVERLAP_RESOLVED");
    const guidance = zoneCoverageGuidance({ ...reviewItem, quantity, rule_results, rules_stale: false });
    expect(guidance).toMatchObject({ uncovered_m: runs.missing.length_m, reduce_to: expected.overview_after_removal_m, whole: false });
    expect(evaluateOverview(expected.overview_after_removal_m).find((rule) => rule.rule === "zone_coverage")?.code)
      .toBe("ZONE_COVERAGE_RESOLVED");
  });
});
