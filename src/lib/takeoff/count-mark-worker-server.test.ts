import { PDFDocument, degrees } from "pdf-lib";
import { expect, it, vi } from "vitest";

import { countMarkPageFrames } from "./count-mark-geometry-server";
import { blockReadingWarning, prepareCountMarkReading, produceCountMarkGeneration } from "./count-mark-worker-server";
import { TakeoffError, TakeoffErrorCode } from "./errors";
import type { Poste } from "./poste-list";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/pdf/page-render-server", () => ({
  renderPdfPages: async () => ({
    pages: [{ image: { data: "ZmljdGlvbg==", mimeType: "image/jpeg" }, droppedImages: 0 }],
  }),
}));
const page = vi.hoisted(() => ({ extraction: { paths: [], texts: [] } as Record<string, unknown> }));
vi.mock("./vectors/extraction", async (original) => ({
  ...(await original<typeof import("./vectors/extraction")>()),
  extractVectorPage: async () => page.extraction,
}));
// The legend's exclusion is the label locator's own (tested there): here every place of the page is kept.
vi.mock("./count-mark-labels", async (original) => ({
  ...(await original<typeof import("./count-mark-labels")>()),
  labelKeep: () => () => true,
}));

const item = { id: "fixture", label: "Vanne DN 20", qualifiers: {}, referenceQuantity: 98241 } as Poste;

it("uses original rotated crop geometry and refuses a changed schedule before a call", async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 900]);
  page.setCropBox(30, 50, 390, 750);
  page.setRotation(degrees(90));
  const bytes = await pdf.save();
  const frames = await countMarkPageFrames(bytes, [1]);
  expect(frames[0].geometry).toMatchObject({ width: 750, height: 390, rotation: 90, view_box: [30, 50, 420, 800] });
  const schedule = { pages: [{ page: 1, width_points: 750 }], other_calls: 2, tile_calls: 6, total_calls: 8 };
  const input = {
    jobId: "job",
    snapshot: { remeasure_count_marks: schedule, remeasure_item: item.id, remeasure_count_mark_frames: frames,
      remeasure_count_mark_execution: { pdf_calls: 2, classifier_calls: 0,
        chunking: { thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, maxPdfPages: 200 } } },
    bytes,
    items: [item],
    planFileId: "sheet",
    pages: [1],
    pdfCalls: 2, classifierCalls: 0,
    remainingTokens: 1_000_000,
  };
  expect(await prepareCountMarkReading({ ...input, snapshot: {} })).toBeNull();
  await expect(prepareCountMarkReading({ ...input, pdfCalls: 3 })).rejects.toThrow();
  // Eight calls at the ledger's estimate of 30,000 tokens: the plan's remaining token budget refuses them. A job paid by a
  // personal key has no token budget (infinite), and its confirmed calls are prepared.
  await expect(prepareCountMarkReading({ ...input, remainingTokens: 239_999 })).rejects.toMatchObject({
    code: TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED, message: expect.stringContaining("Le budget restant ne permet plus") });
  await expect(prepareCountMarkReading({ ...input, remainingTokens: Number.POSITIVE_INFINITY })).resolves.toMatchObject({ jobId: "job" });
  for (const frame of [
    { ...frames[0].geometry, height: 391 },
    { ...frames[0].geometry, rotation: 270 },
    { ...frames[0].geometry, view_box: [31, 50, 421, 800] },
    { ...frames[0].geometry, user_unit: 2 },
  ]) {
    await expect(prepareCountMarkReading({ ...input, snapshot: { ...input.snapshot,
      remeasure_count_mark_frames: [{ page: 1, geometry: frame }] } })).rejects.toThrow();
  }
  const prepared = await prepareCountMarkReading(input);
  const call = vi.fn(async (request) => {
    expect(request.prompt).not.toContain("98241");
    if (request.takeoffTile.ordinal === 2)
      throw new TakeoffError({ code: TakeoffErrorCode.AI_SCHEMA, message: "invalide", details: { paidUsage: 17 } });
    if (request.takeoffTile.ordinal === 3)
      throw new TakeoffError({
        code: TakeoffErrorCode.TAKEOFF_USAGE_UNRECORDED,
        message: "inconnue",
        details: { tileAttempted: true },
      });
    return {
      data: { status: "complete", pins: [{ dn: 20, x0: 0.2, x1: 0.3, y0: 0.4, y1: 0.5 }] },
      tokenUsage: { totalTokens: 11, inputTokens: 7, outputTokens: 4, reasoningTokens: 0 },
      costCents: 0,
    };
  });
  const result = await produceCountMarkGeneration(prepared!, call as never, "fixture-model");
  expect(call.mock.calls.map(([r]) => r.takeoffTile)).toEqual([1, 2, 3].map((ordinal) => ({ page: 1, ordinal })));
  expect(result.coverage).toEqual([
    {
      page: 1,
      vector_state: "no_layer",
      tiles: ["read", "failed", "unknown", "not_read", "not_read", "not_read"],
      limited: false,
    },
  ]);
  expect(result.generation.marks).toHaveLength(1);
  expect(result.usage.totalTokens).toBe(28);
  const frozen = vi.fn(async () => {
    throw new TakeoffError({
      code: TakeoffErrorCode.TAKEOFF_USAGE_UNRECORDED,
      message: "Une lecture antérieure a une consommation inconnue.",
    });
  });
  const partial = await produceCountMarkGeneration(prepared!, frozen, "fixture-model");
  expect(frozen).toHaveBeenCalledTimes(1);
  expect(partial.calls).toBe(0);
  expect(partial.coverage[0].tiles).toEqual(Array(6).fill("not_read"));
});

