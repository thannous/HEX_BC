import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyTakeoffPreparation,takeoffPreparationSourceSchema,evaluateTakeoffPreparation,type TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";

// The local plan's credential, model listing and request (TI-704 option B): mocks, never the network. Only the test of
// the plan's first use reaches them; every other local test injects `local.call`.
vi.mock("@/lib/ai/chatgpt-local-auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/chatgpt-local-auth")>(), getLocalChatGptCredential: vi.fn(),
}));
vi.mock("@/lib/ai/chatgpt-local-inference", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai/chatgpt-local-inference")>(), assertLocalChatGptOverride: vi.fn(), callLocalChatGptStructured: vi.fn(),
}));

import { getLocalChatGptCredential } from "@/lib/ai/chatgpt-local-auth";
import { assertLocalChatGptOverride, callLocalChatGptStructured } from "@/lib/ai/chatgpt-local-inference";
import type { OpenAiDecisionsResult } from "@/lib/ai/decisions";
import type { DownloadedTakeoffFile } from "@/lib/takeoff/source-loader";
import { sha256Hex } from "@/lib/takeoff/sha256";
import * as pageModel from "@/lib/takeoff/vectors/page-model";
import * as pageScale from "@/lib/takeoff/vectors/scale";
import { prepareVectorPage, readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import * as vectorExtraction from "@/lib/takeoff/vectors/extraction";
import { VectorExtractionError, type VectorGroupKey, type VectorPageExtraction, type VectorPath, type VectorText } from "@/lib/takeoff/vectors/extraction";
import * as questionSheets from "@/lib/takeoff/vectors/question-sheet";
import { buildTakeoffVectorPersistence } from "@/lib/takeoff/vectors/worker-persistence-server";
import { GROUP_DECISIONS_CALL_ESTIMATE_TOKENS, type GroupDecisionsDecide, type GroupDecisionsRender } from "@/lib/takeoff/vectors/group-decisions-server";
import type { EvidenceImagePlan } from "@/lib/takeoff/vectors/group-evidence-images";
import type { GroupEvidenceImages, GroupImage } from "@/lib/takeoff/vectors/group-evidence-render-server";
import { VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { vectorPageWarnings } from "@/lib/takeoff/vectors/worker-persistence-server";
import { LocalGroupsStop, type LocalGroupsCall } from "@/lib/takeoff/vectors/group-local-model-server";
import {
  preparationCalibration,
  preparationPageScale,
  readTakeoffVectorPages,
  TAKEOFF_VECTOR_DECISIONS_LIMITS,
  TAKEOFF_VECTOR_LOCAL_LIMITS,
  takeoffVectorLocalGroupsHook,
  takeoffVectorGroupCallsBound,
  type TakeoffVectorDecisionsHook,
} from "@/lib/takeoff/vectors/worker-server";

// Ways the classification of vector groups in the takeoff worker (TI-662,
// worker-server.ts; TI-704 v2) could overspend, retry or fail a job, written
// before the code. Decisions, the render and the extraction are fakes (no
// network, no child process); pages are fictional hand-built extractions.
// - without the hook (MERGEONE_TAKEOFF_VECTOR_GROUPS_AI off), a call is sent, or the
//   page record changes;
// - the caps are per page instead of per document and run: more than 10 calls
//   for one document of several pages, or a second document without its own
//   caps;
// - after the first failed or unavailable result, a later page or document of
//   the job still calls (a retry by another name), or a page is dropped instead
//   of keeping its keyword reading with its groups « à revoir »;
// - the token ceiling is per page instead of per job;
// - an error of the Decisions step fails the page or the job, or the job's own
//   check before a call (lease, active tenant) is swallowed instead of stopping
//   the job;
// - a class answered at a margin under 0.5 is classified or measured, or one
//   at 0.5 is not; the page record loses the source or the confidence of a
//   class; an item names a proposal among the groups it measures;
// - the rules' class needs a call, or is lost from the record; a « hors_liste »
//   proposal is lost; the page record lacks the rules version, the groups the
//   filter kept out by reason, or the groups the rules classed (TI-704);
// - without canvas, every later page draws again;
// - the page record holds the evidence or the images (only counts, tokens,
//   timings and the stop);
// - the hook is on without MERGEONE_TAKEOFF_VECTOR_GROUPS_AI, the vector reading,
//   Decisions configured, or a user to act for.
// - (TI-704 latency) the page's drawing still waits for its keyword reading
//   (its analysis no longer runs meanwhile), or starts while the extraction
//   child runs on a server (their memory adds up), or after it in a local job
//   (the creator's machine holds both); a drawing started after the job's
//   stop; one left running for a raster page, when the page has nothing to
//   ask, its reading fails or the job's own check fails.

const A3 = { width: 1190.55, height: 841.89 };
const OWNER = { userId: "user-fixture", tenantId: "tenant-fixture" };
const IMAGE: GroupImage = { mimeType: "image/jpeg", data: "AAAA", width: 10, height: 10, bytes: 3 };
const H = 8;
const hex = (value: number) => value.toString(16).padStart(2, "0");

function text(str: string, x: number, y: number): VectorText {
  return { str, x, y, width: str.length * 0.6 * H, height: H, angle: 0 };
}

/** « Echelle : 1/50 » and « Format A3 » in the cartouche: the page measures at 1/50 (status « format »). */
function cartouche(): VectorText[] {
  const x = A3.width - 370, y = A3.height - 80;
  const scaleLabel = text("Echelle :", x, y);
  const formatLabel = text("Format", x, y + 40);
  return [scaleLabel, text("1/50", x + scaleLabel.width + 4, y), formatLabel, text("A3", x + formatLabel.width + 4, y + 40)];
}

/**
 * `count` groups of distinct colours (none shares a colour, so nothing propagates), the first the longest; a raster
 * page when `raster`, with a drawing's labels and hatches over its picture when `drawn`; after them, when asked: a group on a layer hidden in the document's default configuration, `tiny`
 * groups 0.5 pt long, a 50 pt group on a visible layer FICTIF_EF (classified EF by keyword) and, with `sameColour`, a
 * stroke of that layer's colour outside it (the rules class it EF), `grey` grey groups (kept out by the filter).
 */
function page(number: number, count: number, options: { raster?: boolean; drawn?: boolean; scale?: boolean; hidden?: boolean; tiny?: number; keyword?: boolean;
  sameColour?: boolean; grey?: number } = {}): VectorPageExtraction {
  const groups: VectorGroupKey[] = [];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (let index = 0; index < count; index += 1) {
    groups.push({ layer: null, color: `#${hex(30 + (index % 200))}${hex(40 * Math.floor(index / 200))}ff`, width: 0.01 * (index + 1), dash: null });
    paths.push({ group: index, start: coordinates.length / 2, count: 2, closed: false });
    coordinates.push(100, 10 + 1.5 * index, 1000 - index, 10 + 1.5 * index);
  }
  const extra = (layer: string | null, length: number, total: number, y: number, color = "#00a0a0") => {
    for (let index = 0; index < total; index += 1) {
      paths.push({ group: groups.length, start: coordinates.length / 2, count: 2, closed: false });
      groups.push({ layer, color, width: 0.3 + 0.01 * index, dash: null });
      coordinates.push(100, y + 1.5 * index, 100 + length, y + 1.5 * index);
    }
  };
  extra("hidden-layer", 900, options.hidden ? 1 : 0, 700);
  extra(null, 0.5, options.tiny ?? 0, 760);
  extra("ef-layer", 50, options.keyword || options.sameColour ? 1 : 0, 800);
  extra(null, 400, options.sameColour ? 1 : 0, 820);
  extra(null, 400, options.grey ?? 0, 600, "#808080");
  if (options.drawn) {
    groups.push({ layer: null, color: "#606060", width: 0.3, dash: null });
    for (let index = 0; index < 1_600; index += 1) {
      const x = 185 + (index % 40) * 20, y = 135 + Math.floor(index / 40) * 14;
      paths.push({ group: groups.length - 1, start: coordinates.length / 2, count: 2, closed: false });
      coordinates.push(x, y, x + 3, y + 3);
    }
  }
  const labels = options.drawn ? Array.from({ length: 60 }, (_, index) => text(`Local ${index}`, 200 + (index % 10) * 80, 140 + Math.floor(index / 10) * 90)) : [];
  const layers = [...(options.hidden ? [{ id: "hidden-layer", name: "FICTIF_MASQUE", visible: false }] : []),
    ...(options.keyword || options.sameColour ? [{ id: "ef-layer", name: "FICTIF_EF", visible: true }] : [])];
  return {
    page: number, pages: 3, width: A3.width, height: A3.height, userUnit: 1, rotate: 0, layers, groups,
    texts: [...(options.scale ? cartouche() : []), ...labels], paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: options.raster ? 1 : 0, imageCoverage: options.raster ? 0.95 : 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

/** A group's answer: a value at a margin (its probability (1 + margin) / 2, the rest on another value). */
type Answer = { value: string; margin: number } | "missing";
type Status = OpenAiDecisionsResult["status"] | "throw";

/** A Decisions fake: `answer(alias)` per question, `status(call)` per call; every call recorded. */
function fakeDecide(answer: (alias: string) => Answer, status: (call: number) => Status = () => "available") {
  const seen: Array<{ names: string[]; images: number; context: unknown }> = [];
  const decide: GroupDecisionsDecide = async (input) => {
    const call = seen.length;
    seen.push({ names: input.questions.map((question) => question.name), images: input.images?.length ?? 0, context: input.context });
    const outcome = status(call);
    if (outcome === "throw") throw new Error("Fictional exception before sending.");
    const answers = input.questions.map((question) => {
      const given = outcome === "available" || outcome === "partial" ? answer(question.name) : "missing";
      if (given === "missing") return { name: question.name, type: "choice" as const, status: "missing" as const, value: null, confidence: null };
      const other = given.value === "fond" ? "symbole" : "fond";
      return { name: question.name, type: "choice" as const, status: "answered" as const, value: given.value, confidence: given.margin,
        probabilities: [{ value: given.value, probability: (1 + given.margin) / 2 }, { value: other, probability: (1 - given.margin) / 2 }] };
    });
    return {
      status: outcome, capability: { status: "available", model: "gpt-6-luna", billing: "separate_api", message: "" }, message: `Fictional ${outcome}.`,
      answers,
      provenance: { tenant_id: OWNER.tenantId, project_id: "takeoff-job:job-fixture", preparation_fingerprint: "f", request_fingerprint: "r",
        model: "gpt-6-luna", requested_at: "2026-11-04T10:00:00.000Z",
        usage: outcome === "failed" || outcome === "unavailable" ? null : { input_tokens: 900, output_tokens: 100, total_tokens: 1000 } },
    };
  };
  return { decide, seen };
}

/** A fake of the creator's plan: every group of a request at `classe`, 0.9 unless told; the requests it got. */
function localPlan(classe: string, probabilite = 0.9) {
  const requests: number[] = [];
  let reads = 0;
  const call: LocalGroupsCall = async ({ prompt }) => {
    const aliases = [...prompt.matchAll(/"groupe":"(groupe_\d+)"/g)].map((match) => match[1]);
    requests.push(aliases.length);
    return { data: { groupes: aliases.map((groupe) => ({ groupe, classe, probabilite })) }, totalTokens: 50 };
  };
  return { requests, read: async () => { reads += 1; return call; }, reads: () => reads };
}

/** A drawing session fake that counts its drawings, `override` in place of the default images. */
function fakeRender(override?: (plan: Omit<EvidenceImagePlan, "page">) => Promise<GroupEvidenceImages>) {
  const calls = { drawings: 0 };
  const render: GroupDecisionsRender = () => ({
    draw: async (plan) => {
      calls.drawings += 1;
      if (override) return override(plan);
      return { legends: plan.legends.map(() => IMAGE), groups: plan.groups.map(() => IMAGE), issue: null, dropped_images: 0,
        render_ms: { page: 30, legends: plan.legends.map(() => 5), groups: plan.groups.map(() => 7) }, duration_ms: 40 };
    },
    cancel: () => {},
  });
  return { render, calls };
}

/** A job of fictional original PDFs, each a list of pages; the extraction returns the page built for (file, page). */
function job(files: Array<Array<VectorPageExtraction>>) {
  const source: DownloadedTakeoffFile = {
    fileName: "Fictif fusionné.pdf", mimeType: "application/pdf", bytes: new ArrayBuffer(4),
    originalPdfSources: files.map((pages, index) => ({
      document: { kind: "plan_file" as const, plan_file_id: `plan-fixture-${index + 1}` },
      fileName: `Plan fictif ${index + 1} R+1 Z1.pdf`,
      bytes: Uint8Array.from([37, 80, 68, 70, index]).buffer,
      pages: pages.map((_, page) => page + 1),
    })),
  };
  const extract = async (bytes: Uint8Array, page: number) => files[bytes[4]][page - 1];
  return { source, extract };
}

function hook(decide: GroupDecisionsDecide, overrides: Partial<TakeoffVectorDecisionsHook> = {}): TakeoffVectorDecisionsHook {
  return { owner: OWNER, projectId: "takeoff-job:job-fixture", decide, render: fakeRender().render, ...overrides };
}

const read = (files: Array<Array<VectorPageExtraction>>, decisions?: TakeoffVectorDecisionsHook) => {
  const { source, extract } = job(files);
  return readTakeoffVectorPages(source, { extract, ...(decisions ? { decisions } : {}) });
};

describe("Decisions in the takeoff worker (worker-server.ts readTakeoffVectorPages)", () => {
  it("ne mesure pas les projections du même ouvrage avec le lecteur vectoriel", async () => {
    const { source, extract } = job([[page(1, 5), page(2, 5)]]);
    const hash = sha256Hex(new Uint8Array(source.originalPdfSources![0].bytes));
    const preparation = createEmptyTakeoffPreparation();
    preparation.sources = [takeoffPreparationSourceSchema.parse({
      kind: "plan", document_id: "plan-fixture-1", document_name: "Atelier.pdf", revision: null, source_version: "v1",
      pages: [1, 2], active: true, confirmed: true, content_hash: hash, drawing_view: { kind: "implantation" },
      view_scales: { sha256: hash, sheets: [{ page: 1, ...A3, reading: "combined", zones: [
        { bounds: { x0: 0, x1: 500, y0: 0, y1: 400 }, ratio: 25, include: false },
      ] }] },
    })];
    source.preparationSnapshot = { schema_version: 1, preparation_revision: 1, confirmed_at: new Date().toISOString(),
      confirmed_by: crypto.randomUUID(), preparation, readiness: evaluateTakeoffPreparation(preparation) };
    const spy = vi.fn(extract);
    await readTakeoffVectorPages(source, { extract: spy });
    expect(spy.mock.calls.map(([, number]) => number)).toEqual([2]);
  });

  it("skips network schematics and sections before extracting any geometry", async () => {
    const { source, extract } = job([[page(1, 5)], [page(1, 5)], [page(1, 5)]]);
    source.originalPdfSources![0].fileName = "Schéma de principe.pdf";
    source.originalPdfSources![1].fileName = "Coupe A-A.pdf";
    const spy = vi.fn(extract);
    await readTakeoffVectorPages(source, { extract: spy });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0][4]).toBe(2);
  });

  it("uses a finished one-page process before starting the server's drawing", async () => {
    const { source } = job([[page(1, 5), page(2, 5)]]);
    const { decide } = fakeDecide(() => ({ value: "autre", margin: 0.9 }));
    const perPage = vi.spyOn(vectorExtraction, "extractVectorPage").mockImplementation(async (_bytes, number) => page(number, 5));
    const rendered: number[] = [];
    const images = fakeRender();
    try {
      const reading = await readTakeoffVectorPages(source, { decisions: hook(decide, {
        render: (bytes, number, ...rest) => {
          expect(perPage).toHaveLastReturnedWith(expect.anything());
          rendered.push(number);
          return images.render(bytes, number, ...rest);
        },
      }) });
      expect(perPage.mock.calls.map(([, number]) => number)).toEqual([1, 2]);
      expect(rendered).toEqual([1, 2]);
      expect(reading.map(row => row.error)).toEqual([null, null]);
    } finally {
      perPage.mockRestore();
    }
  });

  it("uses the page geometry and printed scale once across classification and its resulting reading", async () => {
    const models = vi.spyOn(pageModel, "buildPageModel");
    const scales = vi.spyOn(pageScale, "readPageScale");
    try {
      const { decide } = fakeDecide(() => ({ value: "fond", margin: 0.9 }));
      const [classified] = await read([[page(1, 5, { scale: true })]], hook(decide));
      expect(classified.error).toBeNull();
      expect(classified.record?.groups.some(group => group.class === "fond")).toBe(true);
      expect(models).toHaveBeenCalledTimes(1);
      expect(scales).toHaveBeenCalledTimes(1);
    } finally {
      models.mockRestore();
      scales.mockRestore();
    }
  });

  it("replays each classification from the original votes, before the user's own choices", () => {
    const drawing = page(1, 5, { scale: true, hidden: true, keyword: true });
    const [first, second] = readVectorPage(drawing).groups;
    const options = { clock: () => 0, correspondenceSource: "user" as const,
      correspondences: new Map([[second.id, "texte" as const]]) };
    const prepared = prepareVectorPage(drawing, options);
    for (const choice of ["EF", "fond"] as const) {
      const decisions = new Map([first, second].map(g => [g.id, { class: choice, confidence: 0.98 }]));
      const replay = prepared.withDecisions(decisions);
      expect(replay).toEqual(readVectorPage(drawing, { ...options, decisions }));
      expect(replay.groups[0].class).toBe(choice);
      expect(replay.groups[1]).toMatchObject({ class: "texte", source: "user" });
    }
    expect(prepared.reading).toEqual(readVectorPage(drawing, options));
  });

  it("offers a drawing once, keeps scans out and preserves its outcome even if locating fails", async () => {
    const drawing = page(1, 3);
    const { source, extract } = job([[drawing, page(2, 1, { raster: true })]]);
    const onDrawing = vi.fn(() => { throw new Error("locator unavailable"); });
    const [first, second] = await readTakeoffVectorPages(source, { extract, onDrawing });
    expect(onDrawing).toHaveBeenCalledOnce();
    expect(onDrawing).toHaveBeenCalledWith(expect.any(Uint8Array), 1, expect.objectContaining({ extraction: drawing }));
    expect(first.error).toBeNull();
    expect(first.record?.groups).toHaveLength(3);
    expect(second.record?.mode).toBe("raster");
  });

  it("sends no call without the hook: the groups stay « à revoir » and the page record has no Decisions summary", async () => {
    const outcomes = await read([[page(1, 3)]]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].record?.decisions).toBeUndefined();
    expect(outcomes[0].record?.groups.every((group) => group.class === null && group.source === null)).toBe(true);
  });

  it("keeps omissions for the result warning alongside a completed vector reading", async () => {
    const { decide } = fakeDecide(() => ({ value: "autre", margin: 0.9 }));
    const partial = fakeRender(async (plan) => ({
      legends: plan.legends.map(() => IMAGE), groups: plan.groups.map(() => IMAGE), issue: null, dropped_images: 2,
      render_ms: { page: 30, legends: [], groups: [] }, duration_ms: 40,
    }));
    const [pageRead] = await read([[page(1, 5)]], hook(decide, { render: partial.render }));
    expect(pageRead.renderOmissions).toEqual({ dropped_images: 2 });
    expect(pageRead.record?.decisions?.stop).toBeNull();
  });

  it("tells in the result why a page was refused, and reads the pages after it", async () => {
    const { source, extract } = job([[page(1, 5), page(2, 5), page(3, 5)]]);
    source.originalPdfSources![0].fileName = "Plan fictif.pdf";
    const outcomes = await readTakeoffVectorPages(source, { extract: async (bytes, number) => {
      if (number === 1) throw new VectorExtractionError("incomplete", "La page 1 ne peut pas être lue en entier : une partie du dessin est coupée ou abîmée dans le fichier.");
      if (number === 2) throw new VectorExtractionError("timeout", "Extraction vectorielle de la page 2 interrompue après 15 s.");
      return extract(bytes, number);
    } });
    expect(outcomes.map(({ record }) => record !== null)).toEqual([false, false, true]);
    expect(vectorPageWarnings(outcomes)).toEqual([{ code: "PAGE_VECTEUR_REFUSEE", severity: "warning",
      message: "Plan fictif.pdf — La page 1 ne peut pas être lue en entier : une partie du dessin est coupée ou abîmée dans le fichier. Ses tracés ne sont pas mesurés : exportez de nouveau le plan ou mesurez cette page à la main." }]);
  });

  it("caps the calls per document across its pages; the next document has its own cap", async () => {
    // 150 candidates per page: 8 calls of 20, then only 2 are left for page 2.
    const { decide, seen } = fakeDecide(() => ({ value: "autre", margin: 0.9 }));
    const outcomes = await read([[page(1, 150), page(2, 150)], [page(1, 150)]], hook(decide));
    expect(TAKEOFF_VECTOR_DECISIONS_LIMITS.batchCalls).toBe(10);
    expect(seen).toHaveLength(10 + 8);
    expect(seen.every((call) => call.images === 0 && call.names.length <= 20)).toBe(true);
    expect(outcomes.map((outcome) => outcome.record?.decisions?.calls.batch)).toEqual([8, 2, 8]);
    expect(outcomes[1].record?.decisions).toMatchObject({ candidates: 150, eligible: 150, left_out: 110, stop: { reason: "call_limit" } });
    expect(outcomes[2].record?.decisions).toMatchObject({ candidates: 150, left_out: 0, stop: null });
  });

  it("stops every later call of the job at the first failed or unavailable result, without retry, and reads every page", async () => {
    for (const [status, reason] of [["failed", "call_failed"], ["unavailable", "decisions_unavailable"], ["throw", "exception"]] as const) {
      const { decide, seen } = fakeDecide(() => ({ value: "autre", margin: 0.9 }), (call) => (call === 0 ? "available" : status));
      // 40 candidates: 2 calls, the first alone, the second fails. The later pages still take the rules' classes (TI-704).
      const outcomes = await read([[page(1, 40), page(2, 5, { sameColour: true })], [page(1, 5)]], hook(decide));
      expect(seen).toHaveLength(2);
      expect(outcomes.map((outcome) => outcome.error)).toEqual([null, null, null]);
      expect(outcomes[0].record?.decisions).toMatchObject({ calls: { batch: 2, dedicated: 0, failed: 1 }, total_tokens: 1000,
        stop: { reason, from_earlier_page: false } });
      expect(outcomes[1].record?.decisions).toMatchObject({ calls: { batch: 0, dedicated: 0, failed: 0 }, candidates: 6, ruled: { same_colour: 1 },
        stop: { reason, from_earlier_page: true } });
      expect(outcomes[1].record?.groups.filter((group) => group.class !== null)).toEqual([expect.objectContaining({ class: "EF", source: "rule" }),
        expect.objectContaining({ class: "EF", source: "keyword" })]);
      expect(outcomes[2].record?.decisions).toMatchObject({ calls: { batch: 0, dedicated: 0, failed: 0 }, candidates: 5, stop: { reason, from_earlier_page: true } });
      expect(outcomes[2].record?.groups.every((group) => group.class === null)).toBe(true);
    }
  });

  it("holds one token ceiling for the whole job", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "autre", margin: 0.9 }));
    // A reserve of 30 000 tokens per call and 1 000 spent per call: the third call of the job would pass 31 500, on whichever document.
    expect(GROUP_DECISIONS_CALL_ESTIMATE_TOKENS).toBe(30_000);
    const outcomes = await read([[page(1, 40)], [page(1, 40)]], hook(decide, { maxTokens: 31_500 }));
    expect(seen).toHaveLength(2);
    expect(outcomes[0].record?.decisions).toMatchObject({ calls: { batch: 2 }, total_tokens: 2000, stop: null });
    expect(outcomes[1].record?.decisions).toMatchObject({ calls: { batch: 0 }, stop: { reason: "budget_reached", from_earlier_page: false } });
  });

  it("never fails the page nor the job for an error of the Decisions step, and stops calling", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "autre", margin: 0.9 }));
    // A malformed drawing result throws inside the classification.
    const broken = fakeRender(async () => ({ issue: null }) as unknown as GroupEvidenceImages);
    const outcomes = await read([[page(1, 5), page(2, 5)]], hook(decide, { render: broken.render }));
    expect(seen).toHaveLength(0);
    expect(outcomes.map((outcome) => outcome.error)).toEqual([null, null]);
    expect(outcomes[0].record?.decisions).toMatchObject({ stop: { reason: "exception", from_earlier_page: false } });
    expect(outcomes[1].record?.decisions).toMatchObject({ stop: { reason: "exception", from_earlier_page: true } });
    expect(broken.calls.drawings).toBe(1);
  });

  it("lets the job's own check before a call (lease, active tenant) stop the job", async () => {
    const { decide } = fakeDecide(() => ({ value: "autre", margin: 0.9 }));
    let checks = 0;
    const beforeCall = async () => {
      checks += 1;
      if (checks === 2) throw new Error("Fictional lost lease.");
    };
    await expect(read([[page(1, 80)]], hook(decide, { beforeCall }))).rejects.toThrow("Fictional lost lease.");
  });

  it("measures a class answered at a margin of 0.5 and keeps one at 0.49 as a proposal, with their source and confidence", async () => {
    const { decide } = fakeDecide((alias) => (alias === "groupe_01" ? { value: "EU", margin: 0.5 } : { value: "EU", margin: 0.49 }));
    // Account for the request itself independently of scheduling on a busy runner.
    let now = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
    const [outcome] = await read([[page(1, 2, { scale: true, grey: 2 })]], hook(input => {
      now += 17;
      return decide(input);
    }, { beforeCall: async () => { now += 11; } })).finally(() => clock.mockRestore());
    expect(now).toBe(28);
    const record = VectorPageRecordSchema.parse(outcome.record);
    expect(record.scale).toMatchObject({ status: "format", denominator: 50 });
    const [first, second] = record.groups;
    expect(first).toMatchObject({ class: "EU", source: "decisions", confidence: 0.5 });
    expect(second).toMatchObject({ class: "EU", source: "decisions", confidence: 0.49 });
    // Only the first group is measured: 900 pt at 1/50.
    const network = outcome.items.filter((item) => item.geometry.kind === "network");
    expect(network).toHaveLength(1);
    // The item names the groups it measures: never the proposal under the margin.
    expect(network[0].geometry).toMatchObject({ network: "EU", groups: [first.id] });
    expect(network[0].geometry.length_m).toBeCloseTo((900 * 25.4 / 72) * 50 / 1000, 2);
    expect(record.decisions).toEqual({ prompt_version: "takeoff-vector-groups-v4", rules_version: 6, filtered: { grey: 2 },
      ruled: { same_colour: 0, band: 0, propagated: 0 }, candidates: 2, eligible: 2, left_out: 0, dedicated_left_out: 0, answered: 2,
      calls: { batch: 1, dedicated: 0, failed: 0 }, total_tokens: 1000, latency_ms: 17, stop: null });
    // The proposal under the margin and the two grey groups stay « à revoir ».
    expect(record.to_review).toBe(3);
    expect(JSON.stringify(record)).not.toContain("AAAA");
  });

  it("classes by the rules without a call, and keeps a « hors_liste » proposal in the page record", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "hors_liste", margin: 0.8 }));
    const [outcome] = await read([[page(1, 1, { sameColour: true })]], hook(decide));
    const record = VectorPageRecordSchema.parse(outcome.record);
    expect(seen).toHaveLength(1);
    expect(seen[0].names).toEqual(["groupe_01"]);
    expect(record.groups.find((group) => group.source === "rule")).toMatchObject({ class: "EF", confidence: null, colors: ["#00a0a0"] });
    expect(record.groups.find((group) => group.proposal)).toMatchObject({ class: null, source: null, proposal: "canalisation hors nomenclature" });
    expect(record.decisions).toMatchObject({ ruled: { same_colour: 1, band: 0, propagated: 0 }, answered: 0 });
  });

  it("counts the groups à revoir on the whole page: past the 400 it keeps, never a hidden layer nor a group under 0.1 % (review of the PR)", async () => {
    const [outcome] = await read([[page(1, 450, { hidden: true, tiny: 3 })]]);
    expect(outcome.record?.groups).toHaveLength(400);
    expect(outcome.record?.groups_total).toBe(454);
    expect(outcome.record?.to_review).toBe(450);
  });

  it("keeps the classified groups among the 400 a page record holds, before longer unclassified ones (review of the PR)", async () => {
    // 450 groups longer than the EF one: by length alone, the group of the measured EF item would not be kept.
    const [outcome] = await read([[page(1, 450, { scale: true, keyword: true })]]);
    const measured = outcome.items.find((item) => item.geometry.network === "EF");
    expect(measured?.geometry.groups).toEqual(["oc:ef-layer"]);
    expect(outcome.record?.groups).toHaveLength(400);
    expect(outcome.record?.groups.find((group) => group.id === "oc:ef-layer")).toMatchObject({ class: "EF", source: "keyword" });
  });

  // Lot 3: a plan's unit reads its share of the dossier's sixty vector pages, never more than a grouped analysis would.
  it("reads no more pages than the job's share of the dossier's vector pages", async () => {
    const { source, extract } = job([[page(1, 3), page(2, 3), page(3, 3)]]);
    const pagesRead = async (maxPages: number) => (await readTakeoffVectorPages(source, { extract, maxPages })).filter(({ record }) => record).length;
    expect([await pagesRead(2), await pagesRead(0), await pagesRead(500)]).toEqual([2, 0, 3]);
  });

  it("tells once per file the pages left unread past the job's share, and reads the first ones as before", async () => {
    const pages = (count: number) => Array.from({ length: count }, (_, index) => page(index + 1, 1));
    const { source, extract } = job([pages(62), pages(1), pages(3)]);
    ["Plan A.pdf", "Plan B.pdf", "Coupe A-A.pdf"].forEach((name, index) => { source.originalPdfSources![index].fileName = name; });
    const spy = vi.fn(extract);
    const outcomes = await readTakeoffVectorPages(source, { extract: spy });
    expect(spy.mock.calls.map(([bytes, number]) => [bytes[4], number])).toEqual(Array.from({ length: 60 }, (_, index) => [0, index + 1]));
    expect(outcomes.filter(({ record }) => record)).toHaveLength(60);
    // The section is a supporting view: no share would have read it, so nothing is said of it.
    expect(vectorPageWarnings(outcomes)).toEqual([
      { code: "PAGE_VECTEUR_NON_LUE", severity: "warning", message: "Plan A.pdf — Les tracés ne sont pas mesurés sur les pages 61 et 62 : "
        + "une analyse en mesure 60 pages au plus. Relancez l’analyse sur ces pages ou mesurez à la main." },
      { code: "PAGE_VECTEUR_NON_LUE", severity: "warning", message: "Plan B.pdf — Les tracés ne sont pas mesurés sur la page 1 : "
        + "une analyse en mesure 60 pages au plus. Relancez l’analyse sur cette page ou mesurez à la main." },
    ]);
    expect(vectorPageWarnings(await readTakeoffVectorPages(source, { extract, maxPages: 0 })).map(({ message }) => message.split(" : ")[0])).toEqual([
      "Plan A.pdf — Les tracés ne sont pas mesurés sur les pages 1 à 62", "Plan B.pdf — Les tracés ne sont pas mesurés sur la page 1"]);
  });

  it("says nothing of a reference plan's pages, nor of a file read whole", async () => {
    const { source, extract } = job([[page(1, 1), page(2, 1)], [page(1, 1)]]);
    const preparation = createEmptyTakeoffPreparation();
    preparation.sources = [takeoffPreparationSourceSchema.parse({ kind: "plan", document_id: "plan-fixture-1", document_name: "Référence.pdf",
      revision: null, source_version: "v1", pages: [], active: true, confirmed: true, content_hash: "a".repeat(64), plan_scope: "reference" })];
    source.preparationSnapshot = { schema_version: 1, preparation_revision: 1, confirmed_at: new Date().toISOString(),
      confirmed_by: crypto.randomUUID(), preparation, readiness: evaluateTakeoffPreparation(preparation) };
    expect(vectorPageWarnings(await readTakeoffVectorPages(source, { extract, maxPages: 1 }))).toEqual([]);
  });

  it("keeps the warning of unread pages short, however they are scattered and whatever the file's name", () => {
    const said = (unreadPages: number[], fileName = "Plan fictif.pdf") => vectorPageWarnings([{ document: { kind: "plan_file", plan_file_id: "plan-fixture-1" },
      fileName, page: unreadPages[0], record: null, items: [], error: null, unreadPages }])[0].message;
    expect(said([3, 61, 62, 63])).toContain("sur les pages 3 et 61 à 63 :");
    expect(said([2, 4, 6, 8, 10, 12, 14])).toContain("sur 7 pages :");
    const runs = Array.from({ length: 6 }, (_, run) => [101, 102, 103].map((number) => number + run * 10)).flat();
    expect(said(runs, "x".repeat(400)).length).toBeLessThanOrEqual(500);
  });

  it("reads a plan file's page with the pens members said of that plan page, as theirs, and no other page with them", async () => {
    const { source, extract } = job([[page(1, 3, { scale: true }), page(2, 3, { scale: true })], [page(1, 3, { scale: true })]]);
    const [first] = await readTakeoffVectorPages(source, { extract });
    const pen = first.record!.groups[0].id;
    const correspondences = new Map([["plan-fixture-1", new Map([[1, new Map([[pen, "EF" as const]])]])]]);
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const [said, otherPage, otherFile] = await readTakeoffVectorPages(source, { extract, correspondences, decisions: hook(decide) });
    // The member's network holds over the classification's answer, and the line says whose it is.
    expect(said.record!.groups.find((group) => group.id === pen)).toMatchObject({ class: "EF", source: "user" });
    expect(said.items.find((item) => item.geometry.network === "EF")?.doubts).toContain("CLASS_FROM_MEMBER");
    for (const outcome of [otherPage, otherFile]) {
      expect(outcome.record!.groups.find((group) => group.id === pen)?.source).not.toBe("user");
      expect(outcome.items.some((item) => item.doubts.includes("CLASS_FROM_MEMBER"))).toBe(false);
    }
    expect(seen.length).toBeGreaterThan(0);
  });

  it("keeps what a sheet asks as if nobody had answered, with the answers it was read with", async () => {
    const { source, extract } = job([[page(1, 3, { scale: true })]]);
    const [first] = await readTakeoffVectorPages(source, { extract });
    const asked = first.questions!.list.questions.map(({ ids }) => ids), pen = asked[0][0];
    expect(first.questions!.list.counted).toEqual({});
    expect(first.dismissed).toBeUndefined();
    const read = async (answer: "EF" | "autre", decisions?: TakeoffVectorDecisionsHook) => (await readTakeoffVectorPages(source, { extract, decisions,
      correspondences: new Map([["plan-fixture-1", new Map([[1, new Map([[pen, answer]])]])]]) }))[0];
    const [network, none] = [await read("EF"), await read("autre")];
    for (const outcome of [network, none]) expect(outcome.questions!.list.questions.map(({ ids }) => ids)).toEqual(asked);
    expect([network, none].map((outcome) => [outcome.questions!.list.counted, outcome.dismissed])).toEqual([[{ [pen]: "EF" }, undefined], [{ [pen]: "autre" }, 1]]);
    expect(none.record!.to_review).toBe(first.record!.to_review! - 1);
    // What the classification answers is no question any more, whatever the member said of another pen.
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const decided = await read("autre", hook(decide));
    expect(decided.questions!.list.questions.flatMap(({ ids }) => ids)).toEqual([pen]);
  });

  it.each(["EU EXISTANT", "EU BATIMENT EXISTANT"])("names the network of the layer %s, for its lines alone to wait: the rest of the sheet does not", async (existing) => {
    const y = [300, 400, 500], drawn: VectorPageExtraction = { ...page(1, 0, { scale: true }), layers: ["EF", "EU", existing].map((name, at) => ({ id: `L${at}`, name, visible: true })),
      groups: ["#0000ff", "#a05000", "#a05000"].map((color, at) => ({ layer: `L${at}`, color, width: 0.5, dash: null })),
      points: Float32Array.from(y.flatMap((at) => [100, at, 700, at])), paths: y.map((_, group) => ({ group, start: 2 * group, count: 2, closed: false })) };
    const { source, extract } = job([[drawn]]);
    const read = async (answer?: "EU" | "autre") => {
      const [{ marked, dismissed, record, items }] = await readTakeoffVectorPages(source, { extract, ...(answer && { correspondences: new Map([["plan-fixture-1", new Map([[1, new Map([["oc:L2", answer]])]])]]) }) });
      return { marked, dismissed, left: record!.to_review, lines: items.map(({ item }) => [item.designation, Math.round(item.quantity!)]) };
    };
    for (const answer of [undefined, "autre"] as const) expect(await read(answer)).toEqual({ marked: ["EU"], dismissed: undefined, left: 0, lines: [["EF", 11], ["EU", 11]] });
    expect(await read("EU")).toEqual({ marked: undefined, dismissed: undefined, left: 0, lines: [["EU", 21], ["EF", 11]] });
  });

  it.each([["leaves out", 700, undefined], ["measures", 500, ["EU"]]] as const)(
    "names the network of an existing layer from the views the preparation %s", async (_, y1, marked) => {
      const lines = [[100, 300, 700, 300], [100, 400, 700, 400], [100, y1, 700, y1], [100, 720, 700, 720]], drawn: VectorPageExtraction = { ...page(1, 0, { scale: true }),
        layers: ["EF", "EU", "EU EXISTANT"].map((name, at) => ({ id: `L${at}`, name, visible: true })), groups: ["#0000ff", "#a05000", "#a05000"].map((color, at) => ({ layer: `L${at}`, color, width: 0.5, dash: null })),
        points: Float32Array.from(lines.flat()), paths: lines.map((_line, at) => ({ group: Math.min(at, 2), start: 2 * at, count: 2, closed: false })) };
      const { source, extract } = job([[drawn]]), hash = sha256Hex(new Uint8Array(source.originalPdfSources![0].bytes)), preparation = createEmptyTakeoffPreparation();
      preparation.conventions.measurement_basis = "dimensioned";
      preparation.sources = [takeoffPreparationSourceSchema.parse({ kind: "plan", document_id: "plan-fixture-1", document_name: "Plan fictif R+1.pdf", revision: null, source_version: "v1",
        pages: [1], active: true, confirmed: true, content_hash: hash, drawing_view: { kind: "implantation" }, view_scales: { sha256: hash, sheets: [{ page: 1, ...A3, zones: [
          { ratio: 50, include: true, bounds: { x0: 0, x1: 1190, y0: 200, y1: 600 }, reference: { from: { x: 100, y: 300 }, to: { x: 700, y: 300 }, metres: 600 * 25.4 / 72 / 1000 * 50 } },
          { ratio: 20, include: false, bounds: { x0: 0, x1: 1190, y0: 650, y1: 780 } }] }] } })];
      source.preparationSnapshot = { schema_version: 1, preparation_revision: 1, confirmed_at: new Date().toISOString(), confirmed_by: crypto.randomUUID(), preparation, readiness: evaluateTakeoffPreparation(preparation) };
      const [outcome] = await readTakeoffVectorPages(source, { extract });
      expect(outcome.items.map(({ item }) => [item.designation, Math.round(item.quantity!)])).toEqual([["EF", 11], ["EU", 11]]);
      expect(outcome.marked).toEqual(marked);
    });

  it.each(["EXISTANT", "A DEMOLIR", "RESEAUX EXISTANTS", "PLAN|EXISTANT"])("holds back the whole sheet for the layer %s, which names no network", async (existing) => {
    const y = [300, 500], drawn: VectorPageExtraction = { ...page(1, 0, { scale: true }), layers: ["EF", existing].map((name, at) => ({ id: `L${at}`, name, visible: true })),
      groups: ["#0000ff", "#a05000"].map((color, at) => ({ layer: `L${at}`, color, width: 0.5, dash: null })),
      points: Float32Array.from(y.flatMap((at) => [100, at, 700, at])), paths: y.map((_, group) => ({ group, start: 2 * group, count: 2, closed: false })),
      texts: [...cartouche(), text("EF cuivre DN 40", 300, 296)] };
    const { source, extract } = job([[drawn]]);
    for (const answer of [undefined, "autre"] as const) {
      const outcomes = await readTakeoffVectorPages(source, { extract, ...(answer && { correspondences: new Map([["plan-fixture-1", new Map([[1, new Map([["oc:L1", answer]])]])]]) }) });
      // The scale is proven here: only the layer holds the line back, then the member's word on it, which nobody checked.
      Object.assign(outcomes[0].record!.scale, { status: "verified" });
      const { items: [line], choices } = buildTakeoffVectorPersistence(outcomes, [], { arrivalPolicy: true });
      expect(line).toMatchObject({ designation: "EF cuivre DN 40", metadata: { quantity_source: { exploitable: false }, arrival_evidence: false } });
      expect(choices).toEqual([]);
    }
  });

  // A colour the legend gives to two networks: 500 pt labelled ECS, 200 pt no label names, on a sheet at one scale or beyond
  // the only frame that has one. A member's word on these strokes moves no length towards the estimate: the ECS line was held
  // back before the answer, and still is.
  it.each([["a sheet at one scale", { at: 560, exploitable: true }], ["a frame that leaves them out", { at: 760, exploitable: false }]] as const)(
    "holds back the line of a network whose shared colour a member alone settled, on %s", async (_, { at, exploitable }) => {
      const red = [[70, 56, 110, 56], [70, 80, 110, 80], [100, 300, 600, 300], [100, at, 300, at]], blue = [[70, 104, 110, 104], ...Array.from({ length: 20 }, (_, row) => [100, 340 + 10 * row, 1100, 340 + 10 * row])];
      const extraction: VectorPageExtraction = { ...page(1, 0, { scale: true }), groups: [{ layer: null, color: "#ff0000", width: 0.5, dash: null }, { layer: null, color: "#0000ff", width: 0.5, dash: null }],
        points: Float32Array.from([...red, ...blue].flat()), paths: [...red, ...blue].map((_, path) => ({ group: path < red.length ? 0 : 1, start: 2 * path, count: 2, closed: false })),
        texts: [...cartouche(), text("ECS", 40, 60), text("CS", 40, 84), text("EF", 40, 108), text("ECS - PER DN 16", 300, 296)] };
      const { source, extract } = job([[extraction]]), pen = "c:#ff0000|w:0.5|d:", hash = sha256Hex(new Uint8Array(source.originalPdfSources![0].bytes));
      const preparation = createEmptyTakeoffPreparation();
      preparation.conventions.measurement_basis = "dimensioned";
      preparation.sources = [takeoffPreparationSourceSchema.parse({ kind: "plan", document_id: "plan-fixture-1", document_name: "Plan fictif R+1.pdf", revision: null, source_version: "v1",
        pages: [1], active: true, confirmed: true, content_hash: hash, drawing_view: { kind: "implantation" }, ...(exploitable ? { sheet_scales: { sha256: hash, pages: [{ page: 1, denominator: 50, basis: "confirmed" }] } }
          : { view_scales: { sha256: hash, sheets: [{ page: 1, ...A3, zones: [{ ratio: 50, include: true, bounds: { x0: 0, x1: 1190, y0: 200, y1: 600 },
            reference: { from: { x: 100, y: 300 }, to: { x: 600, y: 300 }, metres: 500 * 25.4 / 72 / 1000 * 50 } }] }] } }) })];
      source.preparationSnapshot = { schema_version: 1, preparation_revision: 1, confirmed_at: new Date().toISOString(), confirmed_by: crypto.randomUUID(), preparation, readiness: evaluateTakeoffPreparation(preparation) };
      const line = async (answer?: "ECS" | "CS" | "EF" | "autre") => {
        const outcomes = await readTakeoffVectorPages(source, { extract, ...(answer && { correspondences: new Map([["plan-fixture-1", new Map([[1, new Map([[pen, answer]])]])]]) }) });
        const { items, geometries } = buildTakeoffVectorPersistence(outcomes, [], { arrivalPolicy: true });
        const held = (network: string, dn: number | null) => {
          const at = geometries.findIndex(({ geometry }) => geometry.kind === "network" && geometry.network === network && geometry.dn === dn);
          const { quantity_source, arrival_evidence } = items[at].metadata as { quantity_source: { exploitable: boolean }; arrival_evidence: boolean };
          return { exploitable: quantity_source.exploitable, arrival: arrival_evidence };
        };
        // The other networks of the sheet are read whole.
        if (answer !== "EF") expect(held("EF", null).exploitable).toBe(true);
        return held("ECS", 16);
      };
      expect(await line()).toEqual({ exploitable, arrival: false });
      for (const answer of ["ECS", "CS", "EF", "autre"] as const) expect([answer, await line(answer)]).toEqual([answer, { exploitable, arrival: false }]);
    });

  // One pen no keyword names, beside a pipe its layer names, on a sheet at a confirmed scale: nothing else holds the pipe's line.
  // Way it fails: a model says the pen is no pipe, nothing is left to review, and the line is taken with nobody having looked.
  describe("a pen said to be no pipe", () => {
    const pen = "c:#1e00ff|w:0.01|d:";
    /** The same sheet with 40 pt of the pen beside 300 lines of the pipe: under a thousandth of its strokes. */
    const little = (): VectorPageExtraction => {
      const drawn = page(1, 1, { keyword: true }), lines = Array.from({ length: 300 }, (_, line) => [100, 60 + 2 * line, 1100, 60 + 2 * line]);
      return { ...drawn, paths: [drawn.paths[0], ...lines.map((_, line) => ({ ...drawn.paths[1], start: 2 * line + 2 }))], points: Float32Array.from([100, 700, 140, 700, ...lines.flat()]) };
    };
    /** With a long line of a layer that says it is there already. */
    const beside = (drawn: VectorPageExtraction, name: string): VectorPageExtraction => ({ ...drawn, layers: [...drawn.layers, { id: "there", name, visible: true }],
      groups: [...drawn.groups, { layer: "there", color: "#a05000", width: 0.5, dash: null }], paths: [...drawn.paths, { group: drawn.groups.length, start: drawn.points.length / 2, count: 2, closed: false }],
      points: Float32Array.from([...drawn.points, 100, 780, 1100, 780]) });
    const sheetRead = async (answer: { member?: "EU" | "autre"; decisions?: TakeoffVectorDecisionsHook; small?: true; there?: { layer: string; member?: "autre" } }) => {
      const drawn = answer.small ? little() : page(1, 1, { keyword: true }), said = [...(answer.member ? [[pen, answer.member] as const] : []), ...(answer.there?.member ? [["oc:there", answer.there.member] as const] : [])];
      const { source, extract } = job([[answer.there ? beside(drawn, answer.there.layer) : drawn]]), hash = sha256Hex(new Uint8Array(source.originalPdfSources![0].bytes));
      const preparation = createEmptyTakeoffPreparation();
      preparation.conventions.measurement_basis = "dimensioned";
      preparation.sources = [takeoffPreparationSourceSchema.parse({ kind: "plan", document_id: "plan-fixture-1", document_name: "Plan fictif R+1.pdf", revision: null, source_version: "v1",
        pages: [1], active: true, confirmed: true, content_hash: hash, drawing_view: { kind: "implantation" }, sheet_scales: { sha256: hash, pages: [{ page: 1, denominator: 50, basis: "confirmed" }] } })];
      source.preparationSnapshot = { schema_version: 1, preparation_revision: 1, confirmed_at: new Date().toISOString(), confirmed_by: crypto.randomUUID(), preparation, readiness: evaluateTakeoffPreparation(preparation) };
      const outcomes = await readTakeoffVectorPages(source, { extract, decisions: answer.decisions,
        ...(said.length > 0 && { correspondences: new Map([["plan-fixture-1", new Map([[1, new Map(said)]])]]) }) });
      const { items, geometries } = buildTakeoffVectorPersistence(outcomes, []), at = geometries.findIndex(({ geometry }) => geometry.kind === "network" && geometry.network === "EF");
      return { left: outcomes[0].record!.to_review, taken: (items[at].metadata as { quantity_source: { exploitable: boolean } }).quantity_source.exploitable };
    };
    const decided = (value: string, margin = 0.9) => hook(fakeDecide(() => ({ value, margin })).decide);
    const local = (classe: string, probabilite?: number) => hook(fakeDecide(() => "missing").decide, { local: { call: localPlan(classe, probabilite).read } });

    it("holds the lines of its sheet when a member says so, and not when they name its network", async () => {
      expect(await sheetRead({})).toEqual({ left: 1, taken: false });
      expect(await sheetRead({ member: "autre" })).toEqual({ left: 0, taken: false });
      expect(await sheetRead({ member: "EU" })).toEqual({ left: 0, taken: true });
    });

    it.each([["the classification", decided], ["the creator's plan", local]] as const)("holds them alike when %s says so", async (_, model) => {
      for (const answer of ["symbole", "gaine", "fond", "cadre_texte"]) expect([answer, await sheetRead({ decisions: model(answer) })]).toEqual([answer, { left: 0, taken: false }]);
      expect(await sheetRead({ decisions: model("EU") })).toEqual({ left: 0, taken: true });
      // Not sure enough, it is no answer: the pen stays to review. A member who names the pen's network has looked at it.
      expect(await sheetRead({ decisions: model("symbole", 0.3) })).toEqual({ left: 1, taken: false });
      expect(await sheetRead({ member: "EU", decisions: model("symbole") })).toEqual({ left: 0, taken: true });
    });

    // Way it fails: the honest answer about some arrows or a fire wall takes back the lengths of a sheet nothing held.
    it("holds nothing when so little is drawn with it that the sheet did not wait for an answer", async () => {
      expect(await sheetRead({ small: true })).toEqual({ left: 0, taken: true });
      expect(await sheetRead({ small: true, member: "autre" })).toEqual({ left: 0, taken: true });
    });

    // Way it fails: « Ne pas compter » said of what the plan already says is there counts as a pen nobody proves, and holds the sheet.
    it("holds no more of the sheet for a layer there already, answered or not, than the lines of its own network", async () => {
      for (const member of [undefined, "autre"] as const) {
        expect(await sheetRead({ small: true, member: "autre", there: { layer: "EU EXISTANT", member } })).toEqual({ left: 0, taken: true });
        expect(await sheetRead({ small: true, member: "autre", there: { layer: "EF EXISTANT", member } })).toEqual({ left: 0, taken: false });
        // The pen drawn enough still does.
        expect(await sheetRead({ member: "autre", there: { layer: "EU EXISTANT", member } })).toEqual({ left: 0, taken: false });
      }
    });
  });

  it("keeps the reading of a page whose questions could not be sorted, and asks nothing of an upload or a scan", async () => {
    const { source, extract } = job([[page(1, 3, { scale: true })]]), errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = vi.spyOn(questionSheets, "readQuestions").mockImplementation(() => { throw new Error("unsorted"); });
    const [outcome] = await readTakeoffVectorPages(source, { extract, correspondences: new Map([["plan-fixture-1", new Map([[1, new Map([["c:#1e00ff|w:0.01|d:", "autre"]])]])]]) });
    expect(outcome.record).not.toBeNull();
    expect(outcome.questions).toBeUndefined();
    // What a member alone closed is still told: the lengths of the page wait for a person whatever became of its questions.
    expect(outcome.dismissed).toBe(1);
    expect(errors).toHaveBeenCalledWith("takeoff.vector.questions_failed", expect.objectContaining({ page: 1, message: "unsorted" }));
    failing.mockRestore();
    errors.mockRestore();
    const uploaded = { ...source, originalPdfSources: source.originalPdfSources!.map((original) => ({ ...original, document: { kind: "job_upload" as const, job_id: "job-fixture" } })) };
    expect((await readTakeoffVectorPages(uploaded, { extract }))[0].questions).toBeUndefined();
    const scan = job([[page(1, 5, { raster: true })]]);
    expect((await readTakeoffVectorPages(scan.source, { extract: scan.extract }))[0].questions).toBeUndefined();
  });

  it("asks nothing for a raster page", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const [outcome] = await read([[page(1, 5, { raster: true })]], hook(decide));
    expect(seen).toHaveLength(0);
    expect(outcome.record?.mode).toBe("raster");
    expect(outcome.record?.decisions).toBeUndefined();
  });

  it("asks about the groups of a drawing stroked over a full-page picture, its image drawn", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const drawings = fakeRender();
    const [outcome] = await read([[page(1, 5, { raster: true, drawn: true })]], hook(decide, { render: drawings.render }));
    expect(outcome.record?.mode).toBe("colours");
    expect(seen.map(({ names }) => names.length)).toEqual([5]);
    expect(drawings.calls).toEqual({ drawings: 1 });
    expect(outcome.record?.groups.filter((group) => group.class === "EU")).toHaveLength(5);
  });

  it("stops drawing for the job without canvas", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const noCanvas = fakeRender(async (plan) => ({ legends: plan.legends.map(() => null), groups: plan.groups.map(() => null), issue: "canvas_unavailable",
      dropped_images: 0, render_ms: { page: null, legends: [], groups: [] }, duration_ms: 1 }));
    const outcomes = await read([[page(1, 5), page(2, 5)], [page(1, 5)]], hook(decide, { render: noCanvas.render }));
    expect(seen).toHaveLength(0);
    expect(noCanvas.calls).toEqual({ drawings: 1 });
    expect(outcomes.map((outcome) => outcome.record?.decisions?.stop?.reason)).toEqual(["canvas_unavailable", "canvas_unavailable", "canvas_unavailable"]);
  });
});

