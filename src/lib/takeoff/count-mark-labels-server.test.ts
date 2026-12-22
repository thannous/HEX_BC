import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { PDFDocument } from "pdf-lib";

import {
  collectLabelText, labelAnswersOf, labelLocateTrace, locateLabelGeneration, withLabelMarks, type CountMarkGenerationPayload,
} from "./count-mark-labels-server";
import type { Poste } from "./poste-list";
import type { TakeoffItemAnswer } from "./poste-publication-size";
import * as vectors from "./vectors/extraction";
import { buildPageModel } from "./vectors/page-model";
import type { VectorPageExtraction } from "./vectors/extraction";
import type { LabelMark } from "./count-mark-labels";

// A paid generation (the opted-in readers' marks) and the free labels of the same job, on a fictional 700 × 500 page.
const geometry = { version: 1 as const, view_box: [0, 0, 700, 500] as [number, number, number, number], rotation: 0 as const,
  user_unit: 1, width: 700, height: 500 };
const paid: CountMarkGenerationPayload = { pages: [{ page: 2, geometry }],
  marks: [{ page: 2, x: 0.5, y: 0.5, proposals: [{ item_id: "poste-wc", state: "proposed", method: "vector", source_key: "pin:vector:2:0:0" }] }] };
const label = (x: number, page = 2, item = "poste-wc"): LabelMark => ({ page, x, y: 0.5, proposals: [{ item_id: item, state: "proposed",
  method: "label_text", method_version: "1", source_key: `label:${page}:o1:${x}`, observation_ordinal: 1, raw_frame: "visible_page_points",
  raw_centre: [x * 700, 250], raw_box: [x * 700 - 5, 245, x * 700 + 5, 255], source_ref: "texte:WC" }] });

describe("label marks beside a paid generation", () => {
  it("joins a label on the same object as a paid mark of its item, keeps others apart, and leaves unframed pages out", () => {
    const merged = withLabelMarks(paid, [label(0.502), label(0.2), label(0.5, 7), label(0.501, 2, "poste-lavabo")]);
    expect(merged.pages).toEqual(paid.pages);
    const marks = merged.marks as Array<{ x: number; proposals: Array<{ method: string; item_id: string }> }>;
    expect(marks).toHaveLength(3);
    expect(marks[0].proposals.map((proposal) => proposal.method)).toEqual(["vector", "label_text"]);
    expect(marks.slice(1).map((mark) => [mark.x, mark.proposals[0].item_id])).toEqual([[0.2, "poste-wc"], [0.501, "poste-lavabo"]]);
    // The paid generation given is untouched.
    expect((paid.marks[0] as { proposals: unknown[] }).proposals).toHaveLength(1);
  });
});