it("refuses a second PDF read before spending even when forty classifier calls remain", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([700, 500]);
  pdf.addPage([700, 500]);
  const bytes = await pdf.save();
  const pages = [1, 2];
  const frames = await countMarkPageFrames(bytes, pages);
  const snapshot = {
    remeasure_item: item.id, remeasure_count_mark_frames: frames,
    remeasure_count_marks: { pages: pages.map((page) => ({ page, width_points: 700 })), tile_calls: 8, other_calls: 41, total_calls: 49 },
    remeasure_count_mark_execution: { pdf_calls: 1, classifier_calls: 40,
      chunking: { thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, maxPdfPages: 200 } },
  };
  const run = { jobId: "job", snapshot, bytes, items: [item], planFileId: "sheet", pages, remainingTokens: 3_000_000 };
  await expect(prepareCountMarkReading({ ...run, pdfCalls: 2, classifierCalls: 0 }))
    .rejects.toMatchObject({ code: TakeoffErrorCode.TAKEOFF_PREPARATION_SOURCE_CHANGED });
  await expect(prepareCountMarkReading({ ...run, pdfCalls: 1, classifierCalls: 40 })).resolves.toBeTruthy();
});

it("reads one image per sanitary block of a cited schematic's type, in the sealed slots, and the grid without a block", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([1500, 1000]);
  const bytes = await pdf.save();
  const frames = await countMarkPageFrames(bytes, [1]);
  const snapshot = {
    remeasure_item: item.id, remeasure_count_mark_frames: frames,
    remeasure_count_marks: { pages: [{ page: 1, width_points: 1500 }], tile_calls: 6, other_calls: 1, total_calls: 7 },
    remeasure_count_mark_execution: { pdf_calls: 1, classifier_calls: 0,
      chunking: { thresholdPages: 15, chunkSizePages: 10, overlapPages: 2, maxPdfPages: 200 } },
  };
  const prepared = await prepareCountMarkReading({ jobId: "job", snapshot, bytes, items: [item], planFileId: "sheet", pages: [1],
    pdfCalls: 1, classifierCalls: 0, remainingTokens: Number.POSITIVE_INFINITY });
  const text = (str: string, x: number, y: number) => ({ str, x, y, width: 60, height: 10, angle: 0 });
  page.extraction = { width: 1500, height: 1000, paths: [], layers: [], groups: [],
    texts: [text("TYPE: H", 270, 305), text("TYPE: H", 1170, 705), text("TYPE: M", 700, 505), text("TYPE: H", 1270, 105)] };
  type Request = { prompt: string; takeoffTile: { page: number; ordinal: number } };
  const call = vi.fn<(request: Request) => Promise<unknown>>(async () => ({
    data: { status: "complete", pins: [{ dn: null, x0: 0.45, x1: 0.55, y0: 0.45, y1: 0.55 }] },
    tokenUsage: { totalTokens: 5, inputTokens: 3, outputTokens: 2, reasoningTokens: 0 },
    costCents: 0,
  }));
  // The schematic « TYPE: H » (at its own place, where a caption « TYPE: H » is left out) carries the cited labels of
  // observation 2; the plan has two blocks H (and one M, not cited).
  const blocks = new Map([[1, { schematics: [{ x0: 1200, y0: 50, x1: 1450, y1: 200 }], targets: new Map([["H", 2]]) }]]);
  const result = await produceCountMarkGeneration(prepared!, call as never, "fixture-model", blocks);
  expect(call).toHaveBeenCalledTimes(2);
  expect(call.mock.calls.map(([request]) => request.takeoffTile.ordinal)).toEqual([1, 2]);
  expect(call.mock.calls[0][0].prompt).toContain("Le bloc sanitaire repéré « TYPE: H » est au centre de l’image");
  expect(result.coverage[0].tiles).toEqual(["read", "read", "not_read", "not_read", "not_read", "not_read"]);
  const proposals = result.generation.marks.map((mark) => ({ ...mark.proposals[0], at: [Math.round(mark.x * 1500), Math.round(mark.y * 1000)] }));
  expect(proposals).toEqual([
    expect.objectContaining({ at: [300, 300], source_ref: "tile:1", observation_ordinal: 2, source_key: expect.stringMatching(/:bloc:H$/) }),
    expect.objectContaining({ at: [1200, 700], source_ref: "tile:2", observation_ordinal: 2, source_key: expect.stringMatching(/:bloc:H$/) }),
  ]);
  expect(result.byBlock).toEqual([{ page: 1, letters: [["H"], ["H"]], slots: 6 }]);
  expect(blockReadingWarning(result.byBlock)?.message).toContain("page 1 : H, H (2 appels sur 6)");

  // No block of the cited type on the plan: the page's grid, as before.
  call.mockClear();
  const grid = await produceCountMarkGeneration(prepared!, call as never, "fixture-model",
    new Map([[1, { schematics: [], targets: new Map([["Z", 1]]) }]]));
  expect(call).toHaveBeenCalledTimes(6);
  expect(call.mock.calls[0][0].prompt).not.toContain("bloc sanitaire");
  expect(grid.byBlock).toEqual([]);
  expect(blockReadingWarning(grid.byBlock)).toBeNull();
  page.extraction = { paths: [], texts: [] };
});