describe("the page's drawing in the worker (TI-704 latency)", () => {
  /**
   * A drawing fake that logs when it starts and counts the sessions started, drawn to their end and cancelled before
   * it (a cancel after the end, or a second one, changes nothing, as for a real session).
   */
  function loggedRender(log: string[]) {
    const sessions = { started: 0, drawn: 0, cancelled: 0 };
    const render: GroupDecisionsRender = (_bytes, number) => {
      log.push(`render p${number}`);
      sessions.started += 1;
      let ended = false;
      return {
        draw: async (plan) => {
          if (!ended) sessions.drawn += 1;
          ended = true;
          return { legends: plan.legends.map(() => IMAGE), groups: plan.groups.map(() => IMAGE), issue: null, dropped_images: 0,
            render_ms: { page: 1, legends: plan.legends.map(() => 1), groups: plan.groups.map(() => 1) }, duration_ms: 1 };
        },
        cancel: () => {
          if (!ended) sessions.cancelled += 1;
          ended = true;
        },
      };
    };
    return { render, sessions };
  }

  /** Logs « reading pN » the first time the keyword reading reads the page's texts. */
  function watched(extraction: VectorPageExtraction, log: string[]) {
    const { texts } = extraction;
    let seen = false;
    Object.defineProperty(extraction, "texts", { get: () => {
      if (!seen) log.push(`reading p${extraction.page}`);
      seen = true;
      return texts;
    } });
    return extraction;
  }

  /** The job's pages, extracted in a fake child that logs its start and its end. */
  function loggedJob(pages: VectorPageExtraction[], log: string[]) {
    const { source } = job([pages]);
    const extract = async (_bytes: Uint8Array, number: number) => {
      log.push(`extract p${number}`);
      await new Promise((resolve) => setImmediate(resolve));
      log.push(`extracted p${number}`);
      return pages[number - 1];
    };
    return { source, extract };
  }

  it("starts a page's drawing once its extraction has ended and before its reading, and ends every drawing it starts", async () => {
    const log: string[] = [];
    const { render, sessions } = loggedRender(log);
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const { source, extract } = loggedJob([watched(page(1, 3), log), page(2, 3, { raster: true }), watched(page(3, 0, { grey: 2 }), log)], log);
    await readTakeoffVectorPages(source, { extract, decisions: hook(decide, { render }) });
    // The analysis of the page runs while it is read, never beside the extraction child.
    expect(log.filter((line) => line.endsWith("p1"))).toEqual(["extract p1", "extracted p1", "render p1", "reading p1"]);
    expect(seen).toHaveLength(1);
    // A raster page draws nothing; a page that has nothing to ask cancels its drawing.
    expect(log).not.toContain("render p2");
    expect(sessions).toEqual({ started: 2, drawn: 1, cancelled: 1 });
  });

  it("lets the drawing have the PDF before the reading holds the event loop (review of TI-704)", async () => {
    const log: string[] = [];
    const { render: logged } = loggedRender(log);
    // The PDF reaches the child only while this loop runs: `ready` once it has.
    const render: GroupDecisionsRender = (bytes, number) => ({ ...logged(bytes, number),
      ready: new Promise<void>((resolve) => setImmediate(() => { log.push(`ready p${number}`); resolve(); })) });
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const { source, extract } = loggedJob([watched(page(1, 3), log)], log);
    await readTakeoffVectorPages(source, { extract, decisions: hook(decide, { render }) });
    expect(log).toEqual(["extract p1", "extracted p1", "render p1", "ready p1", "reading p1"]);
  });

  it("cancels the drawing of a page whose reading fails, and starts none after the job's stop", async () => {
    const log: string[] = [];
    const { render, sessions } = loggedRender(log);
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }), (call) => (call === 0 ? "failed" : "available"));
    const broken = { ...page(1, 3), texts: null as unknown as VectorText[] };
    const { source, extract } = loggedJob([broken, page(2, 3), page(3, 3)], log);
    const outcomes = await readTakeoffVectorPages(source, { extract, decisions: hook(decide, { render }) });
    expect(outcomes.map((outcome) => outcome.error === null)).toEqual([false, true, true]);
    expect(outcomes[1].record?.decisions?.stop).toMatchObject({ reason: "call_failed" });
    // Page 1 cancelled, page 2 drawn and stopped the job's calls, page 3 draws nothing.
    expect(log.filter((line) => line.startsWith("render"))).toEqual(["render p1", "render p2"]);
    expect(sessions).toEqual({ started: 2, drawn: 1, cancelled: 1 });
  });

  it("starts a local job's drawing with its extraction (the creator's machine holds both), and cancels a raster page's", async () => {
    const log: string[] = [];
    const { render, sessions } = loggedRender(log);
    const call: LocalGroupsCall = async ({ prompt }) => ({ totalTokens: 10,
      data: { groupes: [...prompt.matchAll(/"groupe":"(groupe_\d+)"/g)].map((match) => ({ groupe: match[1], classe: "EU", probabilite: 0.9 })) } });
    // The third page is a drawing stroked over a picture: its image is kept.
    const { source, extract } = loggedJob([page(1, 3), page(2, 3, { raster: true }), page(3, 3, { raster: true, drawn: true })], log);
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    await readTakeoffVectorPages(source, { extract, decisions: hook(decide, { render, local: { call: async () => call } }) });
    expect(seen).toHaveLength(0);
    expect(log).toEqual([1, 2, 3].flatMap((number) => [`render p${number}`, `extract p${number}`, `extracted p${number}`]));
    expect(sessions).toEqual({ started: 3, drawn: 2, cancelled: 1 });
  });

  it("cancels a local job's drawing when the job's own check fails before the plan is read", async () => {
    const log: string[] = [];
    const { render, sessions } = loggedRender(log);
    const lost = new Error("Fictional lost lease.");
    const { source, extract } = loggedJob([page(1, 3)], log);
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    await expect(readTakeoffVectorPages(source, { extract, decisions: hook(decide, { render, beforeCall: async () => { throw lost; },
      local: { call: async () => { throw new Error("never read"); } } }) })).rejects.toBe(lost);
    expect(sessions).toEqual({ started: 1, drawn: 0, cancelled: 1 });
  });
});