describe("what a reading's job locates", () => {
  const observation = { page: 2, evidence: "Deux « WC » fictifs", method: "symbol_count" as const, confidence: 0.9, quantity: 2, unit: "u",
    measurement_basis: null, role: "contribution" as const, source: "model" as const, chunk_id: "f1-b1", vector_key: null, takeoff_item_id: null };
  const answer = (itemId: string): TakeoffItemAnswer => ({ item_id: itemId, outcome: "measured", reasons: [], searched_pages: [2],
    unreadable_pages: [], quantity: { value: 2, unit: "u" }, candidate: null, observations: [observation] });
  const poste = (id: string, expectedUnit: string | null) => ({ id, label: "WC (fictif)", expectedUnit }) as unknown as Poste;

  it("reads a poste counted in pieces by its sealed unit, never a poste without one", () => {
    expect(labelAnswersOf([answer("a"), answer("b")], [poste("a", "u"), poste("b", null)]).map(({ itemId }) => itemId)).toEqual(["a"]);
  });

  it("reuses only the cited drawing of the original PDF, once, within the text and time limits", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 400]);
    const bytes = await pdf.save();
    const sheet: VectorPageExtraction = {
      page: 1, pages: 1, width: 600, height: 400, userUnit: 1, rotate: 0,
      layers: [], groups: [], paths: [], points: new Float32Array(),
      texts: [{ str: "WC", x: 100, y: 100, width: 10, height: 8, angle: 0 }],
      counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
      timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
    };
    const extract = vi.fn(async () => sheet);
    const observations = [{ page: 1, ordinal: 1, evidence: "« WC »", confidence: 0.9 }];
    const input = { bytes, deadline: 60_000, clock: () => 0, extract,
      answers: [{ itemId: "a", label: "WC", quantity: 1, observations }] };
    const expected = await locateLabelGeneration(input);
    expect(expected.generation?.marks).toHaveLength(1);
    const saved = collectLabelText(bytes, new Set([1]));
    const model = buildPageModel(sheet);
    const clock = vi.spyOn(performance, "now").mockReturnValueOnce(5).mockReturnValue(35);
    try {
      saved.observe(bytes.subarray(), 1, model);
    } finally {
      clock.mockRestore();
    }
    extract.mockClear();
    // Of the 2,010 ms left, the text and its exclusions already took 30.
    expect((await locateLabelGeneration({ ...input, deadline: 2_010, vectorText: saved })).unread).toEqual([1]);
    expect(await locateLabelGeneration({ ...input, vectorText: saved })).toEqual(expected);
    expect(extract).not.toHaveBeenCalled();
    expect(await locateLabelGeneration({ ...input, vectorText: saved })).toEqual(expected);
    expect(extract).toHaveBeenCalledOnce();

    const cases: Array<[Uint8Array, number[], Partial<VectorPageExtraction>]> = [
      [bytes.slice(), [1], {}], [bytes.subarray(1), [1], {}], [bytes.subarray(0, -1), [1], {}],
      [bytes, [2], {}], [bytes, [1], { page: 2 }], [bytes, [1], { width: 500 }],
      [bytes, [1], { layers: [{ id: "x", name: "Calque", visible: false }] }],
      [bytes, [1], { counts: { ...sheet.counts, images: 1, imageCoverage: 1 } }],
      [bytes, [1], { texts: [{ ...sheet.texts[0], str: "x".repeat(1_000_001) }] }],
      [bytes, [1], { texts: Array(32_001).fill(sheet.texts[0]) }],
    ];
    for (const [source, pages, change] of cases) {
      const vectorText = collectLabelText(source, new Set(pages));
      vectorText.observe(source, 1, buildPageModel({ ...sheet, ...change }));
      extract.mockClear();
      expect(await locateLabelGeneration({ ...input, vectorText })).toEqual(expected);
      expect(extract).toHaveBeenCalledOnce();
    }
  });

  it("reuses a reader only on two small pages, closes after a dense sheet and frees it before OCR", async () => {
    const pdf = await PDFDocument.create();
    for (let index = 0; index < 4; index++) pdf.addPage([600, 400]);
    const bytes = await pdf.save();
    const events: string[] = [];
    let opened = 0;
    const spy = vi.spyOn(vectors, "createVectorDocumentReader").mockImplementation(() => {
      const id = ++opened;
      return {
        read: async (page: number): Promise<VectorPageExtraction> => {
          events.push(`read ${id}:${page}`);
          return { page, pages: 4, width: 600, height: 400, userUnit: 1, rotate: 0,
            layers: [], groups: [], paths: [], points: new Float32Array(), texts: [],
            counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
            timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
            memory: { max_rss_kb: (page === 3 ? 256 : 80) * 1024, heap_used_mb: 20 } };
        },
        close: async () => { events.push(`close ${id}`); },
      };
    });
    try {
      const observations = [1, 2, 3, 4].map((page) => ({ page, ordinal: page, evidence: "« WC »", confidence: 0.9 }));
      const result = await locateLabelGeneration({
        bytes, deadline: 60_000, clock: () => 0,
        answers: [{ itemId: "a", label: "WC", quantity: 4, observations }],
        readImages: async (_, page) => {
          events.push(`ocr ${page}`);
          return { texts: [], complete: true, failure: null };
        },
      });
      expect(events).toEqual(["read 1:1", "read 1:2", "close 1", "read 2:3", "close 2", "read 3:4", "close 3",
        "ocr 1", "ocr 2", "ocr 3", "ocr 4"]);
      expect(result.unread).toEqual([]);
      expect(result.generation).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("waits for a failed reader to close before giving the next page its remaining time", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 400]);
    pdf.addPage([600, 400]);
    const bytes = await pdf.save();
    const pages: number[] = [];
    let now = 0;
    const spy = vi.spyOn(vectors, "createVectorDocumentReader").mockImplementation(() => ({
      read: async (page) => {
        pages.push(page);
        now = 7_990;
        throw new Error("Page illisible");
      },
      close: async () => {
        await new Promise(resolve => setImmediate(resolve));
        now += 30;
      },
    }));
    try {
      const observations = [1, 2].map(page => ({ page, ordinal: page, evidence: "« WC »", confidence: 0.9 }));
      const result = await locateLabelGeneration({
        bytes, deadline: 10_000, clock: () => now,
        answers: [{ itemId: "a", label: "WC", quantity: 2, observations }],
      });
      expect(pages).toEqual([1]);
      expect(result.unread).toEqual([1, 2]);
    } finally {
      spy.mockRestore();
    }
  });

  it("starts no page once its deadline is near, gives each extraction what is left, and says the pages it did not read", async () => {
    const document = await PDFDocument.create();
    for (let index = 0; index < 3; index += 1) document.addPage([600, 400]);
    const bytes = await document.save();
    let now = 0;
    const timeouts: number[] = [];
    const extract = async (_bytes: Uint8Array, page: number, options: { timeoutMs: number }): Promise<VectorPageExtraction> => {
      timeouts.push(options.timeoutMs);
      now += 9_000;
      return { page, pages: 3, width: 600, height: 400, userUnit: 1, rotate: 0, layers: [], groups: [], paths: [], points: new Float32Array(),
        texts: [{ str: "WC", x: 100, y: 100, width: 10, height: 8, angle: 0 }],
        counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
        timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 } };
    };
    const observations = [1, 2, 3].map((page, index) => ({ ordinal: index + 1, page, evidence: "« WC »", confidence: 0.9 }));
    const result = await locateLabelGeneration({ bytes, answers: [{ itemId: "a", label: "WC", quantity: 3, observations }], deadline: 10_000,
      clock: () => now, extract });
    expect(timeouts).toEqual([10_000]);
    expect(result.unread).toEqual([2, 3]);
    expect(result.generation?.pages.map(({ page }) => page)).toEqual([1]);
  });

  it("reads the text of every page first, then the images where a cited term is missing, once per page and PDF", async () => {
    const document = await PDFDocument.create();
    for (let index = 0; index < 2; index += 1) document.addPage([600, 400]);
    const bytes = await document.save();
    const extract = async (_bytes: Uint8Array, page: number): Promise<VectorPageExtraction> => ({ page, pages: 2, width: 600, height: 400,
      userUnit: 1, rotate: 0, layers: [], groups: [], paths: [], points: new Float32Array(),
      texts: [{ str: "WC", x: 100, y: 100, width: 10, height: 8, angle: 0 }],
      counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
      timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 } });
    const asked: Array<[number, number]> = [];
    let now = 0;
    const timed = async (bytes: Uint8Array, page: number) => {
      now += 5_000;
      return extract(bytes, page);
    };
    // Each page's images are read in part: the reading was cut.
    const readImages = async (_bytes: Uint8Array, page: number, options: { timeoutMs?: number } = {}) => {
      asked.push([page, options.timeoutMs ?? 0]);
      return { texts: [{ text: { str: "LAVABO", x: 300, y: 300, width: 36, height: 10, angle: 0 }, confidence: 0.7 }], complete: false,
        failure: "read: deadline" };
    };
    const answers = [{ itemId: "a", label: "Lavabo (fictif)", quantity: 3, observations: [
      { ordinal: 1, page: 1, evidence: "« WC »", confidence: 0.9 },
      { ordinal: 2, page: 1, evidence: "« LAVABO »", confidence: 0.9 },
      { ordinal: 3, page: 2, evidence: "« LAVABO »", confidence: 0.9 }] }];
    const ocrCache = new Map();
    const first = await locateLabelGeneration({ bytes, answers, deadline: 30_000, clock: () => now, extract: timed, readImages, ocrCache });
    // Both texts were read before any image, which then had the time left.
    expect(asked).toEqual([[1, 20_000], [2, 20_000]]);
    // Page 1 is located by its text: its images read in part do not make it unread. Page 2 has only what its images gave.
    expect(first.unread).toEqual([2]);
    // The trace says which pages' images were not all read, and why, with what was located.
    expect(labelLocateTrace(answers, first)).toEqual({ answers: 1, answersLocated: 1, answersNotLocated: 0, observations: 3,
      observationsLocated: 3, marks: 3, unreadPages: [2],
      ocrIncomplete: [{ page: 1, reason: "read: deadline" }, { page: 2, reason: "read: deadline" }], failure: null });
    const methods = first.generation?.marks.flatMap((mark) => mark.proposals.map((proposal) => [proposal.observation_ordinal, proposal.method,
      proposal.confidence]));
    expect(methods).toEqual([[1, "label_text", 0.9], [2, "label_ocr", 0.7], [3, "label_ocr", 0.7]]);
    // A second call of the same job reads no image again.
    await locateLabelGeneration({ bytes, answers, deadline: 60_000, clock: () => 0, extract, readImages, ocrCache });
    expect(asked).toHaveLength(2);
    // A page whose cited terms are all in its text reads no image.
    await locateLabelGeneration({ bytes, answers: [{ ...answers[0], observations: answers[0].observations.slice(0, 1) }], deadline: 60_000,
      clock: () => 0, extract, readImages });
    expect(asked).toHaveLength(2);
  });

  // Fictional pages of 600 × 400 points, each with its text runs and the share of it images cover.
  const pdfOf = async (pages: number) => {
    const document = await PDFDocument.create();
    for (let index = 0; index < pages; index += 1) document.addPage([600, 400]);
    return document.save();
  };
  const pageWith = (texts: VectorPageExtraction["texts"], imageCoverage = 0) => async (_bytes: Uint8Array, page: number):
    Promise<VectorPageExtraction> => ({ page, pages: 2, width: 600, height: 400, userUnit: 1, rotate: 0, layers: [], groups: [], paths: [],
    points: new Float32Array(), texts,
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: imageCoverage ? 1 : 0, imageCoverage },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 } });
  const run = (str: string, x: number, y: number) => ({ str, x, y, width: 6 * str.length, height: 8, angle: 0 });

  it("reads the images of no page covered by images, its drawing's text read alone", async () => {
    const drawing = Array.from({ length: 60 }, (_, index) => run(`P${index}`, 110 + (index % 12) * 32, 80 + Math.floor(index / 12) * 55));
    const readImages = vi.fn(async () => ({ texts: [], complete: true, failure: null }));
    const result = await locateLabelGeneration({ bytes: await pdfOf(1), deadline: 60_000, clock: () => 0, readImages,
      extract: pageWith([...drawing, run("WC", 200, 120)], 1),
      answers: [{ itemId: "a", label: "WC (fictif)", quantity: 2, observations: [{ ordinal: 1, page: 1, evidence: "« WC » et « LM »", confidence: 0.9 }] }] });
    expect(readImages).not.toHaveBeenCalled();
    expect(result.generation?.marks).toHaveLength(1);
  });

  it("lets the fallback terms of an answer add no more places over all its pages than its counted quantity", async () => {
    // Three plain « WC » on each page, an observation quoting nothing on each: a quantity of 2 (with its surplus of 2) takes
    // page 1's three, and page 2's three would pass it.
    const answers = [{ itemId: "a", label: "WC suspendu (fictif)", quantity: 2, observations: [
      { ordinal: 1, page: 1, evidence: "Deux appareils fictifs", confidence: 0.9 },
      { ordinal: 2, page: 2, evidence: "Deux autres appareils fictifs", confidence: 0.9 }] }];
    const result = await locateLabelGeneration({ bytes: await pdfOf(2), answers, deadline: 60_000, clock: () => 0,
      extract: pageWith([run("WC", 100, 100), run("WC", 400, 300), run("WC", 250, 200)]),
      readImages: async () => ({ texts: [], complete: true, failure: null }) });
    expect(result.generation?.marks.map((mark) => mark.page)).toEqual([1, 1, 1]);
    expect(result.located.get("a")).toEqual(new Set([1]));
  });

  it("traces an answer not located and a locate that failed, with counts only", () => {
    const answers = [{ itemId: "a", label: "WC (fictif)", quantity: 1, observations: [{ ordinal: 1, page: 1, evidence: "« WC »", confidence: 0.9 }] },
      { itemId: "b", label: "Lavabo (fictif)", quantity: 2, observations: [{ ordinal: 1, page: 1, evidence: "« LAVABO »", confidence: 0.9 },
        { ordinal: 2, page: 1, evidence: "« LM »", confidence: 0.9 }] }];
    const outcome = { generation: { pages: [], marks: [label(0.2, 1, "a")] }, located: new Map([["a", new Set([1])]]), unread: [],
      ocrIncomplete: [], schematics: new Map() };
    expect(labelLocateTrace(answers, outcome)).toMatchObject({ answers: 2, answersLocated: 1, answersNotLocated: 1, observations: 3,
      observationsLocated: 1, marks: 1 });
    expect(labelLocateTrace(answers, null, "extraction stopped")).toMatchObject({ answersLocated: 0, answersNotLocated: 2, marks: 0,
      failure: "extraction stopped" });
  });
});
