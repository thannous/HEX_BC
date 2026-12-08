import { describe, expect, it } from "vitest";

import { CONFIDENCE_RULE_VERSION, type ConfidenceDoubtCode } from "@/lib/takeoff/confidence-doubts";
import { confidenceWithoutRule } from "@/lib/takeoff/bench/doubt-counts";
import { buildBenchReport, renderBenchReportMarkdown, type BenchReportMetadata } from "@/lib/takeoff/bench/report";
import type { BenchRunResult, DocumentRun } from "@/lib/takeoff/bench/run";
import { ManifestDocumentSchema, MeasuredTruthFileSchema, TruthFileSchema, type ManifestDocument } from "@/lib/takeoff/bench/schemas";
import { buildScoreScopes } from "@/lib/takeoff/bench/score";
import type { TakeoffItem } from "@/lib/takeoff/types";

// The bench counts the doubts of the confidence rule (TI-749). Every document, key and quantity is fictional. Ways the
// count could mislead the rule's next version:
// - a right key without doubt leaves high confidence, or a wrong key with a retained doubt keeps it;
// - a wrong key with a doubt the rule does not retain is not counted as a silent error, nor under its doubt;
// - « without the rule » reads the rule's confidence instead of the constant of before it, so the rule gains nothing;
// - a plan measured along its drawn line is judged on its devis, or a key absent from its truth is judged on the
//   measurement; a generated dataset's keys are not judged on the generator;
// - an unreadable line, or a key the truth lacks, is no error; a key out of score is counted;
// - report.md prints a length, or says nothing of the plans the keys rest on.

function manifestDocument(id: string): ManifestDocument {
  const [lot, kind] = id.split("-");
  return ManifestDocumentSchema.parse({
    id, lot, kind, drive_id: `fixture-${id}`, original_title: `Fictional ${id}`, project: null, file_type: "pdf",
    file_size: 100, modified_time: "2026-01-06T10:00:00.000Z", raw_status: "binary", raw_path: `raw/${id}.pdf`,
    sha256: "0".repeat(64), structure_check: { status: "passed", method: "fixture", detail: null }, pages: 1,
    format: "A3", scale: "1/50", index: "A", vector: true, ocg_count: 0, level: "R+1", zone: "Z1", role: "truth",
    duplicate_of: null, notes: null,
  });
}

function truthOf(id: string, lines: Array<Record<string, unknown>>) {
  return {
    file: `truth/${id}.json`,
    truth: TruthFileSchema.parse({
      schema_version: 1, lot: "a", scope: "document", documents: [id], source_document: "a-devis-01", rules: "Fictional rule.",
      lines: lines.map((overrides, row) => ({
        kind: "network", zone: "Z1", level: "R+1", network: "EF", material: "cuivre", dn: "DN 22", organ: null, room: null,
        unit: "ml", quantity: 10, observable_on_plan: true,
        source: { document: "a-devis-01", sheet: "Lot", row: row + 1, row_basis: "workbook", text: "Fictional row" }, ...overrides,
      })),
    }),
  };
}

/** A vector line as the reader writes it: 0.5 under a retained doubt, 0.9 otherwise. */
function line(designation: string, quantity: number, confidence: number): TakeoffItem {
  return { designation, quantity, unit: "ml", source_page: 1, confidence, category: "réseau (lecture vectorielle)",
    evidence: "Lecture vectorielle : 2 tronçons d’axe, échelle 1/50 (verified)." };
}

function documentRun(id: string, lines: Array<[TakeoffItem, ConfidenceDoubtCode[] | null]>): DocumentRun {
  return {
    id, lot: "a", role: "truth", sha256: "0".repeat(64), bytes: 100, pages: 1, chunks_planned: 1, complete: true, failed_chunks: 0,
    calls: [{ chunk: 1, chunks: 1, start_page: 1, end_page: 1, pages: 1, bytes: 100, status: "ok", duration_ms: 10, duration_per_page_ms: 10,
      model: "vector", reasoning_effort: null, prompt_version: "vector-v13", usage: null, items: lines.length, warnings: 0, error: null }],
    items: lines.map(([item]) => item), item_chunks: lines.map(() => [1]), item_doubts: lines.map(([, doubts]) => doubts),
    duplicate_items: 0, deduplicated_items: lines.length,
  };
}

const metadata: BenchReportMetadata = {
  started_at: "2026-12-01T10:00:00.000Z", finished_at: "2026-12-01T10:01:00.000Z", command: ["npm", "run", "takeoff:bench", "--", "--pipeline", "vector"],
  cwd: "/fixture/checkout", env: {}, node: "v26.12.1", commit: "f".repeat(40), dirty: false,
  dataset: { sha256: "e".repeat(64), documents: [], skipped: [] }, profile: { model: null, reasoning_effort: null, unchanged: null },
};