// TI-704 option B, written before the code: a local ChatGPT job sends its groups to Decisions (a server key and its
// spending) instead of its creator's plan; the plan is read again for every page; a plan that cannot start (a model
// the account lacks) loses the rules' classes too, or fails the job; the record says « Decisions ».
describe("a local ChatGPT job's groups (worker-server.ts, TI-704 option B)", () => {
  it("reads the groups with the creator's plan, 8 per request, the plan read once for the job, never Decisions", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const plan = localPlan("EU");
    const outcomes = await read([[page(1, 10, { scale: true }), page(2, 3)]], hook(decide, { local: { call: plan.read } }));
    expect(seen).toHaveLength(0);
    expect([plan.requests, plan.reads()]).toEqual([[8, 2, 3], 1]);
    const record = VectorPageRecordSchema.parse(outcomes[0].record);
    expect(record.groups.filter((group) => group.source === "chatgpt")).toHaveLength(10);
    expect(record.groups[0]).toMatchObject({ class: "EU", source: "chatgpt", confidence: 0.9 });
    expect(record.decisions).toMatchObject({ prompt_version: "takeoff-vector-groups-v4-local", calls: { batch: 2, failed: 0 }, answered: 10, total_tokens: 100 });
    expect(outcomes[0].items.some((item) => item.geometry.network === "EU")).toBe(true);
  });

  it("keeps the rules' classes when the plan cannot start, stops the job's plan, and never fails a page", async () => {
    const { decide, seen } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const missing = hook(decide, { local: { call: async () => { throw new LocalGroupsStop("local_model_unavailable", "Modèle absent."); } } });
    const outcomes = await read([[page(1, 1, { sameColour: true }), page(2, 2, { sameColour: true })]], missing);
    expect(seen).toHaveLength(0);
    expect(outcomes.map((outcome) => outcome.error)).toEqual([null, null]);
    expect(outcomes[0].record?.groups.find((group) => group.source === "rule")).toMatchObject({ class: "EF" });
    expect(outcomes[0].record?.decisions).toMatchObject({ prompt_version: "takeoff-vector-groups-v4-local",
      stop: { reason: "local_model_unavailable", message: "Le forfait ChatGPT ne propose pas le modèle mesuré : les groupes suivent les règles ou restent à revoir.",
        from_earlier_page: false } });
    // A later page takes the same fallback (the rules alone), never Decisions.
    expect(outcomes[1].record?.groups.find((group) => group.source === "rule")).toMatchObject({ class: "EF" });
    expect(outcomes[1].record?.decisions).toMatchObject({ prompt_version: "takeoff-vector-groups-v4-local", calls: { batch: 0 },
      stop: { reason: "local_model_unavailable", from_earlier_page: true } });
  });

  it("gives a document the plan's own allowance of requests, not Decisions' 10 calls, and names its plan when it is reached", async () => {
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const plan = localPlan("fond");
    // 3 pages of 30 candidates: 12 requests of the plan, none left out (Decisions' cap would have cut the third page).
    const outcomes = await read([[page(1, 30), page(2, 30), page(3, 30)]], hook(decide, { local: { call: plan.read } }));
    expect(plan.requests).toEqual([8, 8, 8, 6, 8, 8, 8, 6, 8, 8, 8, 6]);
    expect(outcomes.map((outcome) => outcome.record?.decisions?.stop ?? null)).toEqual([null, null, null]);
    // One document past its allowance (20 requests, then 20 of the 25 its second page asks): the remaining groups follow
    // the rules, the review names the plan.
    const heavy = localPlan("fond");
    const capped = await read([[page(1, 160), page(2, 200)]], hook(decide, { local: { call: heavy.read } }));
    expect([TAKEOFF_VECTOR_LOCAL_LIMITS.requestsPerDocument, heavy.requests.length]).toEqual([40, 40]);
    expect(capped[0].record?.decisions?.stop).toBeNull();
    expect(capped[1].record?.decisions).toMatchObject({ left_out: 40, stop: { reason: "call_limit", message: "Le plafond de demandes ChatGPT est atteint (25 par page, 40 par document) : les groupes restants suivent les règles ou restent à revoir." } });
  });

  it("checks the creator's membership before each plan request: a creator removed from the tenant stops the job, no image sent", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_VECTORS", "1");
    vi.stubEnv("MERGEONE_TAKEOFF_VECTOR_GROUPS_AI", "1");
    vi.stubEnv("NODE_ENV", "development");
    const plan = localPlan("EU");
    const checks: string[] = [];
    let member = true;
    const provider = {
      selection: { profileId: "profile-fixture", model: "fixture-profile-model", reasoningEffort: null },
      assertOwnerActive: async () => {
        checks.push("membership");
        if (!member) throw Object.assign(new Error("Le créateur du métré n’a plus d’accès actif au tenant."), { code: "FORBIDDEN" });
      },
    };
    const built = takeoffVectorLocalGroupsHook({ jobId: "job-fixture", tenantId: OWNER.tenantId, userId: OWNER.userId, provider,
      beforeCall: async () => { checks.push("job"); } })!;
    await read([[page(1, 10)]], { ...built, render: fakeRender().render, local: { ...built.local, call: plan.read } });
    // Once before the plan is first read (its credential and listing), then before each of its 2 requests.
    expect([plan.requests, checks]).toEqual([[8, 2], ["membership", "job", "membership", "job", "membership", "job"]]);
    member = false;
    const later = localPlan("EU");
    await expect(read([[page(1, 10)]], { ...built, render: fakeRender().render, local: { ...built.local, call: later.read } }))
      .rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(later.requests).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("checks the creator's membership and the job before the plan is first read: a creator removed never has their token used", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_VECTORS", "1");
    vi.stubEnv("MERGEONE_TAKEOFF_VECTOR_GROUPS_AI", "1");
    vi.stubEnv("NODE_ENV", "development");
    const selection = { profileId: "profile-fixture", model: "fixture-profile-model", reasoningEffort: null };
    const steps: string[] = [];
    let member = true;
    vi.mocked(getLocalChatGptCredential).mockImplementation(async () => {
      steps.push("credential");
      return { accessToken: "fixture-token", ...selection } as never;
    });
    vi.mocked(assertLocalChatGptOverride).mockImplementation(async () => {
      steps.push("listing");
      return Object.freeze({ model: "gpt-6.3-astra", reasoningEffort: "low" as const });
    });
    vi.mocked(callLocalChatGptStructured).mockImplementation(async (_owner, options) => {
      steps.push("request");
      const aliases = [...String(options.prompt).matchAll(/"groupe":"(groupe_\d+)"/g)].map((match) => match[1]);
      const data = { groupes: aliases.map((groupe) => ({ groupe, classe: "EU", probabilite: 0.9 })) };
      return { data, tokenCount: 40, rawText: JSON.stringify(data), schemaError: null } as never;
    });
    const provider = {
      selection,
      assertOwnerActive: async () => {
        steps.push("membership");
        if (!member) throw Object.assign(new Error("Le créateur du métré n’a plus d’accès actif au tenant."), { code: "FORBIDDEN" });
      },
    };
    const built = takeoffVectorLocalGroupsHook({ jobId: "job-fixture", tenantId: OWNER.tenantId, userId: OWNER.userId, provider,
      beforeCall: async () => { steps.push("job"); } })!;
    const outcomes = await read([[page(1, 3)]], { ...built, render: fakeRender().render });
    expect(steps.slice(0, 4)).toEqual(["membership", "job", "credential", "listing"]);
    expect(steps.filter((step) => step === "request")).toHaveLength(1);
    expect(outcomes[0].record?.groups.filter((group) => group.source === "chatgpt")).toHaveLength(3);
    steps.length = 0;
    member = false;
    await expect(read([[page(1, 3)]], { ...built, render: fakeRender().render })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(steps).toEqual(["membership"]);
    vi.unstubAllEnvs();
  });

  it("stops the job when a plan request's usage cannot be recorded, never reading the page by the rules instead", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_VECTORS", "1");
    vi.stubEnv("MERGEONE_TAKEOFF_VECTOR_GROUPS_AI", "1");
    vi.stubEnv("NODE_ENV", "development");
    const selection = { profileId: "profile-fixture", model: "fixture-profile-model", reasoningEffort: null };
    vi.mocked(getLocalChatGptCredential).mockResolvedValue({ accessToken: "fixture-token", ...selection } as never);
    vi.mocked(assertLocalChatGptOverride).mockResolvedValue(Object.freeze({ model: "gpt-6.3-astra", reasoningEffort: "low" as const }));
    const unrecorded = new TakeoffError({ code: TakeoffErrorCode.TAKEOFF_USAGE_UNRECORDED, retryable: false,
      message: "La consommation d’un appel n’a pas pu être enregistrée." });
    vi.mocked(callLocalChatGptStructured).mockRejectedValue(unrecorded);
    const provider = { selection, assertOwnerActive: async () => undefined };
    const built = takeoffVectorLocalGroupsHook({ jobId: "job-fixture", tenantId: OWNER.tenantId, userId: OWNER.userId, provider })!;
    await expect(read([[page(1, 3), page(2, 3)]], { ...built, render: fakeRender().render })).rejects.toBe(unrecorded);
    expect(callLocalChatGptStructured).toHaveBeenCalledTimes(1);
    vi.unstubAllEnvs();
  });

  it("takes a building line for registration only from a class the plan's model gives at its accepted probability", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_RULES", "1");
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    const wall = (probabilite: number) => {
      const call: LocalGroupsCall = async ({ prompt }) => {
        const aliases = [...prompt.matchAll(/"groupe":"(groupe_\d+)"/g)].map((match) => match[1]);
        return { data: { groupes: aliases.map((groupe) => ({ groupe, classe: "fond", probabilite })) }, totalTokens: 10 };
      };
      return hook(decide, { local: { call: async () => call } });
    };
    // Groups of saturated colours (never a building colour): only an accepted « fond » makes them building lines.
    const [unsure] = await read([[page(1, 3, { scale: true })]], wall(0.3));
    expect(unsure.record?.groups.filter((group) => group.class === "fond")).toHaveLength(3);
    expect(unsure.anchors?.lines).toEqual([]);
    const [sure] = await read([[page(1, 3, { scale: true })]], wall(0.9));
    expect(sure.anchors?.lines.length).toBeGreaterThan(0);
    vi.unstubAllEnvs();
  });

  it("logs the plan's requests and tokens for the job, never a Decisions budget", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const { decide } = fakeDecide(() => ({ value: "EU", margin: 0.9 }));
    await read([[page(1, 10)]], hook(decide, { local: { call: localPlan("EU").read } }));
    expect(info).toHaveBeenCalledWith("takeoff.vector.decisions", { job_id: null, tenant_id: null, provider: "chatgpt_local", calls: 2, total_tokens: 100,
      max_tokens: null, stop: null });
    info.mockRestore();
  });
});

