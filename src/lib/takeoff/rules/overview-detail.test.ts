import { beforeAll, describe, expect, it, vi } from "vitest";

import { OVERVIEW_DETAIL_PLANS, type OverviewDetailSheet } from "@/lib/takeoff/bench/fictional-plans/overview-detail";
import type { QuantityReduction } from "@/lib/takeoff/quantity-reductions";
import { zoneCoverageGuidance, zoneOverlapGuidance } from "@/lib/takeoff/targeted-review";
import { readRuleInputs } from "@/lib/takeoff/rules/contracts";
import { evaluateTakeoffRules, type RuleLine, type RulePage } from "@/lib/takeoff/rules/evaluate";
import { planRevisionSelection, type PlanRevisionSource } from "@/lib/takeoff/rules/plan-revisions";
import { buildTakeoffVectorPersistence } from "@/lib/takeoff/vectors/worker-persistence-server";
import { readTakeoffVectorPages } from "@/lib/takeoff/vectors/worker-server";
import { MM_PER_POINT, pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { readTi699Pdf, readTi757Pdf, TI757_FILE_NAME } from "@/lib/takeoff/bench/fictional-plans/detail-scale-fixture";
import { detailScaleMatches } from "@/lib/takeoff/rules/detail-scale";
import { PageAnchorsSchema, REGISTRATION, type PageAnchors } from "@/lib/takeoff/rules/registration";
import { readDetailScaleWarnings } from "@/lib/takeoff/detail-scale-review-server";
import { createSupabaseFake, servedRows } from "@/lib/takeoff/metre-m3.test-utils";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import type { TakeoffJobDetailResponse } from "@/lib/takeoff/types";

const { designation, expected, level, runs, sheets } = OVERVIEW_DETAIL_PLANS;
const COVERAGE = "ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

describe("D14 on two separately scaled fictional PDFs", () => {
  const pages: RulePage[] = [];
  const lines: RuleLine[] = [];
  let overview: RuleLine;
  let detail: RuleLine;
  let reviewItem: Parameters<typeof zoneCoverageGuidance>[0];

  async function readSheet(sheet: OverviewDetailSheet, jobId: string = sheet, fileName: string = sheets[sheet].fileName) {
    const bytes = Uint8Array.from(await readTi699Pdf(sheet)).buffer;
    const document = { kind: "job_upload", job_id: jobId } as const;
    const outcomes = await readTakeoffVectorPages({ fileName, mimeType: "application/pdf", bytes,
      originalPdfSources: [{ fileName, bytes, pages: [1], document }] });
    expect(outcomes.map((outcome) => outcome.error)).toEqual([null]);
    return buildTakeoffVectorPersistence(outcomes, []);
  }

  beforeAll(async () => {
    const documents = await Promise.all((["overview", "detail"] as const).map(async (sheet) => ({ sheet, ...await readSheet(sheet) })));
    for (const [order, measured] of documents.entries()) {
      const { sheet, pages: [page], items, geometries } = measured;
      pages.push({ key: page.id, job_id: sheet, order, ...page.reading.location, scale: page.reading.scale,
        denominator: page.reading.scale.denominator, anchors: PageAnchorsSchema.parse(page.rule_anchors) });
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

  function evaluateStored(quantity: number, reductions: readonly QuantityReduction[], partners = lines,
    { geometry = overview.geometry, reviewPages = pages } = {}) {
    const { results } = evaluateTakeoffRules({ pages: reviewPages, lines: partners.map((line) => line.id === overview.id
      ? { ...line, quantity, quantity_reductions: reductions, geometry } : { ...line, quantity_reductions: line.quantity_reductions ?? [] }) });
    const rules = results.get(overview.id) ?? [];
    const item = { ...reviewItem, quantity, quantity_reductions: reductions, rule_results: rules, rules_stale: false };
    return { results, item, overlap: rules.find((rule) => rule.rule === "zone_overlap"), coverage: rules.find((rule) => rule.rule === "zone_coverage") };
  }

  it("reviews the new detail without repeating its predecessor's coverage withdrawal or blocking the separate duplicate", async () => {
    const detailA = { document_id: "detail-a", document_name: "Détail A.pdf", logical_document_id: "detail", revision: "A",
      content_hash: "a".repeat(64), source_version: "a" } satisfies PlanRevisionSource;
    const detailB = { ...detailA, document_id: "detail-b", document_name: "Détail B.pdf", revision: "B",
      content_hash: "b".repeat(64), source_version: "b" };
    const fingerprint = ({ document_id, content_hash }: typeof detailA) => ({ document_id, content_hash });
    const selection = planRevisionSelection([detailA, detailB], [{ left: fingerprint(detailA), right: fingerprint(detailB), choice: "right" }]);

    const initial = evaluateStored(46, []);
    const initialCoverage = zoneCoverageGuidance(initial.item);
    const targetA = initialCoverage?.reduction_target;
    if (targetA?.reason !== "coverage" || initialCoverage?.reduce_to == null) throw new Error("Missing initial coverage withdrawal");
    expect(targetA.detail_page_id).toBe(detail.page_key);
    const quantity = initialCoverage.reduce_to;
    expect(quantity).toBe(43);
    const saved: QuantityReduction[] = JSON.parse(JSON.stringify([{ ...targetA, removed_mm: 3000 }]));
    const afterA = evaluateStored(quantity, saved);
    expect(afterA.coverage?.code).toBe("ZONE_COVERAGE_RESOLVED");
    expect(zoneOverlapGuidance(afterA.item)).toMatchObject({ overlap_m: 36, reduce_to: 7 });

    const [overviewPage, detailPage] = pages;
    const stale = evaluateStored(quantity, saved, lines, { reviewPages: [overviewPage, { ...detailPage, revisionIssues: selection(detailA) }] });
    for (const line of [overview, detail]) {
      const rules = stale.results.get(line.id) ?? [];
      const warning = rules.find((entry) => entry.rule === "plan_revision");
      expect(warning).toMatchObject({ status: "fail", code: "PLAN_REVISION_CONFLICT" });
      expect(warning?.reason).toContain("le détail ne peut faire foi");
      expect(warning?.reason).toContain("« Détail A.pdf » (indice A) est remplacé par « Détail B.pdf » (indice B)");
      const overlap = rules.find((entry) => entry.rule === "zone_overlap");
      expect(overlap).toMatchObject({ code: "ZONE_OVERLAP_DUPLICATE", details: { overlap_m: 36 } });
      expect(overlap?.details?.partners?.[0]?.plan).toBeUndefined();
    }
    expect(stale.coverage).toBeUndefined();
    expect(zoneCoverageGuidance(stale.item)).toBeNull();
    expect(zoneOverlapGuidance(stale.item)).toMatchObject({ overlap_m: 36, reduce_to: 7,
      reduction_target: { reason: "duplicate", partner_item_id: detail.id } });

    // Re-read the same fictional axes using fresh page and line IDs for the retained revision.
    const reread = await readSheet("detail", detailB.document_id, detailB.document_name);
    const [pageB] = reread.pages;
    const itemB = reread.items.find((item) => item.designation === designation)!;
    const geometryB = reread.geometries.find((row) => row.takeoff_item_id === itemB.id)!.geometry;
    expect(geometryB.segments_m).toEqual(detail.geometry?.segments_m);
    const partnerB: RuleLine = { ...detail, id: itemB.id, job_id: detailB.document_id, page_key: pageB.id,
      quantity: itemB.quantity, geometry: geometryB, inputs: readRuleInputs(itemB.metadata) };
    const reviewPages = [overviewPage, { ...detailPage, key: pageB.id, job_id: partnerB.job_id,
      anchors: PageAnchorsSchema.parse(pageB.rule_anchors), revisionIssues: selection(detailB) }];
    const partners = [overview, partnerB];
    const fresh = evaluateStored(46, [], partners, { reviewPages });
    expect(zoneCoverageGuidance(fresh.item)).toMatchObject({ reduce_to: 43,
      reduction_target: { reason: "coverage", detail_page_id: pageB.id } });

    const current = evaluateStored(quantity, saved, partners, { reviewPages });
    expect(current.item.rule_results.find((rule) => rule.rule === "plan_revision")).toBeUndefined();
    expect(current.coverage).toMatchObject({ code: COVERAGE, status: "fail", details: { uncovered_m: 3 } });
    expect(zoneCoverageGuidance(current.item)).toMatchObject({ uncovered_m: 3, reduce_to: null, whole: false });
    expect(current.coverage?.details?.reduction_target).toBeUndefined();

    expect(current.overlap).toMatchObject({ code: "ZONE_OVERLAP_DUPLICATE", status: "fail", details: { overlap_m: 36,
      partners: [expect.objectContaining({ item_id: partnerB.id, plan: "enlarged" })] } });
    const duplicate = zoneOverlapGuidance(current.item);
    expect(duplicate).toMatchObject({ reduce_to: 7, remove_line: false, reduction_target: { reason: "duplicate", partner_item_id: partnerB.id } });
    if (duplicate?.reduction_target?.reason !== "duplicate" || duplicate.reduce_to == null) throw new Error("Missing duplicate withdrawal for B");
    const afterDuplicate = evaluateStored(duplicate.reduce_to, [...saved, { ...duplicate.reduction_target, removed_mm: 36000 }], partners, { reviewPages });
    expect(afterDuplicate.overlap?.code).toBe("ZONE_OVERLAP_RESOLVED");
    expect(afterDuplicate.coverage).toMatchObject({ code: COVERAGE, status: "fail", details: { uncovered_m: 3 } });
    expect(zoneCoverageGuidance(afterDuplicate.item)).toMatchObject({ reduce_to: null, whole: false });
    expect(duplicate.reduce_to + partnerB.quantity).toBe(43);
  });

  it.each(["coverage", "duplicate"] as const)("keeps the other warning open with %s removed first", (firstReason) => {
    const initial = evaluateStored(overview.quantity, []);
    const duplicateTarget = initial.overlap?.details?.reduction_target;
    const coverageTarget = initial.coverage?.details?.reduction_target;
    expect(duplicateTarget).toMatchObject({ reason: "duplicate", partner_item_id: detail.id });
    expect(coverageTarget).toMatchObject({ reason: "coverage", detail_page_id: detail.page_key });
    if (!duplicateTarget || !coverageTarget) throw new Error("Missing initial reduction targets");
    const duplicate = { ...duplicateTarget, removed_mm: expected.shared_m * 1000 };
    const coverage = { ...coverageTarget, removed_mm: expected.uncovered_m * 1000 };
    const first = firstReason === "coverage" ? coverage : duplicate;
    const second = firstReason === "coverage" ? duplicate : coverage;
    const quantityAfterWithdrawal = ({ item }: ReturnType<typeof evaluateStored>, target: QuantityReduction) => {
      const next = target.reason === "coverage" ? zoneCoverageGuidance(item) : zoneOverlapGuidance(item);
      if (next?.reduce_to == null) throw new Error(`Missing guided withdrawal for ${target.reason}`);
      return next.reduce_to;
    };
    const afterFirst = quantityAfterWithdrawal(initial, first);
    expect(afterFirst).toBe(firstReason === "coverage" ? 43 : 10);
    const partial = evaluateStored(afterFirst, [first]);
    expect([partial.overlap?.status, partial.coverage?.status]).toEqual(firstReason === "coverage" ? ["fail", "pass"] : ["pass", "fail"]);
    expect((firstReason === "coverage" ? partial.overlap : partial.coverage)?.details?.reduction_target)
      .toEqual(firstReason === "coverage" ? duplicateTarget : coverageTarget);
    const final = quantityAfterWithdrawal(partial, second);
    expect([final, final + detail.quantity]).toEqual([7, 43]);
    const reloaded = evaluateStored(final, JSON.parse(JSON.stringify([first, second])), [...lines].reverse());
    expect([reloaded.overlap?.code, reloaded.coverage?.code]).toEqual(["ZONE_OVERLAP_RESOLVED", "ZONE_COVERAGE_RESOLVED"]);
  });

  function peerOverviews(detailStart = 6) {
    const detailEnd = detailStart + 4;
    const walls: PageAnchors["lines"] = [
      [detailStart, 4, detailEnd, 4], [detailEnd, 4, detailEnd, 8],
      [detailEnd, 8, detailStart, 8], [detailStart, 8, detailStart, 4],
      ...Array.from({ length: 20 }, (_, index): PageAnchors["lines"][number] => {
        const y = 4.1 + index * 0.15;
        return [detailStart + 0.5, y, detailEnd - 0.5, y];
      }),
    ];
    const inputs = overview.inputs!;
    const reads = [[0, 15, 5], [5, 20, 5], [detailStart, detailEnd, 7]];
    const reviewPages: RulePage[] = reads.map((_, order) => {
      const shift = order * 20;
      const key = `9f100000-0000-4000-8000-00000000054${order}`;
      return { key, job_id: key, order, level, zone: `Z${order + 1}`, scale: null, denominator: order === 2 ? 50 : 100,
        anchors: { version: 1, texts: [["Réserve", detailStart + 1 + shift, 5], ["Bureau", detailStart + 2 + shift, 7]],
          lines: walls.map(([x0, y0, x1, y1]) => [x0 + shift, y0, x1 + shift, y1]) } };
    });
    const readings: RuleLine[] = reads.map(([start, end, y], index) => {
      const shift = index * 20;
      const quantity = end - start;
      return { ...overview, id: `9f100000-0000-4000-8000-00000000055${index}`, job_id: reviewPages[index].job_id,
        page_key: reviewPages[index].key, quantity, quantity_reductions: [], inputs: { ...inputs, model_quantity: quantity },
        geometry: { segments_m: [[start + shift, y, end + shift, y]], length_m: quantity, polygon_m: null, area_m2: null } };
    });
    const [left, right, enlarged] = readings;
    function review(pair = [left, right], { detailIssues, detailLines = [enlarged], pages = reviewPages }: {
      detailIssues?: RulePage["revisionIssues"]; detailLines?: RuleLine[]; pages?: RulePage[];
    } = {}) {
      const { results } = evaluateTakeoffRules({
        pages: pages.map((page) => page.key === enlarged.page_key ? { ...page, revisionIssues: detailIssues } : page),
        lines: [...pair, ...detailLines],
      });
      return [...pair].sort((a, b) => a.id.localeCompare(b.id)).map((line) => {
        const { id } = line;
        const rules = results.get(id) ?? [];
        const item = { ...reviewItem, quantity: line.quantity, metadata: { rule_inputs: line.inputs },
          quantity_reductions: line.quantity_reductions, rule_results: rules, rules_stale: false };
        return { overlap: zoneOverlapGuidance(item), coverage: zoneCoverageGuidance(item),
          coverageCode: rules.find((rule) => rule.rule === "zone_coverage")?.code,
          revisionCode: rules.find((rule) => rule.rule === "plan_revision")?.code };
      });
    }
    return { left, right, enlarged, review, reviewPages };
  }

  function withdraw(line: RuleLine, guidance: ReturnType<typeof zoneOverlapGuidance> | ReturnType<typeof zoneCoverageGuidance>): RuleLine {
    if (!guidance?.reduction_target || guidance.reduce_to == null) throw new Error("Missing guided withdrawal");
    return { ...line, quantity: guidance.reduce_to, quantity_reductions: [...(line.quantity_reductions ?? []), {
      ...guidance.reduction_target, removed_mm: Math.round((line.quantity - guidance.reduce_to) * 1000),
    }] };
  }

  it("keeps the 10 m peer duplicate for review after either overview removes the shared 4 m for coverage", () => {
    const { left, right, review } = peerOverviews();
    const initial = review();
    for (const { overlap, coverage } of initial) {
      expect(overlap).toMatchObject({ kind: "pair", overlap_m: 10, reduce_to: 5 });
      expect(coverage).toMatchObject({ uncovered_m: 4, reduce_to: 11 });
    }

    const shortened = withdraw(left, initial[0].coverage);
    const afterFirst = review([right, shortened]);
    expect(afterFirst[0].coverageCode).toBe("ZONE_COVERAGE_RESOLVED");
    expect(afterFirst[1].coverage).toMatchObject({ uncovered_m: 4, reduce_to: 11 });
    for (const { overlap } of afterFirst) {
      expect(overlap).toMatchObject({ kind: "pair", overlap_m: 10, reduce_to: null, remove_line: false, reduction_uncertain: true });
      expect(overlap?.reduction_target).toBeUndefined();
    }

    const both = withdraw(right, afterFirst[1].coverage);
    expect(shortened.quantity + both.quantity).toBe(22);
    for (const { overlap, coverageCode } of review([shortened, both])) {
      expect(coverageCode).toBe("ZONE_COVERAGE_RESOLVED");
      expect(overlap).toMatchObject({ kind: "pair", reduce_to: null, reduction_uncertain: true });
    }
  });

  it.each(["page", "reading"] as const)("keeps both sides of the duplicate for review when the detail's %s disappears", (missing) => {
    const { left, right, enlarged, review, reviewPages } = peerOverviews();
    const [initial] = review();
    const covered = withdraw(left, initial.coverage);
    expect(covered.quantity).toBe(11);
    const pages = missing === "page" ? reviewPages.filter((page) => page.key !== enlarged.page_key) : reviewPages;
    for (const { overlap, coverageCode } of review([covered, right], { pages, detailLines: [] })) {
      expect(coverageCode).toBeUndefined();
      expect(overlap).toMatchObject({ kind: "pair", overlap_m: 10, reduce_to: null, remove_line: false, reduction_uncertain: true });
      expect(overlap?.reduction_target).toBeUndefined();
    }
  });

  it("keeps a disjoint historical coverage debit when another detail adds uncovered metres to the duplicate", () => {
    const { left, right, enlarged, review, reviewPages } = peerOverviews(0);
    const [initial] = review();
    const covered = withdraw(left, initial.coverage);
    const original = reviewPages[2];
    const extraId = "9f100000-0000-4000-8000-000000000549";
    // Keep the 20 registration strokes and use the network bounds on this open plan.
    const extraPage = { ...original, key: extraId, job_id: extraId, order: 3,
      anchors: { ...original.anchors!, lines: original.anchors!.lines.slice(4) } };
    const extraLine: RuleLine = { ...enlarged, id: "9f100000-0000-4000-8000-000000000559", job_id: extraId, page_key: extraId,
      quantity: 8, inputs: { ...enlarged.inputs!, model_quantity: 8 }, geometry: { ...enlarged.geometry!, length_m: 8,
        segments_m: [[46, 4, 50, 4], [46, 7, 50, 7]] } };
    const [current] = review([covered, right], { pages: [...reviewPages, extraPage], detailLines: [enlarged, extraLine] });
    expect(current.coverage).toMatchObject({ uncovered_m: 8, reduce_to: null, whole: false });
    expect(current.overlap).toMatchObject({ overlap_m: 10, reduce_to: 1, reduction_target: initial.overlap?.reduction_target });
  });

  it.each(["missing", "moved"] as const)("keeps coverage for review when its historical duplicate partner is %s", (change) => {
    const { left, right, review } = peerOverviews();
    const [initial] = review();
    const shortened = withdraw(left, initial.overlap);
    expect(shortened.quantity).toBe(5);
    const moved: RuleLine = { ...right, geometry: { ...right.geometry!, segments_m: [[30, 5, 45, 5]] } };
    const partners = change === "moved" ? [moved] : [];
    const [fresh] = review([left, ...partners]);
    expect(fresh.coverage?.reduction_target).toEqual(initial.coverage?.reduction_target);
    if (change === "moved") {
      expect(fresh.overlap).toMatchObject({ overlap_m: 5, reduction_target: { partner_item_id: right.id } });
      expect(fresh.overlap?.reduction_target?.geometry_key).not.toBe(initial.overlap?.reduction_target?.geometry_key);
    }
    const [{ coverage }] = review([shortened, ...partners]);
    expect(coverage).toMatchObject({ uncovered_m: 4, reduce_to: null, whole: false });
    expect(coverage?.reduction_target).toBeUndefined();
  });

  it("keeps coverage for review when an identical disjoint duplicate has a different partner ID", () => {
    const { left, right, review } = peerOverviews(0);
    const [initial] = review();
    const shortened = withdraw(left, initial.overlap);
    expect(review([shortened, right])[0].coverage).toMatchObject({ uncovered_m: 4, reduce_to: 1 });
    const replacement = { ...right, id: "9f100000-0000-4000-8000-000000000559" };
    const [fresh] = review([left, replacement]);
    expect(fresh.overlap?.reduction_target).toMatchObject({ partner_item_id: replacement.id,
      geometry_key: initial.overlap?.reduction_target?.geometry_key });
    const [{ coverage }] = review([shortened, replacement]);
    expect(coverage).toMatchObject({ uncovered_m: 4, reduce_to: null, whole: false });
    expect(coverage?.reduction_target).toBeUndefined();
  });

  it("retains 16 m when the duplicate is removed first and only the partner removes coverage", () => {
    const { left, right, review } = peerOverviews();
    const [, initial] = review();
    const shortened = withdraw(right, initial.overlap);
    expect(shortened.quantity).toBe(5);
    const [partner, sameLine] = review([left, shortened]);
    expect(sameLine.overlap?.kind).toBe("resolved");
    expect(sameLine.coverage).toMatchObject({ uncovered_m: 4, reduce_to: null, whole: false });
    expect(sameLine.coverage?.reduction_target).toBeUndefined();
    expect(partner.coverage).toMatchObject({ uncovered_m: 4, reduce_to: 11 });

    const covered = withdraw(left, partner.coverage);
    expect(shortened.quantity + covered.quantity).toBe(16);
    const afterBoth = review([covered, shortened]);
    expect(afterBoth.map(({ overlap }) => overlap?.kind)).toEqual(["resolved", "resolved"]);
    expect(afterBoth[0].coverageCode).toBe("ZONE_COVERAGE_RESOLVED");
    expect(afterBoth[1].coverage).toMatchObject({ uncovered_m: 4, reduce_to: null });
  });

  it("leaves a recorded 12 m subtotal for review when both withdrawals used the same metres", () => {
    const { left, right, review } = peerOverviews();
    const [first, second] = review();
    const duplicate = withdraw(left, first.overlap);
    const coverage = withdraw(left, first.coverage);
    const shortened = { ...coverage, quantity: 1, quantity_reductions: [...coverage.quantity_reductions!, ...duplicate.quantity_reductions!] };
    const other = withdraw(right, second.coverage);
    expect(shortened.quantity + other.quantity).toBe(12);
    const reloaded = review([shortened, other]);
    expect(reloaded.map(({ overlap, coverageCode }) => [overlap?.kind, overlap?.reduce_to, coverageCode])).toEqual([
      ["pair", null, "ZONE_COVERAGE_RESOLVED"], ["pair", null, "ZONE_COVERAGE_RESOLVED"],
    ]);
  });

  it("keeps a peer duplicate for review when the detail charged for its shared 4 m is superseded", () => {
    const { left, right, review } = peerOverviews();
    const [initial] = review();
    const covered = withdraw(left, initial.coverage);
    const oldDetail = { document_id: "old-detail", document_name: "Détail A.pdf", revision: "A", version: "a" };
    const reread = review([covered, right], { detailIssues: [{ issue: "replaced", read: oldDetail,
      other: { ...oldDetail, document_id: "new-detail", document_name: "Détail B.pdf", revision: "B", version: "b" } }] });
    for (const { overlap, coverageCode, revisionCode } of reread) {
      expect(revisionCode).toBe("PLAN_REVISION_CONFLICT");
      expect(coverageCode).toBeUndefined();
      expect(overlap).toMatchObject({ kind: "pair", reduce_to: null, reduction_uncertain: true });
    }
  });

  it.each([{ start: 0, contact: "disjoint" }, { start: 1, contact: "touching at a point" }])(
    "keeps both peer withdrawals when the stretches are $contact", ({ start }) => {
      const { left, right, review } = peerOverviews(start);
      const [initial] = review();
      expect(initial.coverage).toMatchObject({ uncovered_m: 4, reduce_to: 11 });
      const covered = withdraw(left, initial.coverage);
      const afterCoverage = review([covered, right]);
      expect(afterCoverage[0].coverageCode).toBe("ZONE_COVERAGE_RESOLVED");
      expect(afterCoverage[0].overlap).toMatchObject({ overlap_m: 10, reduce_to: 1 });
      expect(afterCoverage[1].overlap).toMatchObject({ overlap_m: 10, reduce_to: 5 });
      const final = withdraw(covered, afterCoverage[0].overlap);
      expect(final.quantity + right.quantity).toBe(16);
      expect(review([final, right]).map(({ overlap }) => overlap?.kind)).toEqual(["resolved", "resolved"]);

      const duplicated = withdraw(left, initial.overlap);
      const [{ coverage }] = review([duplicated, right]);
      expect(coverage).toMatchObject({ uncovered_m: 4, reduce_to: 1 });
      const reverse = withdraw(duplicated, coverage);
      expect(reverse.quantity + right.quantity).toBe(16);
      expect(review([reverse, right])[0].coverageCode).toBe("ZONE_COVERAGE_RESOLVED");
    });

  it("keeps an unattributed historical quantity and does not offer a second withdrawal", () => {
    const historical = evaluateStored(expected.overview_after_removal_m, []);
    expect([historical.overlap?.status, historical.coverage?.status]).toEqual(["fail", "fail"]);
    expect([historical.overlap?.details?.reduction_target, historical.coverage?.details?.reduction_target]).toEqual([undefined, undefined]);
  });

  it.each([false, true])("keeps the duplicate open with a historically shortened partner (enlarged=%s)", (enlarged) => {
    const historicalDetail = { ...detail, quantity: 31, quantity_reductions: [] };
    const currentOverview = { ...overview, quantity_reductions: [] };
    const reviewPages = enlarged ? pages : pages.map((page) => page.key === detail.page_key ? { ...page, denominator: 100 } : page);
    const { results } = evaluateTakeoffRules({ pages: reviewPages, lines: [currentOverview, historicalDetail] });

    for (const [line, quantity] of [[currentOverview, 46], [historicalDetail, 31]] as const) {
      const rule = results.get(line.id)?.find((entry) => entry.rule === "zone_overlap");
      expect(rule).toMatchObject({ code: "ZONE_OVERLAP_DUPLICATE", status: "fail", details: { overlap_m: 36 } });
      expect(rule?.details?.reduction_target).toBeUndefined();
      expect(zoneOverlapGuidance({ ...reviewItem, quantity: line.quantity, metadata: { rule_inputs: line.inputs }, quantity_reductions: [], rules_stale: false,
        rule_results: rule ? [rule] : [] })).toMatchObject({ kind: "pair", reduce_to: null, remove_line: false });
      expect(line.quantity).toBe(quantity);
    }
  });

  it("keeps an old partner withdrawal off the current shared geometry", () => {
    const oldWithdrawal: QuantityReduction = { reason: "duplicate", partner_item_id: overview.id, geometry_key: "a".repeat(64), removed_mm: 5000 };
    const { overlap } = evaluateStored(overview.quantity, [], [overview, { ...detail, quantity: 31, quantity_reductions: [oldWithdrawal] }]);
    expect(overlap).toMatchObject({ status: "fail", details: { overlap_m: expected.shared_m, duplicate_reduction_uncertain: true } });
    expect(overlap?.details?.reduction_target).toBeUndefined();
  });

  it("blocks another debit when a reduced detail joins a second overview reading", () => {
    const target = evaluateStored(overview.quantity, []).overlap?.details?.reduction_target;
    if (target?.reason !== "duplicate") throw new Error("Missing initial duplicate target");
    const detailWithdrawal = { ...target, partner_item_id: overview.id, removed_mm: 5000 };
    const secondOverview = { ...overview, id: "9f100000-0000-4000-8000-000000000532" };
    const { overlap } = evaluateStored(overview.quantity, [], [overview, secondOverview,
      { ...detail, quantity: 31, quantity_reductions: [detailWithdrawal] }]);
    expect(overlap).toMatchObject({ status: "fail", details: { overlap_m: expected.shared_m, duplicate_reduction_uncertain: true } });
    expect(overlap?.details?.reduction_target).toBeUndefined();
  });

  it("keeps the old duplicate reduction off a replacement partner and the old coverage off a moved run of equal length", () => {
    const initial = evaluateStored(overview.quantity, []);
    const duplicate = initial.overlap?.details?.reduction_target;
    const coverage = initial.coverage?.details?.reduction_target;
    if (!duplicate || !coverage) throw new Error("Missing initial reduction targets");
    const replacement = { ...detail, id: "9f100000-0000-4000-8000-000000000531" };
    const partners = lines.map((line) => line.id === detail.id ? replacement : line);
    const geometry = overview.geometry!;
    // Move the absent horizontal branch along its own axis. Its length stays constant, and the same page still misses it.
    const branchY = pointsToMetres(OVERVIEW_DETAIL_PLANS.pageSize_pt[1] - sheets.overview.offset[1], sheets.overview.denominator) - runs.missing.from[1];
    const branch = geometry.segments_m.find(([, y0, , y1]) => Math.abs(y0 - branchY) < 0.001 && Math.abs(y1 - branchY) < 0.001);
    if (!branch) throw new Error("Missing the fictional absent branch");
    const shifted: RuleLine["geometry"] = { ...geometry, segments_m: geometry.segments_m.map((segment) => segment === branch
      ? [branch[0] + 0.1, branch[1], branch[2] + 0.1, branch[3]] : segment) };
    const reread = evaluateStored(46, [], lines, { geometry: shifted });
    expect(reread.coverage?.details?.reduction_target).toMatchObject({ reason: "coverage", detail_page_id: detail.page_key });
    expect(reread.coverage?.details?.reduction_target?.geometry_key).not.toBe(coverage.geometry_key);
    expect(reread.overlap?.details?.reduction_target).toEqual(duplicate);
    const moved = evaluateStored(43, [{ ...coverage, removed_mm: 3000 }], lines, { geometry: shifted });
    expect(moved.coverage).toMatchObject({ status: "fail", details: { uncovered_m: 3 } });
    expect(zoneCoverageGuidance(moved.item)).toMatchObject({ reduce_to: null, whole: false });
    expect(zoneOverlapGuidance(moved.item)).toMatchObject({ overlap_m: 36, reduce_to: null, remove_line: false, reduction_uncertain: true });
    expect(moved.overlap?.details?.reduction_target).toBeUndefined();

    const changed = evaluateStored(expected.overview_after_removal_m, [
      { ...duplicate, removed_mm: expected.shared_m * 1000 }, { ...coverage, removed_mm: expected.uncovered_m * 1000 },
    ], partners, { geometry: shifted });
    expect(changed.overlap).toMatchObject({ status: "fail", details: { overlap_m: expected.shared_m } });
    expect(zoneOverlapGuidance(changed.item)).toMatchObject({ reduce_to: null, remove_line: false });
    expect(changed.coverage).toMatchObject({ status: "fail", details: { uncovered_m: expected.uncovered_m } });
  });
});

it.each([["missing", "no_scale"], ["ambiguous", "ambiguous_scale"]] as const)(
  "keeps the building evidence of a TI-699 detail with a %s scale in the worker's page payload",
  async (variant, reason) => {
    const bytes = Uint8Array.from(await readTi699Pdf("detail", variant)).buffer;
    const fileName = sheets.detail.fileName;
    const document = { kind: "job_upload", job_id: "detail" } as const;
    const outcomes = await readTakeoffVectorPages({ fileName, mimeType: "application/pdf", bytes,
      originalPdfSources: [{ fileName, bytes, pages: [1], document }] });
    const stored = buildTakeoffVectorPersistence(outcomes, []);
    expect(stored.items).toEqual([]);
    expect(stored.pages[0]?.reading.scale).toMatchObject({ denominator: null, reason });
    expect(stored.pages[0]?.rule_anchors).toMatchObject({ paper: {
      texts: expect.arrayContaining([["Bureau fictif 101", expect.any(Number), expect.any(Number)]]),
      lines: expect.arrayContaining([[expect.any(Number), expect.any(Number), expect.any(Number), expect.any(Number)]]),
    } });
  },
);

it.each(["job_upload", "plan_file"] as const)(
  "reads both sheets of the same %s and warns only the network inside the detail",
  async (kind) => {
    const tenantId = "11111111-1111-4111-8111-111111111111";
    const jobId = "33333333-3333-4333-8333-333333333333";
    const planFileId = "55555555-5555-4555-8555-555555555555";
    const fileName = TI757_FILE_NAME;
    const document = kind === "job_upload" ? { kind, job_id: jobId } : { kind, plan_file_id: planFileId };
    const bytes = Uint8Array.from(await readTi757Pdf()).buffer;
    const outcomes = await readTakeoffVectorPages({ fileName, mimeType: "application/pdf", bytes,
      originalPdfSources: [{ fileName, bytes, pages: [1, 2], document }] });
    expect(outcomes.map(outcome => outcome.error)).toEqual([null, null]);
    const stored = buildTakeoffVectorPersistence(outcomes, []);
    expect(stored.items.map(item => [item.designation, item.quantity]).sort()).toEqual([
      [designation, expected.overview_m], ["EF Inox 316L DN 28", 3],
    ].sort());
    const inside = stored.items.find(item => item.designation === designation)!;
    const outside = stored.items.find(item => item.id !== inside.id)!;
    const pages = stored.pages.map(page => ({ ...page, tenant_id: tenantId, job_id: jobId,
      level: page.reading.location.level, scale: page.reading.scale }));
    expect(pages.map(page => [page.source_page, page.level, page.scale.reason])).toEqual([[1, level, null], [2, level, "no_scale"]]);
    const geometries = stored.geometries.map(row => ({ ...row, tenant_id: tenantId, job_id: jobId,
      kind: row.geometry.kind, "geometry->>kind": row.geometry.kind, segments_m: row.geometry.segments_m }));
    const outsideGeometry = geometries.find(row => row.takeoff_item_id === outside.id)!;
    const offPage = { ...geometries.find(row => row.takeoff_item_id === inside.id)!,
      takeoff_item_id: "44444444-4444-4444-8444-444444444444", vector_page_id: pages[1].id };
    const geometryRows = [
      ...Array.from({ length: 499 }, (_, index) => ({ ...outsideGeometry,
        takeoff_item_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}` })),
      outsideGeometry, geometries.find(row => row.takeoff_item_id === inside.id)!, offPage,
    ];
    const member = createSupabaseFake({ tables: {
      takeoff_vector_pages: query => servedRows(pages, query),
      takeoff_item_geometries: query => {
        expect(query.filters).toEqual(expect.arrayContaining([
          { kind: "eq", column: "tenant_id", value: tenantId },
          { kind: "eq", column: "job_id", value: jobId },
          { kind: "in", column: "vector_page_id", value: [pages[0].id] },
        ]));
        return servedRows(geometryRows, query);
      },
    } });
    const auth = { tenantId, supabase: member.client } as unknown as AuthenticatedTakeoffContext;
    const job = { id: jobId, status: "completed", estimate_version_id: null } as const;

    expect(await readDetailScaleWarnings(auth, job)).toEqual([{
      overview: { plan_file_id: kind === "plan_file" ? planFileId : null, file_name: fileName, page: 1 },
      details: [{ file_name: fileName, page: 2, reason: "no_scale", item_ids: [inside.id] }],
    }]);
    expect(member.queries.filter(query => query.table === "takeoff_item_geometries").map(query => query.range))
      .toEqual([[0, 499], [500, 999]]);
  },
);

it("names only the unscaled detail sheets proved by the building drawing", async () => {
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const versionId = "22222222-2222-4222-8222-222222222222";
  const cases = [
    { sheet: "overview", fileName: sheets.overview.fileName },
    { sheet: "detail", fileName: sheets.detail.fileName },
    // Two different uploads can share the same name and page number.
    { sheet: "detail", variant: "missing", fileName: sheets.overview.fileName },
    { sheet: "detail", variant: "ambiguous", fileName: "plan-detail-R+1-Z2-deux-echelles.pdf" },
    { sheet: "detail", variant: "unrelated", fileName: "plan-detail-R+1-Z3.pdf" },
  ] as const;
  const readings = await Promise.all(cases.map(async (fixture, index) => {
    const jobId = `33333333-3333-4333-8333-33333333333${index}`;
    const fileName = fixture.fileName;
    const bytes = Uint8Array.from(await readTi699Pdf(fixture.sheet, "variant" in fixture ? fixture.variant : undefined)).buffer;
    const document = { kind: "job_upload", job_id: jobId } as const;
    const outcomes = await readTakeoffVectorPages({ fileName, mimeType: "application/pdf", bytes,
      originalPdfSources: [{ fileName, bytes, pages: [1], document }] });
    const { pages: [page], geometries } = buildTakeoffVectorPersistence(outcomes, []);
    expect(page.reading.location.level).toBe(level);
    return {
      page: { ...page, tenant_id: tenantId, job_id: jobId, level: page.reading.location.level, scale: page.reading.scale,
        "reading->scale->>reason": page.reading.scale.reason },
      geometries: geometries.map(row => ({ ...row, tenant_id: tenantId, job_id: jobId,
        "geometry->>kind": row.geometry.kind, segments_m: row.geometry.segments_m })),
    };
  }));
  const pages = readings.map(reading => reading.page);
  const overviewId = pages[0].job_id;
  expect(detailScaleMatches(overviewId, pages.slice(0, 2))).toEqual([]);
  // Re-reading the same plan-file sheet in another job is still the same sheet.
  const planFileId = "55555555-5555-4555-8555-555555555555";
  expect(detailScaleMatches(overviewId, [pages[0], pages[2]].map(page => ({ ...page, plan_file_id: planFileId })))).toEqual([]);
  const jobs = pages.map(page => ({
    id: page.job_id, status: "completed", estimate_version_id: versionId, level: "C", source_file_name: page.source_file_name,
    source_file_type: "application/pdf", source_file_size_bytes: null, created_at: "2026-12-01", updated_at: "2026-12-01",
  }));
  const linkedJob = { ...jobs[3], estimate_version_id: "77777777-7777-4777-8777-777777777777" };
  const jobRows = jobs.map(job => ({ ...(job.id === linkedJob.id ? linkedJob : job), tenant_id: tenantId }));
  const itemId = readings[0].geometries[0].takeoff_item_id;
  const member = createSupabaseFake({ tables: {
    takeoff_jobs: query => {
      expect(query.filters).toEqual(expect.arrayContaining([
        { kind: "eq", column: "tenant_id", value: tenantId },
        { kind: "in", column: "status", value: ["completed", "applied"] },
      ]));
      return servedRows(jobRows, query);
    },
    takeoff_version_links: query => {
      expect(query.filters).toEqual([
        { kind: "eq", column: "tenant_id", value: tenantId },
        { kind: "eq", column: "target_version_id", value: versionId },
      ]);
      return servedRows([{ id: "88888888-8888-4888-8888-888888888888", tenant_id: tenantId,
        takeoff_job_id: linkedJob.id, target_version_id: versionId }], query);
    },
    takeoff_vector_pages: query => servedRows(pages, query),
    takeoff_item_geometries: query => servedRows(readings.flatMap(reading => reading.geometries), query),
  } });
  const auth = { tenantId, supabase: member.client } as unknown as AuthenticatedTakeoffContext;
  const ownJob = jobs[0] as unknown as TakeoffJobDetailResponse["job"];
  expect(await readDetailScaleWarnings(auth, ownJob)).toEqual([{
    overview: { plan_file_id: null, file_name: sheets.overview.fileName, page: 1 },
    details: [
      { file_name: cases[3].fileName, page: 1, reason: "ambiguous_scale", item_ids: [itemId] },
      { file_name: cases[2].fileName, page: 1, reason: "no_scale", item_ids: [itemId] },
    ],
  }]);
  expect(member.queries.filter(query => query.table === "takeoff_vector_pages").map(query => query.filters)).toEqual([
    [{ kind: "eq", column: "tenant_id", value: tenantId }, { kind: "in", column: "job_id", value: [overviewId] }],
    [{ kind: "eq", column: "tenant_id", value: tenantId }, { kind: "in", column: "job_id", value: [jobs[1].id, jobs[2].id, jobs[4].id, linkedJob.id] },
      { kind: "in", column: "reading->scale->>reason", value: ["no_scale", "ambiguous_scale"] }],
  ]);
  // A legacy reading stored the scale reason alone. Re-reading is required to prove the link.
  expect(detailScaleMatches(overviewId, [pages[0], { ...pages[2], rule_anchors: null }])).toEqual([]);
});

const OVERVIEW_JOB = "33333333-3333-4333-8333-333333333330";
const DETAIL_JOB = "33333333-3333-4333-8333-333333333331";
const OVERVIEW_FILE = "55555555-5555-4555-8555-555555555550";
const DETAIL_FILE = "55555555-5555-4555-8555-555555555551";

function detailScalePair() {
  const overview: PageAnchors = {
    version: 1,
    texts: [["Réserve", 4, 5], ["Bureau", 7, 9]],
    lines: Array.from({ length: 22 }, (_, index) => {
      const y = 4 + index * 0.3;
      return [2, y, 10 + (index % 5) * 0.2, y];
    }),
  };
  // The drawing was enlarged independently of the title block. Detail anchors are PDF points.
  const paper: PageAnchors = {
    version: 1,
    texts: overview.texts.map(([label, x, y]) => [label, x * 50 + 30, y * 50 + 50]),
    lines: overview.lines.map(([x0, y0, x1, y1]) => [x0 * 50 + 30, y0 * 50 + 50, x1 * 50 + 30, y1 * 50 + 50]),
  };
  return [
    { id: "overview", job_id: OVERVIEW_JOB, plan_file_id: OVERVIEW_FILE, source_file_name: "ensemble.pdf", source_page: 1, level,
      scale: { denominator: 100, reason: null }, rule_anchors: overview },
    { id: "detail", job_id: DETAIL_JOB, plan_file_id: DETAIL_FILE, source_file_name: "detail.pdf", source_page: 1, level,
      scale: { denominator: null, reason: "no_scale" }, rule_anchors: { paper } },
  ] as const;
}

it.each([
  { name: "twelve longer marginal captions", count: 12, x: (index: number) => 930 + index % 2, y: (index: number) => 200 + index * 15 },
  { name: "a dense block filling the anchor budget", count: REGISTRATION.maxTexts - 2,
    x: (index: number) => 145 + (index % 40) * 0.1, y: (index: number) => 265 + Math.floor(index / 40) * 0.1 },
])("keeps the two room anchors among $name", ({ count, x, y }) => {
  const [overview, detail] = detailScalePair();
  const drawings = [overview.rule_anchors, detail.rule_anchors.paper];
  const legend: PageAnchors["texts"] = Array.from({ length: count }, (_, index) =>
    [`Mention constante de la légende ${index + 10}`, x(index), y(index)]);
  const metresPerPoint = pointsToMetres(1, overview.scale.denominator);
  const crowded = drawings.map((drawing, index) => {
    const unit = index === 0 ? metresPerPoint : 1;
    const captions: PageAnchors["texts"] = legend.map(([label, x, y]) => [label, x * unit, y * unit]);
    return { ...drawing, texts: [...captions, ...drawing.texts] };
  });
  const match = detailScaleMatches(OVERVIEW_JOB, [overview, detail]);
  expect(match[0]?.details).toEqual([{ file_name: "detail.pdf", page: 1, reason: "no_scale", footprint: [[2, 4, 10.8, 10.3]] }]);
  expect(detailScaleMatches(OVERVIEW_JOB, [
    { ...overview, rule_anchors: crowded[0] }, { ...detail, rule_anchors: { paper: crowded[1] } },
  ])).toEqual(match);
});

it.each(["affaire", "version"] as const)("uses operator levels for both sheets in the %s scope", async (scope) => {
  const [overview, detail] = detailScalePair();
  const tenantId = "11111111-1111-4111-8111-111111111111";
  const projectId = "22222222-2222-4222-8222-222222222222";
  const versionId = scope === "version" ? "44444444-4444-4444-8444-444444444444" : null;
  const itemId = "66666666-6666-4666-8666-666666666666";
  const unrelated = { ...detail, id: "unrelated", job_id: "33333333-3333-4333-8333-333333333332", source_file_name: "autre-bati.pdf",
    rule_anchors: { paper: { ...detail.rule_anchors.paper, lines: detail.rule_anchors.paper.lines.map(([x, y]) => [x, y, x + 250, y]) } } };
  const otherFloor = { ...detail, id: "other-floor", job_id: "33333333-3333-4333-8333-333333333333",
    source_file_name: "autre-niveau.pdf" };
  const foreign = { ...detail, id: "foreign", job_id: "33333333-3333-4333-8333-333333333334", source_file_name: "autre-tenant.pdf" };
  const unattested = { ...detail, id: "unattested", job_id: "33333333-3333-4333-8333-333333333335",
    source_file_name: "meme-fichier-autre-lecture.pdf" };
  const evidence = [overview, detail, unrelated, otherFloor, foreign, unattested];
  const jobs = evidence.map(page => ({ id: page.job_id, status: "completed", estimate_version_id: versionId,
    tenant_id: page === foreign ? "other-tenant" : tenantId }));
  const pages = evidence.map((page, index) => ({ ...page, tenant_id: jobs[index].tenant_id,
    level: page === otherFloor ? "R+2" : null, "reading->scale->>reason": page.scale.reason }));
  const member = createSupabaseFake({ tables: {
    takeoff_jobs: query => servedRows(jobs, query),
    takeoff_version_links: query => servedRows([], query),
    takeoff_vector_pages: query => {
      expect(query.filters).toContainEqual({ kind: "eq", column: "tenant_id", value: tenantId });
      return servedRows(pages, query);
    },
    takeoff_item_geometries: query => servedRows([{ takeoff_item_id: itemId, tenant_id: tenantId, job_id: OVERVIEW_JOB,
      vector_page_id: overview.id, "geometry->>kind": "network", segments_m: [[4, 5, 6, 5]] }], query),
  } });
  const service = createSupabaseFake({ rpc: {
    read_takeoff_send_context: args => {
      expect(args).toEqual({ p_tenant_id: tenantId, p_project_id: projectId, p_job_id: OVERVIEW_JOB, p_version_id: versionId });
      return { data: {
        peers: scope === "affaire" ? evidence.slice(1).map(page => ({ job_id: page.job_id, stamp: null })) : [],
        plans: evidence.filter(page => page !== unattested).map(page => ({ job_id: page.job_id, plan_file_id: page.plan_file_id, content_hash: "a".repeat(64),
          location: { id: "77777777-7777-4777-8777-777777777777", revision: 1, building_choice: "reading", building: null,
            level_choice: "value", level }, current_copy: true })),
        stamps: { peers: "p", locations: "l" }, display: null,
      }, error: null };
    },
  } });
  const auth = { tenantId, supabase: member.client } as unknown as AuthenticatedTakeoffContext;
  vi.mocked(createServiceRoleClient).mockReturnValueOnce(service.client as never);
  expect(await readDetailScaleWarnings(auth, { id: OVERVIEW_JOB, status: "completed", estimate_version_id: versionId,
    project_id: projectId })).toEqual([{
    overview: { plan_file_id: OVERVIEW_FILE, file_name: "ensemble.pdf", page: 1 },
    details: [{ file_name: "detail.pdf", page: 1, reason: "no_scale", item_ids: [itemId] }],
  }]);
});