function run(documents: DocumentRun[]): BenchRunResult {
  return { status: "complete", stop: null, calls_planned: 1, calls_done: 1,
    couples: [{ model: "vector", reasoning_effort: null, override: null, prompt_version: "vector-v13", passes: [{ pass: 1, complete: true, documents }] }] };
}

const scopes = buildScoreScopes([
  truthOf("a-plan-01", [{}, { network: "ECS", dn: "DN 16" }, { network: "EU", material: "pvc", dn: "DN 100" }, { network: "RECS", dn: "DN 16" },
    { network: "EF", dn: "DN 28", observable_on_plan: false }]),
  truthOf("a-plan-02", [{}]),
], [manifestDocument("a-plan-01"), manifestDocument("a-plan-02")]);

const documents = [
  documentRun("a-plan-01", [
    [line("EF cuivre DN 22", 10.4, 0.9), []],
    // One key of two lines (two pieces of one network on the page): the key takes the doubts of both, the level of the worst.
    [line("ECS cuivre DN 16", 7, 0.9), []],
    [line("ECS cuivre DN 16", 7, 0.5), ["PARALLEL_TWIN_RUNS", "DN_FROM_NEIGHBOUR_ONLY"]],
    [line("EU PVC DN 100", 13, 0.9), ["DN_FROM_NEIGHBOUR_ONLY"]],
    [line("EV PVC DN 100", 4, 0.9), ["SCALE_NOT_CHECKED"]],
    // Out of score (the devis prices what the plan cannot show): counted nowhere, whatever its doubts.
    [line("EF cuivre DN 28", 50, 0.9), ["LABEL_CONFLICT"]],
    // A level C line that reads no network: unreadable, no doubts.
    [line("Tuyau cuivre DN 22", 3, 0.9), null],
  ]),
  // The devis prices 10 m; the plan draws 12 m, measured along its line.
  documentRun("a-plan-02", [[line("EF cuivre DN 22", 12, 0.9), []]]),
];

const measured = [MeasuredTruthFileSchema.parse({
  schema_version: 1, document: "a-plan-02", method: "Along the axis of the drawn pipe, plan view.", measured_by: "Fictional estimator",
  measured_on: "2026-11-12", lines: [{ zone: "Z1", level: "R+1", network: "EF", material: "cuivre", dn: "DN 22", length_m: 12 }],
})];

function doubtsOf(judges: { generator: boolean; measured: typeof measured }, read: DocumentRun[] = documents) {
  const report = buildBenchReport({ metadata, run: run(read), scopes, noise: null, pipeline: "vector", judges });
  const doubts = report.couples[0].passes[0].rules?.doubts;
  if (!doubts) throw new Error("The pass counted no doubt.");
  return { report, doubts };
}