describe("the worker's local plan opt-in (takeoffVectorLocalGroupsHook)", () => {
  afterEach(() => vi.unstubAllEnvs());
  const on = { MERGEONE_TAKEOFF_VECTORS: "1", MERGEONE_TAKEOFF_VECTOR_GROUPS_AI: "1" };
  const selection = { profileId: "profile-fixture", model: "fixture-profile-model", reasoningEffort: null };
  const job = { jobId: "job-fixture", tenantId: "tenant-fixture", userId: "user-fixture", provider: { selection, assertOwnerActive: async () => {} } };

  it("uses the job’s shared API balance for vector groups", async () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
    for (const [name, value] of Object.entries(on)) vi.stubEnv(name, value);
    const callApiVectorGroup = vi.fn().mockResolvedValue({
      data: { groupes: [{ groupe: "G01", classe: "EU", probabilite: 0.9 }] }, tokenCount: 42,
    });
    const access = takeoffVectorLocalGroupsHook({ ...job, provider: { ...job.provider, callApiVectorGroup } });
    const run = await access!.local!.call!();
    await expect(run({ prompt: "Classe G01", images: [] })).resolves.toMatchObject({
      data: { groupes: [{ groupe: "G01", classe: "EU", probabilite: 0.9 }] }, totalTokens: 42,
    });
    expect(callApiVectorGroup).toHaveBeenCalledOnce();
  });

  it("is on wherever the local plan is (development since #293, or the explicit opt-in), for the job's creator and pinned profile; never in production", () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("OPENAI_DECISIONS_API_KEY", "");
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "");
    for (const [name, value] of Object.entries(on)) vi.stubEnv(name, value);
    vi.stubEnv("NODE_ENV", "development");
    expect(takeoffVectorLocalGroupsHook(job)).toMatchObject({ owner: { tenantId: "tenant-fixture", userId: "user-fixture" }, local: { selection } });
    expect(takeoffVectorLocalGroupsHook({ ...job, userId: null })).toBeUndefined();
    for (const name of Object.keys(on)) {
      vi.stubEnv(name, name === "MERGEONE_TAKEOFF_VECTORS" ? "0" : "");
      expect(takeoffVectorLocalGroupsHook(job), name).toBeUndefined();
      vi.stubEnv(name, on[name as keyof typeof on]);
    }
    // Outside development, only the explicit opt-in turns the plan on; a production build never.
    vi.stubEnv("NODE_ENV", "test");
    expect(takeoffVectorLocalGroupsHook(job)).toBeUndefined();
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
    expect(takeoffVectorLocalGroupsHook(job)).toMatchObject({ local: { selection } });
    vi.stubEnv("NODE_ENV", "production");
    expect(takeoffVectorLocalGroupsHook(job)).toBeUndefined();
  });

  it("follows its own opt-in, not the page triage's, and a recorded admission decides for its job", () => {
    vi.stubEnv("CI", "");
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
    vi.stubEnv("MERGEONE_TAKEOFF_VECTORS", "1");
    vi.stubEnv("MERGEONE_TAKEOFF_VECTOR_GROUPS_AI", "");
    vi.stubEnv("MERGEONE_TAKEOFF_DECISIONS", "1");
    expect(takeoffVectorLocalGroupsHook(job)).toBeUndefined();
    expect(takeoffVectorGroupCallsBound(2)).toBe(0);
    expect(takeoffVectorLocalGroupsHook({ ...job, paidClassifier: true })).toMatchObject({ local: { selection } });
    vi.stubEnv("MERGEONE_TAKEOFF_VECTOR_GROUPS_AI", "1");
    vi.stubEnv("MERGEONE_TAKEOFF_DECISIONS", "");
    expect(takeoffVectorLocalGroupsHook(job)).toMatchObject({ local: { selection } });
    expect(takeoffVectorGroupCallsBound(2)).toBeGreaterThan(0);
    expect(takeoffVectorLocalGroupsHook({ ...job, paidClassifier: false })).toBeUndefined();
  });
});

