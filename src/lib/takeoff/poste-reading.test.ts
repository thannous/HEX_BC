import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { TakeoffErrorCode } from "@/lib/takeoff/errors";
import { readingFingerprint } from "./reading-recovery-server";
import { extractLevelCChunkMetricsFromError } from "@/lib/takeoff/level-c-chunk-metrics";
import type { Poste } from "@/lib/takeoff/poste-list";
import { PlanReadingReference } from "@/lib/takeoff/plan-reading-inputs";
import { fictionalDossier, fictionalPreparationSnapshot } from "./plan-reading.test-fixtures";
import {
  finishPlanReading,
  posteVectorReadings,
  readPlanAgainstItemList,
} from "@/lib/takeoff/poste-reading";
import { controlledPosteCall, posteMeasured, posteNotFound, readPosteManifest } from "@/lib/takeoff/poste-reading.test-fixtures";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";

function poste(index: number, label: string, expectedUnit = "u", qualifiers: Poste["qualifiers"] = {}): Poste {
  return { id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`, label, expectedUnit, measurementBasis: null, qualifiers,
    sections: [], synonyms: [], referenceQuantity: 9876.5,
    origin: { kind: "manual", intentId: `i-${index}`, addedBy: "u-1", addedAt: "2026-11-22T08:00:00.000Z", addedInRevision: 1 } };
}

const LAVABO = poste(1, "Lavabo");
const WC = poste(2, "WC suspendu");
const EF = poste(3, "Distribution EF", "ml", { network: "EF", material: "cuivre", diameter: "DN 22" });
const ITEMS = [LAVABO, WC, EF];
const CONFIG = { thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, timeoutMs: 300_000, maxTotalTokens: 400_000,
  maxCostCents: 2_500 };
const JOB = { id: "99999999-9999-4999-8999-999999999999", tenant_id: "88888888-8888-4888-8888-888888888888" };

async function plan(pages: number) {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < pages; index += 1) pdf.addPage([595, 842]);
  const bytes = await pdf.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

describe("reading a mixed sheet with reviewed frames", () => {
  const localProof = (view: number, ratio: number, y: number) => ({
    view_id: `V1-${view}`, x0: 0.1, y0: y, x1: 0.7, y1: y, text: `Tube repéré en plan au 1/${ratio}`,
  });
  const zone = (ratio: number, y: number, include = true) => ({
    ratio, include, bounds: { x0: 10, x1: 550, y0: y, y1: y + 180 },
    reference: { from: { x: 24, y: y + 50 }, to: { x: 204, y: y + 50 }, metres: 180 / 72 * 0.0254 * ratio },
  });
  async function mixedPlan(page = 1, bytes = plan(1), lastRatio = 10) {
    const original = await bytes;
    const { sources, planFile } = fictionalDossier({ tenantId: JOB.tenant_id, projectId: JOB.id, planSetId: EF.id },
      { plan: Buffer.from(original), pieces: [] });
    const source = sources[0];
    source.drawing_view = { kind: "mixte", scaleSheets: { sha256: source.content_hash!, sheets: [{
      page, width: 595, height: 842, zones: [zone(50, 20), zone(20, 230), zone(lastRatio, 440), zone(5, 650, false)],
    }] } };
    const preparation = fictionalPreparationSnapshot(sources, { adjust: p => { p.conventions.measurement_basis = "dimensioned"; } });
    return { preparation, planFileId: planFile.id, pdf: { bytes: original, fileName: "Plan fictif.pdf" } };
  }
  const input = { job: JOB, listRevision: 5, model: "controlled", config: CONFIG, pageScale: () => 100 };
  type Proof = ReturnType<typeof localProof> | string;
  async function run(proofs: Proof[][], lastRatio = 10, unit = "m") {
    const items = proofs.map((_, i) => poste(i + 10, `Réseau ${i + 1}`, unit));
    const call = controlledPosteCall(({ key, owned }) => ({
      post_id: key, outcome: "measured", searched_pages: owned, reason_code: null, reason_text: null,
      observations: proofs[Number(key.slice(1)) - 1].map(evidence => ({ page: 1, evidence, quantity: 3.5, unit,
        method: evidence === "Cote complémentaire" ? "annotation" : "scaled_measure", measurement_basis: "axe",
        confidence: 0.95, basis_as_requested: true, counts_as: "distinct" })),
    }));
    const setup = await mixedPlan(1, plan(1), lastRatio);
    const reading = await readPlanAgainstItemList({ ...input, ...setup, call, items });
    const prompt = call.received[0].prompt;
    expect(prompt).not.toContain(setup.planFileId);
    expect(prompt).not.toContain(setup.preparation.preparation.sources[0].content_hash);
    expect(prompt).not.toContain("9876");
    return { manifest: readPosteManifest(prompt), answers: finishPlanReading(reading, items, []).answers };
  }

  it.each(["same_object", "distinct", "stale"] as const)("rapproche les vues d’un équipement sans cumuler les projections (%s)", async scenario => {
    const setup = await mixedPlan();
    const source = setup.preparation.preparation.sources[0];
    const sheet = source.drawing_view!.scaleSheets!.sheets[0];
    delete source.drawing_view!.scaleSheets;
    source.view_scales = { sha256: source.content_hash!, sheets: [{ ...sheet, reading: "combined",
      zones: sheet.zones.map(({ bounds }) => ({ bounds, ratio: 25, include: false })) }] };
    if (scenario === "stale") setup.pdf.bytes = await plan(2);
    const call = controlledPosteCall(entry => {
      const answer = posteMeasured(entry, [{ page: 1, quantity: 1 }, { page: 1, quantity: 1 }]);
      answer.observations[0].evidence = "L01 en plan";
      answer.observations[1].evidence = "L01 en coupe";
      answer.observations[1].counts_as = scenario === "distinct" ? "distinct" : "same_object";
      return answer;
    });
    const reading = await readPlanAgainstItemList({ ...input, ...setup, call, items: [LAVABO] });
    const prompt = call.received[0].prompt;
    const manifest = readPosteManifest(prompt);
    expect(manifest.view_scales).toBeUndefined();
    expect(manifest.page_scales.some(row => row.page === 1)).toBe(false);
    const [answer] = finishPlanReading(reading, [LAVABO], []).answers;
    if (scenario === "stale") {
      expect(prompt).not.toContain('"layout"');
      expect(answer.quantity).toBeNull();
      return;
    }
    expect(prompt).toContain('"layout"');
    expect(prompt).toContain("counts_as same_object");
    expect(prompt).not.toContain(source.content_hash);
    if (scenario === "same_object") {
      expect(answer.quantity).toEqual({ value: 1, unit: "u" });
      expect(answer.observations.map(row => row.role)).toEqual(["contribution", "alternative"]);
    } else {
      expect(answer).toMatchObject({ outcome: "uncertain", quantity: null, candidate: null });
      expect(answer.reasons.map(row => row.code)).toContain("MIXED_VIEWS");
    }
  });

  it.each([10, 20])("measures three runs using only their own scales, including a third view at 1/%i", async last => {
    const { manifest, answers } = await run([[localProof(1, 50, 0.1)], [localProof(2, 20, 0.4)], [localProof(3, last, 0.6)]], last);
    expect(manifest.page_scales).toEqual([]);
    expect(manifest.view_scales?.map(view => [view.page, view.view_id, view.scale])).toEqual([
      [1, "V1-1", "1/50"], [1, "V1-2", "1/20"], [1, "V1-3", `1/${last}`],
    ]);
    expect(manifest.view_scales?.[0].x0).toBeCloseTo(10 / 595, 5);
    expect(manifest.view_scales?.[0].y1).toBeCloseTo(200 / 842, 5);
    answers.forEach((answer, index) => {
      expect(answer).toMatchObject({ outcome: "measured", quantity: { value: 3.5, unit: "ml" } });
      expect(answer.reasons.map(reason => reason.code)).toContain("SCALE_UNCORROBORATED");
      expect(answer.observations[0].evidence).toContain(`Vue ${index + 1} · Tube repéré en plan au 1/${[50, 20, last][index]}`);
    });
  });

  it("keeps crossing, wrong-scale, unlocated, point-like and excluded runs out of both totals and candidates", async () => {
    const ok = localProof(1, 50, 0.1);
    const { answers } = await run([
      [{ ...ok, y1: 0.4 }], [localProof(1, 20, 0.1)], [localProof(2, 20, 0.1)], [ok.text], [localProof(4, 5, 0.9)],
      [{ ...ok, x1: ok.x0 }], [{ ...ok, text: "Tube au 1/50 ou au 1/20" }], [{ ...ok, text: "Tube seul" }],
      [{ ...ok, view_id: "V9-1" }], [localProof(2, 20, 0.6)],
    ], 20);
    for (const answer of answers) {
      expect(answer).toMatchObject({ outcome: "uncertain", quantity: null, candidate: null });
      expect(answer.observations[0].quantity).toBeNull();
      expect(answer.reasons[0].code).toBe("SCALE_UNKNOWN");
    }
  });

  it("never adds two views of a pipe or hides an ambiguous second run behind a measured one", async () => {
    const main = localProof(1, 50, 0.1);
    const { answers: [both, partial] } = await run([[main, localProof(2, 20, 0.4)], [main, { ...main, y1: 0.6 }]]);
    expect(both).toMatchObject({ outcome: "uncertain", quantity: null, candidate: null });
    expect(both.observations.map(row => row.quantity)).toEqual([3.5, 3.5]);
    expect(partial).toMatchObject({ outcome: "uncertain", quantity: null });
    expect(partial.observations.map(row => row.quantity)).toEqual([3.5, null]);
  });

  it("holds repeated geometry and separate indications for review, even when their labels differ", async () => {
    const line = localProof(1, 50, 0.1);
    const { answers: [duplicate, incomplete, fitting, separate] } = await run([
      [line, { ...line, text: "Départ EF au 1/50" }], [line, "Cote complémentaire"],
      [{ ...line, text: "Manchon 1/2 pouce au 1/50" }], [line, { ...line, y0: 0.2, y1: 0.2, text: "Retour EF au 1/50" }],
    ]);
    for (const answer of [duplicate, incomplete]) expect(answer).toMatchObject({ outcome: "uncertain", quantity: null, candidate: null });
    expect(duplicate.reasons[0].code).toBe("DUPLICATE_READING");
    expect(incomplete.reasons[0].code).toBe("MIXED_VIEWS");
    expect(fitting.quantity?.value).toBe(3.5);
    expect(separate.quantity?.value).toBe(7);
  });

  it("requires a two-dimensional extent for a surface", async () => {
    const line = localProof(1, 50, 0.1);
    const { answers: [flat, room] } = await run([[line], [{ ...line, y1: 0.2 }]], 10, "m²");
    expect(flat).toMatchObject({ outcome: "uncertain", quantity: null, candidate: null });
    expect(room.quantity?.value).toBe(3.5);
  });

  it("maps reviewed frames to the attached page in each overlapping chunk of a retained PDF", async () => {
    const setup = await mixedPlan(21, plan(24));
    const call = controlledPosteCall();
    const retained = { ...setup.pdf, originalBytes: setup.pdf.bytes, bytes: await plan(20),
      originalPageNumbers: Array.from({ length: 20 }, (_, i) => i + 4) };
    await readPlanAgainstItemList({ ...input, ...setup, pdf: retained, call, items: [EF] });
    expect(call.received.map(entry => readPosteManifest(entry.prompt).view_scales?.map(row => row.page)))
      .toEqual([undefined, [10, 10, 10], [2, 2, 2]]);
  });

  it.each(["inactive", "unconfirmed", "other copy", "hash", "dimensions", "unchecked", "overlap", "schematic"])(
    "does not fall back to a sheet scale if frames cannot be trusted (%s)", async problem => {
      const setup = await mixedPlan();
      const source = setup.preparation.preparation.sources[0];
      const sheet = source.drawing_view!.scaleSheets!.sheets[0];
      if (problem === "inactive") source.active = false;
      if (problem === "unconfirmed") source.confirmed = false;
      if (problem === "other copy") setup.pdf.bytes = await plan(2);
      if (problem === "hash") source.content_hash = "e".repeat(64);
      if (problem === "dimensions") sheet.width += 10;
      if (problem === "unchecked") sheet.zones[1].reference!.metres *= 2;
      if (problem === "overlap") sheet.zones[1].bounds.y0 = 150;
      if (problem === "schematic") source.drawing_view!.kind = "synoptique";
      const call = controlledPosteCall();
      await readPlanAgainstItemList({ ...input, ...setup, call, items: [EF] });
      const manifest = readPosteManifest(call.received[0].prompt);
      expect(manifest.view_scales).toBeUndefined();
      expect(manifest.page_scales.some(row => row.page === 1)).toBe(false);
    });
});

const DPGF_ROWS = "Lavabo;9876,5;u;120,00 €";
const CCTP_PASSAGE = "Lavabos en porcelaine posés sur consoles.";
const DPGF_PIECE = { kind: "dpgf", documentId: "77777777-7777-4777-8777-777777777771", name: "DPGF plomberie.xlsx", revision: "A" };
const DPGF_CONTENT = { passages: [DPGF_ROWS] };

/** The written pieces a preparation retains, as the reading rule admits them: the CCTP, and nothing for the DPGF. */
function admittedReferences() {
  return [
    PlanReadingReference.admit(DPGF_PIECE, DPGF_CONTENT),
    PlanReadingReference.admit({ kind: "cctp", documentId: "77777777-7777-4777-8777-777777777772", name: "CCTP plomberie.pdf", revision: "B" },
      { passages: [CCTP_PASSAGE] }),
  ].flatMap((admission) => admission?.reference ?? []);
}

/** A plan of 20 retained pages, the original pages 101 to 120 of its file: fragments 1–10, 9–18, 17–20. */
async function read(call = controlledPosteCall(), items = ITEMS) {
  return readPlanAgainstItemList({ call, job: JOB, items, listRevision: 5, model: "controlled", config: CONFIG,
    pdf: { fileName: "Plan RDC.pdf", bytes: await plan(20), originalPageNumbers: Array.from({ length: 20 }, (_, index) => 101 + index) },
    references: admittedReferences() });
}

describe("readPlanAgainstItemList", () => {
  it("reads a plan against its list, fragment by fragment, through the local reader's call", async () => {
    const call = controlledPosteCall((entry) => {
      if (entry.label === "Lavabo" && entry.chunkId === "f1-b1") return posteMeasured(entry, [{ page: 2, quantity: 3 }]);
      if (entry.label === "Lavabo" && entry.chunkId === "f3-b1") return posteMeasured(entry, [{ page: 3, quantity: 2 }]);
      return posteNotFound(entry);
    });
    const reading = await read(call);
    const { answers } = finishPlanReading(reading, ITEMS, []);

    expect(call.received.map((entry) => entry.chunkId)).toEqual(["f1-b1", "f2-b1", "f3-b1"]);
    expect(reading).toMatchObject({ calls: 3, pageCount: 20, chunksCount: 3, planPages: Array.from({ length: 20 }, (_, i) => 101 + i) });
    expect(answers.map((answer) => [answer.itemId, answer.outcome, answer.quantity])).toEqual([
      [LAVABO.id, "measured", { value: 5, unit: "u" }], [WC.id, "not_found", null], [EF.id, "not_found", null]]);
    // The plan's original pages: fragment 1's page 2 is page 102; fragment 3's page 3 is the PDF's page 19, page 119.
    expect(answers[0].observations.map((entry) => entry.page)).toEqual([102, 119]);
    expect(reading.metrics.map((metric) => [metric.index, metric.start, metric.end, metric.status])).toEqual([
      [0, 1, 10, "success"], [1, 9, 18, "success"], [2, 17, 20, "success"]]);
    expect(reading.tokenUsage.totalTokens).toBe(3_000);
  });

  it("attaches the fragment and only the written technical pieces, never the DPGF, its figures or an identifier", async () => {
    const call = controlledPosteCall();
    await read(call);

    for (const received of call.received) {
      expect(received.files.map((file) => file.mimeType)).toEqual(["text/plain", "application/pdf"]);
      expect(Buffer.from(received.files[0].data, "base64").toString()).toBe(CCTP_PASSAGE);
      expect(received.prompt).toContain("CCTP plomberie.pdf");
      expect(received.prompt).not.toMatch(/DPGF plomberie|9876|120,00|00000000-0000-4000-8000|77777777-|99999999-|88888888-/u);
    }
    const fragment = await PDFDocument.load(Buffer.from(call.received[2].files[1].data, "base64"));
    expect(fragment.getPageCount()).toBe(4);
  });

  // The reading rule alone makes a reference (`PlanReadingReference.admit`): a value shaped like one stops the reading
  // before any call, whatever its caller's types said.
  it("sends nothing when handed a piece the reading rule did not admit", async () => {
    const call = controlledPosteCall();
    // @ts-expect-error An object of the same shape is not a reference for the compiler: only `admit` makes one.
    const forged: PlanReadingReference = { kind: "cctp", documentId: DPGF_PIECE.documentId, name: DPGF_PIECE.name, revision: null,
      provenance: "Classeur joint en CSV.", file: { data: Buffer.from(DPGF_ROWS, "utf8").toString("base64"), mimeType: "text/plain" } };
    await expect(readPlanAgainstItemList({ call, job: JOB, items: ITEMS, listRevision: 5, model: "controlled", config: CONFIG,
      pdf: { fileName: "Plan RDC.pdf", bytes: await plan(2) }, references: [forged] })).rejects.toThrow("did not admit");
    expect(call.received).toEqual([]);
  });

  it("tells each call the scale retained for its sheets, found by their original page", async () => {
    const call = controlledPosteCall();
    const asked: number[] = [];
    await readPlanAgainstItemList({ call, job: JOB, items: ITEMS, listRevision: 5, model: "controlled", config: CONFIG,
      pdf: { fileName: "Plan RDC.pdf", bytes: await plan(20), originalPageNumbers: Array.from({ length: 20 }, (_, index) => 101 + index) },
      pageScale: (page) => {
        asked.push(page);
        return page === 102 ? 50 : page === 118 ? 20 : null;
      } });

    expect(asked).toEqual(Array.from({ length: 20 }, (_, index) => 101 + index));
    // Original page 118 is the PDF's page 18: page 10 of fragment 9–18, page 2 of fragment 17–20.
    expect(call.received.map((entry) => readPosteManifest(entry.prompt).page_scales)).toEqual([
      [{ page: 2, scale: "1/50" }], [{ page: 10, scale: "1/20" }], [{ page: 2, scale: "1/20" }]]);
  });

  it("asks a long list in batches, each item keeping its key over the plan", async () => {
    const items = Array.from({ length: 41 }, (_, index) => poste(100 + index, `Poste ${index}`));
    const call = controlledPosteCall();
    const reading = await read(call, items);

    expect(call.received.map((entry) => entry.chunkId)).toEqual(["f1-b1", "f1-b2", "f2-b1", "f2-b2", "f3-b1", "f3-b2"]);
    expect(readPosteManifest(call.received[5].prompt).requested_posts.map((entry) => entry.post_id)).toEqual(["P0041"]);
    expect(finishPlanReading(reading, items, []).answers).toHaveLength(41);
  });

  it("continues after one missing answer and assigns unsearched pages to this item only", async () => {
    const call = controlledPosteCall((entry) => entry.chunkId === "f2-b1" && entry.label === "WC suspendu" ? "omit" : posteNotFound(entry));
    const reading = await read(call);
    expect(call.received.map(entry => entry.chunkId)).toEqual(["f1-b1", "f2-b1", "f3-b1"]);
    const answers = finishPlanReading(reading, ITEMS, []).answers;
    expect(answers.map(answer => answer.outcome)).toEqual(["not_found", "uncertain", "not_found"]);
    expect(answers[1]).toMatchObject({ quantity: null, candidate: null, unreadablePages: reading.fragments[1].ownedPages });
    expect(answers[1].searchedPages.some(page => reading.fragments[1].ownedPages.includes(page))).toBe(false);
    expect(answers[1].reasons).toContainEqual(expect.objectContaining({ by: "worker", text: "Aucune réponse exploitable pour cet ouvrage." }));
    expect(answers[0].unreadablePages).toEqual([]);
    expect(answers[2].unreadablePages).toEqual([]);
  });

  it("refuses an out-of-scope page even when its item is also malformed", async () => {
    const call = controlledPosteCall(posteNotFound, { alter: output => ({ ...output, responses: output.responses.map((row, i) =>
      i === 1 ? { ...row, searched_pages: [999], observations: [{ page: 999, quantity: -2 }] } : row) }) });
    await expect(read(call)).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA });
  });

  it("refuses an answer of the first format or of another version as an invalid answer", async () => {
    const first = controlledPosteCall(posteNotFound, { alter: (output) => ({ items: [], warnings: [], metadata: output }) });
    await expect(read(first)).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA });
    // A schema failure of the local reader carries the tokens it consumed: the call's metric keeps them.
    const spent = Object.assign(new Error("schema"), { name: "ZodError", usage: { inputTokens: 700, reasoningTokens: 0, outputTokens: 50,
      totalTokens: 750 } });
    const failure = await readPlanAgainstItemList({ call: async () => { throw spent; }, job: JOB, items: ITEMS, listRevision: 5,
      model: "controlled", config: CONFIG, pdf: { fileName: "Plan RDC.pdf", bytes: await plan(4) } }).catch((error: unknown) => error);
    expect(extractLevelCChunkMetricsFromError(failure).map((metric) => [metric.status, metric.token_count])).toEqual([["failed", 750]]);
    const version = controlledPosteCall(posteNotFound, { alter: (output) => ({ ...output, prompt_version: "takeoff-c-v2" }) });
    await expect(read(version)).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA });
    const other = controlledPosteCall(posteNotFound, { alter: (output) => ({ ...output, chunk_id: "f9-b1" }) });
    await expect(read(other)).rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA,
      details: { reason: "OUTPUT_VERSION" } });
  });

  it("stops at the budget of the detailed reading like the first format", async () => {
    const call = controlledPosteCall(posteNotFound, { totalTokens: 150_000 });
    const failure = await read(call).catch((error: unknown) => error);

    expect(failure).toMatchObject({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED });
    expect(call.received).toHaveLength(3);
  });

  it("checks the lease and the tenant before every call", async () => {
    const order: string[] = [];
    const call = controlledPosteCall((entry) => {
      order.push(`call:${entry.chunkId}`);
      return posteNotFound(entry);
    });
    await readPlanAgainstItemList({ call, job: JOB, items: [LAVABO], listRevision: 5, model: "controlled", config: CONFIG,
      pdf: { fileName: "Plan RDC.pdf", bytes: await plan(20) }, beforeCall: async () => { order.push("check"); } });

    expect(order).toEqual(["check", "call:f1-b1", "check", "call:f2-b1", "check", "call:f3-b1"]);
  });
});

describe("posteVectorReadings and finishPlanReading", () => {
  it("attaches the vector reading of the plan's own pages, as an alternative of the model's measure", async () => {
    const call = controlledPosteCall((entry) => entry.label === "Distribution EF" && entry.chunkId === "f1-b1"
      ? posteMeasured(entry, [{ page: 3, quantity: 12.5, unit: "ml" }]) : posteNotFound(entry));
    const reading = await read(call);
    const network = (page: number, quantity: number, planFileId = "plan-a", read = true): VectorPageOutcome => ({
      document: { kind: "plan_file", plan_file_id: planFileId }, fileName: "Plan RDC.pdf", page, record: read ? {} as never : null,
      error: null,
      items: [{ item: { designation: "EF cuivre DN 22", quantity, unit: "ml", confidence: 0.9, evidence: "Lecture vectorielle", category: "réseau" },
        doubts: [],
        geometry: { schema_version: 1, kind: "network", network: "EF", material: "cuivre", dn: 22, zone: null, level: null, groups: [],
          segments_m: [], polygon_m: null, length_m: quantity, area_m2: null, transform: null } as never }],
    });
    // Another plan's page and a page whose vector reading failed (nothing persisted for it) give no reading.
    const vectors = posteVectorReadings([network(103, 12.55), network(103, 80, "plan-b"), network(250, 4), network(104, 9, "plan-a", false)],
      "plan-a");

    expect(vectors.map((entry) => [entry.key, entry.page, entry.quantity])).toEqual([["plan-a:103:0", 103, 12.55], ["plan-a:250:0", 250, 4]]);
    const { answers, unattachedVectorReadings } = finishPlanReading(reading, ITEMS, vectors);
    expect(answers[2]).toMatchObject({ outcome: "measured", quantity: { value: 12.5, unit: "ml" } });
    expect(answers[2].observations.map((entry) => [entry.page, entry.role, entry.source])).toEqual([[103, "contribution", "model"],
      [103, "alternative", "vector"]]);
    // A page of another plan's reading never reaches this one.
    expect(unattachedVectorReadings).toEqual([]);
  });

  it("leaves an air duct's length out of the postes, the keys of the page's other lines unchanged (air ducts, lot 1)", () => {
    const geometry = (network: string) => ({ schema_version: 1, kind: "network", network, material: "acier-galvanise", dn: 400, zone: null, level: null,
      groups: [], segments_m: [], polygon_m: null, length_m: 3, area_m2: null, transform: null }) as never;
    const page: VectorPageOutcome = {
      document: { kind: "plan_file", plan_file_id: "plan-a" }, fileName: "Plan RDC.pdf", page: 7, record: {} as never, error: null,
      items: [
        { item: { designation: "AS acier galvanisé 400x200", quantity: 3, unit: "ml", confidence: 0.5, evidence: "Lecture vectorielle", category: "gaine" },
          doubts: ["AIR_DUCT_EVIDENCE"], geometry: geometry("AS") },
        { item: { designation: "EF cuivre DN 22", quantity: 5, unit: "ml", confidence: 0.9, evidence: "Lecture vectorielle", category: "réseau" },
          doubts: [], geometry: geometry("EF") },
      ],
    };
    expect(posteVectorReadings([page], "plan-a").map((entry) => [entry.key, entry.designation])).toEqual([["plan-a:7:1", "EF cuivre DN 22"]]);
  });

  it("turns a refusal of the merged plan into the plan's explicit error", async () => {
    const reading = await read();
    expect(() => finishPlanReading({ ...reading, fragments: reading.fragments.slice(0, 2) }, ITEMS, []))
      .toThrow(expect.objectContaining({ code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA,
        details: expect.objectContaining({ reason: "UNPROCESSED_PAGES", chunk_id: "plan" }) }));
  });
});

it("reprend au lot en échec et applique les nouvelles consignes uniquement aux lots restants", async () => {
  const saved = new Map<number, { fingerprint: string; answer: unknown }>();
  const checkpoint = () => async (index: number, inputs: unknown[], data?: unknown) => {
    const fingerprint = readingFingerprint(inputs);
    if (data !== undefined) saved.set(index, { fingerprint, answer: structuredClone(data) });
    const prior = saved.get(index);
    if (prior && prior.fingerprint !== fingerprint) throw new Error("Lot modifié");
    return prior?.answer ?? null;
  };
  let instruction = "ancienne";
  const outlineContext = async (received: string[]) => {
    received.push(instruction);
    return `Consigne ${instruction}\n`;
  };
  const pdf = { fileName: "Plan test.pdf", bytes: await plan(20) };
  const input = { job: JOB, items: ITEMS, listRevision: 5, model: "controlled", config: CONFIG, checkpoint, pdf, outlineContext };
  const first = controlledPosteCall(entry => entry.chunkId === "f2-b1" ? "omit" : posteNotFound(entry));
  await expect(readPlanAgainstItemList({ ...input, call: first })).rejects.toMatchObject({
    code: TakeoffErrorCode.TAKEOFF_LEVEL_C_INVALID_SCHEMA,
  });
  expect([...saved.keys()]).toEqual([0]);
  instruction = "nouvelle";
  const call = controlledPosteCall();
  const delivered: string[][] = [];
  const result = await readPlanAgainstItemList({ ...input, call,
    onFragment: async (_fragment, _views, received) => { delivered.push(received); },
  });
  expect(call.received.map(entry => entry.chunkId)).toEqual(["f2-b1", "f3-b1"]);
  for (const entry of call.received) expect(entry.prompt).toContain("Consigne nouvelle");
  expect(delivered).toEqual([["ancienne"], ["nouvelle"], ["nouvelle"]]);
  expect(result.fragments).toHaveLength(3);
  expect(result).toMatchObject({ calls: 2, reusedCalls: 1, tokenUsage: { totalTokens: 2000 } });
});