describe("the doubts count of the bench", () => {
  const { report, doubts } = doubtsOf({ generator: false, measured });
  const row = (network: string | null, scope = "truth/a-plan-01.json", dn: string | null = null) => doubts.keys.find((entry) => entry.scope === scope
    && (entry.key?.network ?? null) === network && (dn === null || entry.key?.dn === dn));

  it("keeps a right key without doubt at high confidence, and takes a wrong key with a retained doubt out of it", () => {
    expect(row("EF", "truth/a-plan-01.json", "DN 22")).toMatchObject({ reference: "devis", outcome: "within", level_without_rule: "high", level: "high", doubts: [] });
    expect(row("ECS")).toMatchObject({ reference: "devis", outcome: "out_of_tolerance", level_without_rule: "high", level: "uncertain",
      doubts: ["PARALLEL_TWIN_RUNS", "DN_FROM_NEIGHBOUR_ONLY"] });
  });

  it("counts a wrong key with a doubt the rule does not retain as a silent error, under that doubt", () => {
    expect(row("EU")).toMatchObject({ outcome: "out_of_tolerance", level_without_rule: "high", level: "high", doubts: ["DN_FROM_NEIGHBOUR_ONLY"] });
    const devis = doubts.summary.main.devis;
    // Errors: ECS and EU out of tolerance, EV absent from the truth, the unreadable line (uncertain); RECS has no line.
    expect(devis).toMatchObject({
      plans: 1, keys: 6, outcomes: { within: 1, out_of_tolerance: 2, missed: 1, absent_from_truth: 2 },
      high_without_rule: { keys: 4, errors: 3 }, high_with_rule: { keys: 3, plans: 1, errors: 2 },
      coverage: { within_high_without_rule: 1, kept_with_rule: 1 },
    });
    expect(devis?.doubts.filter((entry) => entry.keys > 0)).toEqual([
      { code: "PARALLEL_TWIN_RUNS", retained: true, keys: 1, errors: 1 },
      { code: "SCALE_NOT_CHECKED", retained: false, keys: 1, errors: 1 },
      { code: "DN_FROM_NEIGHBOUR_ONLY", retained: false, keys: 2, errors: 2 },
    ]);
    expect(devis?.high_with_rule.interval_95?.map((bound) => Math.round(bound * 10_000) / 10_000)).toEqual([0.0943, 0.9916]);
  });

  it("counts a key the truth lacks and an unreadable line as errors of their own", () => {
    expect(row("EV")).toMatchObject({ reference: "devis", outcome: "absent_from_truth", level: "high", doubts: ["SCALE_NOT_CHECKED"] });
    expect(doubts.keys.filter((entry) => entry.key === null)).toMatchObject([
      { reason: "network_missing", outcome: "absent_from_truth", level: "uncertain", doubts: [] },
    ]);
    expect(row("RECS")).toMatchObject({ outcome: "missed", level: null, level_without_rule: null });
    expect(row("EF", "truth/a-plan-01.json", "DN 28")).toMatchObject({ outcome: "out_of_score", level: "high", doubts: ["LABEL_CONFLICT"] });
  });

  // Before the rule a length was at 0,9 with its DN and its material read, and its insulation always. Way it fails: the
  // insulation of a length without material is put at 0,5 « without the rule », a level it never had.
  it("gives each vector line the confidence it had before the rule", () => {
    const insulation = { ...line("EF calorifuge DN 22", 4, 0.5), category: "calorifuge (lecture vectorielle)" };
    const model = line("Tuyau cuivre DN 22", 3, 0.7);
    expect(confidenceWithoutRule(
      [line("EF DN 22", 10, 0.5), insulation, line("EF cuivre DN 28", 6, 0.5), model],
      [["MATERIAL_NOT_READ"], ["MATERIAL_NOT_READ"], ["PARALLEL_TWIN_RUNS"], null],
    ).map((item) => item.confidence)).toEqual([0.5, 0.9, 0.9, 0.7]);
  });

  it("judges a measured plan's key on its measurement, not on its devis", () => {
    expect(report.couples[0].passes[0].scopes.find((scope) => scope.id === "truth/a-plan-02.json")?.keys[0].status).toBe("out_of_tolerance");
    expect(row("EF", "truth/a-plan-02.json")).toMatchObject({ reference: "measured", outcome: "within", level: "high" });
    expect(doubts.summary.main.measured).toMatchObject({ plans: 1, keys: 1, outcomes: { within: 1 }, high_with_rule: { keys: 1, errors: 0 } });
  });

  it("judges every key of a generated dataset on its generator, keys absent from its truth included", () => {
    const generated = doubtsOf({ generator: true, measured }).doubts;
    expect(new Set(generated.keys.map((entry) => entry.reference))).toEqual(new Set(["generator"]));
    // Two plans are scored; the keys left at high confidence come from both here (a-plan-02 has one, right).
    expect(generated.summary.main.generator).toMatchObject({ plans: 2, keys: 7, outcomes: { absent_from_truth: 2 }, high_with_rule: { plans: 2 } });
  });

  // The keys of one plan are no independent evidence: the report says how many plans the keys at high confidence are
  // read on. Way it fails: it counts the plans scored, and twenty keys of eight sheets read as the evidence of ten.
  it("counts the plans the keys at high confidence are read on, not the plans scored", () => {
    const doubted = [documents[0], documentRun("a-plan-02", [[line("EF cuivre DN 22", 12, 0.5), ["PARALLEL_TWIN_RUNS"]]])];
    const { doubts: generated, report: doubtedReport } = doubtsOf({ generator: true, measured }, doubted);
    expect(generated.summary.main.generator).toMatchObject({ plans: 2, high_with_rule: { keys: 3, plans: 1 } });
    expect(generated.keys.find((entry) => entry.scope === "truth/a-plan-02.json")).toMatchObject({ level: "uncertain", read_on: ["a-plan-02"] });
    // A key no line reads is read on no plan, whatever plans its scope covers.
    expect(generated.keys.find((entry) => entry.key?.network === "RECS")).toMatchObject({ outcome: "missed", read_on: [] });
    expect(renderBenchReportMarkdown(doubtedReport)).toContain("| 3 (2) sur 1 plan |");
  });

  it("publishes counts of keys and plans in report.md, never a length", () => {
    const markdown = renderBenchReportMarkdown(report);
    const section = markdown.slice(markdown.indexOf(`### Doutes et confiance élevée (règle v${CONFIDENCE_RULE_VERSION})`));
    expect(section).toContain("ne sont pas des preuves indépendantes");
    expect(section).toContain("| hors réserve | devis | 1 | 6 | 1 | 2 | 1 | 2 | 4 (3) | 3 (2) sur 1 plan | 9,4 à 99,2 % | 1 (1) |");
    expect(section).toContain("| hors réserve | devis | PARALLEL_TWIN_RUNS | oui | 1 | 1 |");
    expect(section).not.toMatch(/\b1[0-4](,\d+)? ?m\b|moins de 1 %/);
  });
});