it("reads the confirmed metric sheet scale only for the matching document bytes and page",()=>{
  const prep=createEmptyTakeoffPreparation(),documentId=crypto.randomUUID(),hash="a".repeat(64);
  prep.conventions.measurement_basis="dimensioned";
  const source=takeoffPreparationSourceSchema.parse({kind:"plan",document_id:documentId,document_name:"RDC fictif.pdf",revision:null,source_version:"v1",pages:[2],active:true,confirmed:true,content_hash:hash,sheet_scales:{sha256:hash,pages:[{page:2,denominator:100,basis:"confirmed"}]}});
  prep.sources=[source];
  const snapshot:TakeoffPreparationSnapshot={schema_version:1,preparation_revision:1,confirmed_at:new Date().toISOString(),confirmed_by:crypto.randomUUID(),preparation:prep,readiness:evaluateTakeoffPreparation(prep)};
  expect(preparationCalibration(snapshot,documentId,2)).toMatchObject({denominator:100});
  expect(preparationCalibration(snapshot,documentId,1)).toBeNull();
  source.drawing_view = { kind: "implantation", scaleSheets: { sha256: hash, sheets: [{ page: 2, width: 500, height: 350, zones: [] }] } };
  expect(preparationCalibration(snapshot,documentId,2)).toBeNull();
  delete source.drawing_view;
  source.content_hash="b".repeat(64);
  expect(preparationCalibration(snapshot,documentId,2)).toBeNull();
});

