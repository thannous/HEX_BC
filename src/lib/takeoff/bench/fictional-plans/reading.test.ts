import { readFile } from "node:fs/promises";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { createDecisionsTokenBudget } from "@/lib/ai/decisions-budget";
import { loadBenchDataset } from "@/lib/takeoff/bench/dataset";
import { FICTIONAL_PLANS_CONTROL_FILE, FICTIONAL_PLANS_DIRECTORY, type FictionalControl, type FictionalControlCase } from "@/lib/takeoff/bench/fictional-plans/dataset";
import type { DocumentRun } from "@/lib/takeoff/bench/run";
import { buildScoreScopes, scoreScopes, type ScopeScore } from "@/lib/takeoff/bench/score";
import { runVectorBench, type VectorReadingSummary } from "@/lib/takeoff/bench/vector-run";
import { isNetworkClass } from "@/lib/takeoff/vectors/classify";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { classifyVectorGroups, decisionsOfOutcome } from "@/lib/takeoff/vectors/group-decisions-server";
import { AIR_DUCT_CATEGORY, vectorItemsWithDoubts } from "@/lib/takeoff/vectors/items";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";

// What the vector reading does today with the sheets of the fictional plumbing set (TI-747), by keywords alone and
// through the bench itself: the set is loaded as a dataset (takeoff:bench:check included), every page goes through
// the real extraction (a pdfjs child process), reading and items, and the bench's own score judges each key at
// ±10 % of the length the generator computed. Each test below names a way of drawing the reading gets right, and
// turns red when it stops doing so.

/** Lengths the reading takes from a single stroke along the axis: read to the centimetre, not only within the tolerance. */
const EXACT_M = 0.02;

type Sheet = { entry: FictionalControlCase; score: ScopeScore; reading: VectorReadingSummary; run: DocumentRun };
const sheets = new Map<string, Sheet>();

beforeAll(async () => {
  const root = path.resolve(FICTIONAL_PLANS_DIRECTORY);
  const control = JSON.parse(await readFile(path.join(root, FICTIONAL_PLANS_CONTROL_FILE), "utf8")) as FictionalControl;
  const dataset = await loadBenchDataset(root, "all");
  const result = await runVectorBench({
    documents: dataset.selected.map(({ document, bytes }) => ({ id: document.id, lot: document.lot, role: "truth", bytes, sha256: document.sha256 as string,
      pages: document.pages as number, level: document.level, zone: document.zone })),
    groups: dataset.groups, repeat: 1,
  });
  const [pass] = result.run.couples[0].passes;
  const scores = scoreScopes(buildScoreScopes(dataset.truthFiles, dataset.manifest.documents), new Map(pass.documents.map((document) => [document.id, document.items])),
    { itemRefs: true });
  for (const entry of control.cases) {
    const score = scores.find((scope) => scope.documents.includes(entry.document));
    const reading = result.vector.passes[0].documents.find((document) => document.id === entry.document)?.pages[0].reading;
    const run = pass.documents.find((document) => document.id === entry.document);
    if (!score || !reading || !run) throw new Error(`${entry.document} was not read.`);
    sheets.set(entry.case, { entry, score, reading, run });
  }
}, 120_000);

function sheet(name: string) {
  const found = sheets.get(name);
  if (!found) throw new Error(`The set has no sheet « ${name} ».`);
  return found;
}

/** The bench's verdict on the keys named « EF DN 22 », with the length the generator gives each and the length read. */
function verdicts(name: string, keys: readonly string[]) {
  const { entry, score } = sheet(name);
  return keys.map((key) => {
    const length = entry.lengths.find((candidate) => `${candidate.network} ${candidate.dn}` === key);
    const scored = score.keys.find((candidate) => `${candidate.key.network} ${candidate.key.dn}` === key);
    if (!length || !scored) throw new Error(`${name} has no key ${key}.`);
    return { key, status: scored.status, expected: scored.expected, generated: length.length_m, read: scored.actual ?? Number.NaN };
  });
}

/** Every key named is within the tolerance of the generator's length; with `exact`, to the centimetre. */
function expectRead(name: string, keys: readonly string[], options: { exact?: boolean } = {}) {
  for (const verdict of verdicts(name, keys)) {
    expect(verdict, `${name} ${verdict.key}`).toMatchObject({ status: "ok", expected: verdict.generated });
    if (options.exact !== false) expect(Math.abs(verdict.read - verdict.generated), `${name} ${verdict.key}: ${verdict.read} m read`).toBeLessThanOrEqual(EXACT_M);
  }
}