// The reading against the list receives the same scale the vector reader measures a page with: a sheet's retained ratio,
// or the ratio of the preparation's reference line; none for a sheet the preparation retained no scale for.
it("gives the reading against the list each page's retained ratio, a reference line's included",async ()=>{
  const prep=createEmptyTakeoffPreparation(),documentId=crypto.randomUUID(),hash="c".repeat(64);
  prep.conventions.measurement_basis="calibrated";
  // 100 mm on the sheet for 5 m: 1/50.
  const sheet100mm=100/(25.4/72);
  prep.conventions.calibration={document_id:documentId,page:3,reference_length:5,reference_unit:"m",measured_span:100,measured_span_unit:"paper_mm",
    reference_line:{points:[{x:10,y:20},{x:10+sheet100mm,y:20}],source_sha256:hash}};
  prep.sources=[takeoffPreparationSourceSchema.parse({kind:"plan",document_id:documentId,document_name:"R+1 fictif.pdf",revision:null,source_version:"v1",
    pages:[1,2,3],active:true,confirmed:true,content_hash:hash,sheet_scales:{sha256:hash,pages:[{page:1,denominator:20,basis:"cartouche_format"},{page:2,denominator:50,basis:"confirmed"}]}})];
  const snapshot:TakeoffPreparationSnapshot={schema_version:1,preparation_revision:1,confirmed_at:new Date().toISOString(),confirmed_by:crypto.randomUUID(),preparation:prep,readiness:evaluateTakeoffPreparation(prep)};

  // Without the original file the printed scale cannot be checked.
  expect(await Promise.all([1,2,4].map(page=>preparationPageScale(snapshot,documentId,page)))).toEqual([null,50,null]);
  // Only the title block's own ratio is told from what a member confirmed: the views of the file may still deny it.
  expect([1,2,3].map(page=>preparationCalibration(snapshot,documentId,page)).map(kept=>kept!==null&&"printed" in kept)).toEqual([true,false,false]);
  expect(await preparationPageScale(snapshot,documentId,3)).toBeCloseTo(50,6);
  expect(await preparationPageScale(snapshot,"autre-document",2)).toBeNull();
  expect(await preparationPageScale(undefined,documentId,2)).toBeNull();
});