/** The classes the reading gave the groups holding one of these stroke colours. */
function classesOf(name: string, colors: readonly string[]) {
  return sheet(name).reading.groups.filter((group) => group.colors.some((color) => colors.includes(color))).map((group) => group.class);
}

describe("the vector reading of the fictional plumbing set", () => {
  it("measures the six pipes on the two-scale sheet at the scale of their own view", () => {
    expectRead("deux-echelles", ["EF DN 22", "ECS DN 16", "EU DN 100", "EF DN 16", "ECS DN 12", "EU DN 40"]);
  });

  it("reads the three networks of the witness sheet at the title-block scale its control dimension verifies", () => {
    const { reading, score } = sheet("temoin");
    expect(reading.scale).toMatchObject({ status: "verified", denominator: 100 });
    expectRead("temoin", ["EF DN 22", "ECS DN 16", "EU DN 100"]);
    // Nothing else: the legend samples and the leaders are no pipe.
    expect(score.false_positives).toEqual([]);
  });

  it("reads the three networks of a sheet whose graduated scale bar checks its title-block scale, graduation by graduation (TI-750)", () => {
    expect(sheet("barre-graduee").reading.scale).toMatchObject({ status: "verified", denominator: 100 });
    expectRead("barre-graduee", ["EF DN 22", "ECS DN 16", "EU DN 100"]);
  });

  it("reads the three networks of a sheet whose legend draws each sample before its label written in full (TI-755)", () => {
    const { reading, score } = sheet("legende-echantillon-avant");
    expect(reading.legend.entries.map((entry) => [entry.text, entry.network])).toEqual([
      ["Eau froide (EF)", "EF"], ["Eau chaude sanitaire (ECS)", "ECS"], ["Eaux usées (EU)", "EU"],
    ]);
    expectRead("legende-echantillon-avant", ["EF DN 22", "ECS DN 16", "EU DN 100"]);
    // Nothing else: the samples drawn before their labels are no pipe.
    expect(score.false_positives).toEqual([]);
  });

  it("counts once a pipe drawn as a stroke under a lighter stroke", () => {
    expectRead("contour-et-remplissage", ["EF DN 22"]);
  });

  it("counts once a pipe drawn as two edges around a tinted core", () => {
    // The mitred corners of the edges add a few centimetres: within the tolerance, not to the centimetre.
    expectRead("contour-et-remplissage", ["ECS DN 16"], { exact: false });
    const { reading } = sheet("contour-et-remplissage");
    const family = reading.groups.filter((group) => group.class === "ECS");
    expect(new Set(family.flatMap((group) => group.colors)).size).toBeGreaterThan(1);
  });

  it("counts once, at its axis, a pipe drawn as a closed outline over a filled polygon (TI-751)", () => {
    // To the centimetre: neither the two edges of a 1 mm band, the caps of its ends nor its mitred corners add length.
    expectRead("contour-et-remplissage", ["EU DN 100"]);
    expect(sheet("contour-et-remplissage").score.false_positives).toEqual([]);
  });

  it("reads the whole length of a pipe drawn with the dash pattern of the PDF", () => {
    expectRead("pointilles", ["EF DN 22", "EU DN 100"]);
  });

  it("reads the whole axis of a pipe drawn as dashes one by one, blanks included, with the size of its labels (TI-752)", () => {
    // To the centimetre: the generator puts a dash at each end of every segment, so the axis runs from dash end to dash end.
    expectRead("pointilles", ["ECS DN 16"]);
    // No dash is left without the size of the pipe it belongs to: no « ECS » line without DN.
    expect(sheet("pointilles").score.false_positives).toEqual([]);
  });

  it("leaves a network outside the list « à revoir » and gives its length to no network of the list", () => {
    const { entry, score } = sheet("hors-liste");
    if (entry.outside_truth.length === 0) throw new Error("The sheet draws no network outside the list.");
    expect(classesOf("hors-liste", entry.outside_truth.map((pipe) => pipe.color))).toEqual(entry.outside_truth.map(() => null));
    expectRead("hors-liste", ["EF DN 22", "ECS DN 16", "EU DN 100"]);
    expect(score.false_positives).toEqual([]);
  });

  it("gives a pipe the legend alone names outside the list, drawn along the hot water, neither that network nor any length (TI-704)", async () => {
    // By keywords the pipe has no class, and its two strokes are candidates of the classification. Its rules are read
    // here as the worker reads them once no call is left (never a model): the band along the hot water gave both
    // strokes ECS, and their length a second « ECS » line.
    const { entry } = sheet("hors-liste-le-long");
    const [pipe] = entry.outside_truth;
    const hotWater = entry.lengths.find((length) => length.network === "ECS");
    if (!pipe || !hotWater) throw new Error("The sheet draws no pipe outside the list along the hot water.");
    const { selected: [document] } = await loadBenchDataset(path.resolve(FICTIONAL_PLANS_DIRECTORY), [entry.document]);
    const extraction = await extractVectorPage(document.bytes, 1);
    const keywords = readVectorPage(extraction);
    const outcome = await classifyVectorGroups({ bytes: document.bytes, extraction, reading: keywords, owner: { userId: "fictif", tenantId: "fictif" } as never,
      context: { tenantId: "fictif", projectId: "fictif", preparationFingerprint: "fictif" }, budget: createDecisionsTokenBudget(1, 1), limits: { maxBatchCalls: 0 } });
    const reading = readVectorPage(extraction, { decisions: decisionsOfOutcome(outcome) });
    expect(reading.groups.filter((group) => group.colors.includes(pipe.color)).map((group) => group.class)).toEqual([null]);
    // Neither stroke of the pipe, nor any other group, holds a class from a rule; the sheet gives its three lengths and no other line.
    expect(reading.groups.filter((group) => group.source === "rule")).toEqual([]);
    const { items } = vectorItemsWithDoubts(reading, entry.document);
    expect(items.filter((item) => item.designation.startsWith("ECS")).map((item) => item.quantity)).toEqual([hotWater.length_m]);
    expect(items.map((item) => item.designation.split(" ")[0]).sort()).toEqual(entry.lengths.map((length) => length.network).sort());
  });

  it("measures neither the grid axes, the background lines nor the air duct drawn around the pipes", () => {
    const { entry } = sheet("leurres");
    if (entry.decoys.length === 0) throw new Error("The sheet draws no decoy.");
    for (const decoy of entry.decoys) {
      const classes = classesOf("leurres", decoy.colors);
      expect(classes.length, decoy.name).toBeGreaterThan(0);
      expect(classes.filter((value) => isNetworkClass(value)), decoy.name).toEqual([]);
    }
    // The pipes they run along keep their length: neither a decoy nor a legend sample is added to it.
    expectRead("leurres", ["ECS DN 16", "EU DN 100"]);
  });

  it("keeps the existing cold-water pipe in a lighter tint for review without inventing a quantity (TI-754)", () => {
    const { entry, score } = sheet("leurres");
    const existing = entry.outside_truth.find((pipe) => pipe.label === "EF existant conservé");
    if (!existing) throw new Error("The sheet draws no existing cold-water pipe.");
    expect(classesOf("leurres", [existing.color])).toEqual([null]);
    expectRead("leurres", ["EF DN 22"]);
    expect(score.false_positives).toEqual([]);
  });

  it("measures separately two connected networks sharing the same colour with distinct PDF dash patterns (TI-756)", () => {
    expectRead("bouclage-meme-teinte", ["ECS DN 16", "RECS DN 12"]);
    expect(sheet("bouclage-meme-teinte").score.false_positives).toEqual([]);
  });

  it("measures each insulated pipe once at its axis and keeps the neighbouring supply and return", () => {
    expectRead("tubes-calorifuges", ["CHW-S DN 108", "CHW-S DN 28", "CHW-R DN 54"]);
    expect(sheet("tubes-calorifuges").score.false_positives).toEqual([]);
  });

  it("reads the networks of a sheet drawn on named layers, legend samples on the pipes' layers left out", () => {
    const { reading, score } = sheet("calques");
    expect(reading.mode).toBe("layers");
    expectRead("calques", ["EF DN 22", "ECS DN 16", "EU DN 100"]);
    expect(score.false_positives).toEqual([]);
  });

  // Air ducts, lot 1: each duct once at its axis within ±10 % of the generator's length, as evidence only (never a
  // scored key, never at high confidence), and the pipes beside them as before.
  it.each([
    ["gaines-rectangulaires", ["EF DN 22", "ECS DN 16", "EU DN 100"]],
    ["gaines-circulaires", ["EF DN 22"]],
  ])("measures the air ducts of « %s » once at their axis, as evidence beside unchanged pipes", (name, pipes) => {
    const { entry, score, run } = sheet(name);
    const ducts = entry.ducts ?? [];
    expect(ducts.length).toBeGreaterThan(0);
    const lines = run.items.map((item, index) => ({ item, doubts: run.item_doubts?.[index] ?? [] }))
      .filter(({ item }) => item.category === AIR_DUCT_CATEGORY);
    expect(lines).toHaveLength(ducts.length);
    for (const duct of ducts) {
      const found = lines.filter(({ item }) => item.designation.split(" ")[0] === duct.network && item.designation.endsWith(duct.section));
      expect(found.map(({ item }) => item.designation), `${duct.label}`).toHaveLength(1);
      const [{ item, doubts }] = found;
      expect(Math.abs(item.quantity - duct.length_m) / duct.length_m, `${duct.label}: ${item.quantity} m read`).toBeLessThanOrEqual(0.1);
      expect(item.confidence, duct.label).toBeLessThan(0.8);
      expect(doubts, duct.label).toContain("AIR_DUCT_EVIDENCE");
      expect(doubts, duct.label).not.toContain("AIR_DUCT_WIDTH_MISMATCH");
    }
    expect(score.out_of_score_items.filter((item) => item.reason === "evidence_only")).toHaveLength(ducts.length);
    expectRead(name, pipes);
    expect(score.keys).toHaveLength(pipes.length);
    expect(score.false_positives).toEqual([]);
  });

  // Keep the high-confidence witness and look for silent errors across the entire corpus (TI-749).
  it("leaves at high confidence no length the generator proves wrong, and doubts none of the witness sheet's (TI-749)", () => {
    const { run: witness } = sheet("temoin");
    expect(witness.items.map((item, index) => [item.confidence, witness.item_doubts?.[index]])).toEqual([[0.9, []], [0.9, []], [0.9, []]]);

    const silent: string[] = [];
    for (const [name, { score, run }] of sheets) {
      const groups = [
        ...score.keys.filter((key) => key.status === "out_of_tolerance").map((key) => ({ label: `${key.key.network} ${key.key.dn}`, refs: key.item_refs ?? [] })),
        ...score.false_positives.map((group) => ({ label: group.key ? `${group.key.network} ${group.key.dn}` : String(group.reason), refs: group.item_refs ?? [] })),
      ];
      for (const { label, refs } of groups) {
        expect(refs.length, `${name} ${label}: its lines are named`).toBeGreaterThan(0);
        if (refs.every((ref) => (run.items[ref.index].confidence ?? 0) >= 0.8)) silent.push(`${name} ${label}`);
      }
    }
    expect(silent).toEqual([]);
    // The independent wrong-quantity fixtures in doubt-counts.test.ts also exercise this rule when every drawn key is right.
  });

  it("lowers confidence on the witness when its cold-water labels are missing (TI-749)", async () => {
    // All original fictional pipes now score correctly. Suppress the witness's printed EF labels in the extraction
    // to keep a counterexample without changing the historical PDFs or their truths.
    const { entry } = sheet("temoin");
    const { selected: [document] } = await loadBenchDataset(path.resolve(FICTIONAL_PLANS_DIRECTORY), [entry.document]);
    const extraction = await extractVectorPage(document.bytes, 1);
    const texts = extraction.texts.filter((text) => !/^EF\s*-\s*cuivre\s*DN\s*22$/i.test(text.str.trim()));
    expect(texts.length).toBeLessThan(extraction.texts.length);
    const reading = readVectorPage({ ...extraction, texts });
    const { items, doubts } = vectorItemsWithDoubts(reading, entry.document);
    const index = items.findIndex((item) => item.designation === "EF");
    expect(items[index]).toMatchObject({ confidence: 0.5 });
    expect(doubts[index]).toEqual(expect.arrayContaining(["DN_NOT_READ", "MATERIAL_NOT_READ"]));
  });
});
