import "server-only";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";

import type { StructuredCall, TokenUsage } from "@/lib/ai/structured-call";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { asRecord } from "@/lib/value-guards";
import { readItemKey } from "./bench/item-keys";
import { readDeterministic } from "./bench/count-pins/propose";
import type { JudgedPin, PageFrame } from "./bench/count-pins/types";
import { replayTileLayout as tileLayout } from "./count-mark-reading";
import { blockCrops, blockLabels, blockPromptSentence, blockTiles, BLOCK_PROMPT_VERSION, droppedOutside, type PageBlockTargets,
} from "./count-mark-blocks";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { labelKeep } from "./count-mark-labels";
import { locationResponse, pageProposals, readCountMarkTiles } from "./count-mark-reading";
import {
  countMarkSchedule, countMarkScheduleSchema, describeMarkBlocks, type MarkBlocks, type MarkCoverage,
} from "./count-mark-schedule";
import { TakeoffError, TakeoffErrorCode } from "./errors";
import { TAKEOFF_PAID_CALL_ESTIMATE_TOKENS } from "./launch-call-ledger";
import type { Poste } from "./poste-list";
import { jsonbTextBytes } from "./rules/jsonb-size";
import { extractVectorPage } from "./vectors/extraction";

/** The render's bound on an embedded picture (pdf.js maxImageSize): one above it is left out of every crop. */
const RENDER_MAX_IMAGE_PIXELS = 8_000_000;
const fragmentSetting = z.number().positive().refine(Number.isInteger);
const executionSchema = z.object({
  pdf_calls: z.number().int().min(1).max(40),
  classifier_calls: z.number().int().min(0).max(40),
  chunking: z.object({
    thresholdPages: fragmentSetting, chunkSizePages: fragmentSetting, maxPdfPages: fragmentSetting,
    overlapPages: z.number().nonnegative().refine(Number.isInteger),
  }),
});

function changed(jobId: string) {
  return new TakeoffError({
    code: TakeoffErrorCode.TAKEOFF_PREPARATION_SOURCE_CHANGED, retryable: false, jobId,
    message: "La portée ou les appels du repérage ont changé. Rouvrez le récapitulatif.",
  });
}

export function countMarkExecution(snapshot: unknown, jobId: string) {
  const record = asRecord(snapshot);
  if (!record || !("remeasure_count_marks" in record)) return null;
  const execution = executionSchema.safeParse(record.remeasure_count_mark_execution);
  if (!execution.success || execution.data.chunking.overlapPages >= execution.data.chunking.chunkSizePages) throw changed(jobId);
  return execution.data;
}

/** Check the sealed option against the original PDF and the remaining allowance before the first paid read. */
export async function prepareCountMarkReading(input: {
  jobId: string;
  snapshot: unknown;
  items: Poste[];
  bytes?: Uint8Array;
  planFileId: string;
  pages: number[];
  pdfCalls: number;
  restoredPdfCalls?: number;
  classifierCalls: number;
  remainingTokens: number;
}) {
  const snapshot = asRecord(input.snapshot);
  if (!snapshot || !("remeasure_count_marks" in snapshot)) return null;
  const schedule = countMarkScheduleSchema.safeParse(snapshot.remeasure_count_marks);
  const execution = countMarkExecution(snapshot, input.jobId)!;
  const [item] = input.items;
  if (
    !schedule.success ||
    !input.bytes ||
    input.items.length !== 1 ||
    snapshot.remeasure_item !== item.id ||
    input.pages.length !== schedule.data.pages.length
  )
    throw changed(input.jobId);
  const frames = await countMarkPageFrames(
    input.bytes,
    [...input.pages].sort((a, b) => a - b),
  ).catch(() => {
    throw changed(input.jobId);
  });
  const sealed = schedule.data;
  if (
    !isDeepStrictEqual(frames, snapshot.remeasure_count_mark_frames) ||
    frames.some(
      ({ page, geometry }, index) =>
        page !== sealed.pages[index].page || geometry.width !== sealed.pages[index].width_points,
    )
  )
    throw changed(input.jobId);
  const current = countMarkSchedule(sealed.pages, input.pdfCalls + input.classifierCalls);
  if (
    input.pdfCalls !== execution.pdf_calls ||
    input.classifierCalls !== execution.classifier_calls ||
    current.other_calls !== sealed.other_calls ||
    current.tile_calls !== sealed.tile_calls ||
    sealed.total_calls !== sealed.tile_calls + sealed.other_calls
  )
    throw changed(input.jobId);
  const restored = input.restoredPdfCalls ?? 0;
  if (!Number.isInteger(restored) || restored < 0 || restored > input.pdfCalls) throw changed(input.jobId);
  if ((current.total_calls - restored) * TAKEOFF_PAID_CALL_ESTIMATE_TOKENS > input.remainingTokens) {
    throw new TakeoffError({
      code: TakeoffErrorCode.TAKEOFF_LEVEL_C_BUDGET_EXCEEDED,
      retryable: false,
      jobId: input.jobId,
      message: "Le budget restant ne permet plus les lectures et les propositions. Rouvrez le récapitulatif.",
    });
  }
  return { bytes: input.bytes, frames, item, jobId: input.jobId, sheet: input.planFileId };
}

type Prepared = NonNullable<Awaited<ReturnType<typeof prepareCountMarkReading>>>;

/**
 * The paid mark reading of the job's pages. On a page whose schematics carrying the poste's labels have a letter and whose
 * plan marks blocks of that letter (`blocks`), the reader reads one image per block, in the slots of the page's sealed grid
 * (never more calls than confirmed); any other page is read by its grid, as before.
 */
export async function produceCountMarkGeneration(input: Prepared, call: StructuredCall, model: string,
  blocks?: ReadonlyMap<number, PageBlockTargets>) {
  const { item } = input;
  const designation = [item.label, item.qualifiers.diameter].filter(Boolean).join(" ");
  const key = readItemKey({ designation, unit: "u" }, { rooms: [] });
  const family = key.status === "out_of_score" ? null : key.key.organ;
  const diameter = (key.status !== "out_of_score" && key.key.dn?.printed) || item.qualifiers.diameter || null;
  const target = { id: item.id, organ: family, requiresDn: true };
  const coverage: MarkCoverage = [];
  const usage: TokenUsage = { totalTokens: 0, reasoningTokens: 0, inputTokens: 0, outputTokens: 0 };
  let costCents = 0;
  let calls = 0;
  let stopped = false;
  const generation = { pages: input.frames, marks: [] as ReturnType<typeof pageProposals>["marks"] };
  /** The pages read by block: each block's slot, letters and status (count-mark-schedule.ts). */
  const blocksRead: MarkBlocks = [];
  let bytes = jsonbTextBytes(generation);
  for (const { page, geometry } of input.frames) {
    const frame: PageFrame = {
      sheet: input.sheet,
      generation: input.jobId,
      page,
      width: geometry.width,
      height: geometry.height,
    };
    let vectorState: MarkCoverage[number]["vector_state"] = "failed";
    let vector: JudgedPin[] = [];
    let onInstallation: ((pin: JudgedPin) => boolean) | undefined;
    let targeted: ReturnType<typeof blockTiles> = null;
    let rasters: PageBlockTargets["schematics"] = [];
    /** The blocks whose render left out a picture that may stand in their image. */
    const renderIncomplete = new Set<number>();
    try {
      const extraction = await extractVectorPage(input.bytes, page);
      const wanted = blocks?.get(page);
      if (wanted?.targets.size && extraction.width === frame.width && extraction.height === frame.height) {
        // Its own failure only keeps the grid: the vector reading below still runs.
        try {
          const labels = blockLabels(extraction.texts, { exclude: wanted.schematics.map(({ box }) => box), keep: labelKeep(extraction) });
          targeted = blockTiles(blockCrops(labels, wanted.targets, frame), tileLayout(frame).length);
          rasters = wanted.schematics;
        } catch {
          targeted = null;
        }
      }
      if (!extraction.paths.length && !extraction.texts.length) vectorState = "no_layer";
      else if (extraction.width === frame.width && extraction.height === frame.height) {
        const pins = readDeterministic({ id: input.sheet, generation: input.jobId, examples: [], extraction });
        onInstallation = pins.onInstallation;
        vector = pins["all-deterministic"]
          .filter((pin) => family && pin.organ === family)
          .map((pin) => ({ ...pin, poste: item.id }));
        vectorState = "read";
      }
    } catch {
      // Independent readers: a failed vector extraction still permits the agreed tiles to be read.
    }
    const result = await readCountMarkTiles(frame, target, async ({ id, crop }) => {
      const letters = targeted?.[id]?.letters;
      if (stopped) return { status: "not_read", stop: true };
      const rendered = await renderPdfPages(input.bytes, {
        pages: [page],
        maxTextCharsPerPage: 1,
        maxTextItemsPerPage: 1,
        textItemOverflow: "truncate",
        image: { mode: "each", maxEdgePx: 1800, maxScale: 4, jpegQualities: [85, 65], maxBytes: 1_500_000, crop },
        limits: {
          maxPages: 1,
          maxInputBytes: 64_000_000,
          maxEmbeddedImagePixels: RENDER_MAX_IMAGE_PIXELS,
          maxHeapMb: 768,
          timeoutMs: 60_000,
        },
      }).catch(() => null);
      const sheet = rendered?.pages[0];
      if (!sheet?.image || sheet.failed) return { status: "not_read" };
      if (sheet.droppedImages && !(letters && droppedOutside(sheet.droppedImages, crop, rasters, RENDER_MAX_IMAGE_PIXELS))) {
        if (letters) renderIncomplete.add(id);
        return { status: "not_read" };
      }
      try {
        const response = await call({
          context: { jobId: input.jobId, model, promptVersion: letters ? BLOCK_PROMPT_VERSION : "count-marks-v1" },
          takeoffTile: { page, ordinal: id + 1 },
          schema: locationResponse,
          files: [{ data: sheet.image.data, mimeType: sheet.image.mimeType, detail: "high" }],
          prompt:
            "Localise les occurrences installées du seul poste décrit ci-dessous sur cette image. " +
            // A block's image is the plan of one « TYPE » block: only the grid's tiles leave the types' details aside.
            (letters ? "Ignore légendes, cartouches et schémas. " : "Ignore légendes, cartouches, schémas et détails types répétés. ") +
            "Ne multiplie jamais un dessin par un facteur. " +
            "Pour chaque occurrence visible, encadre son dessin entre 0 et 1 dans cette image, origine en haut à gauche. " +
            "Donne le DN seulement s’il est lisible, sinon null. Sur une image vide, renvoie pins vide. " +
            "Si tu ne peux pas terminer la tuile, renvoie le statut truncated.\n" +
            (letters ? blockPromptSentence(letters) + "\n" : "") +
            JSON.stringify({ poste: item.label, précisions: item.qualifiers }),
        });
        calls++;
        for (const field of ["inputTokens", "reasoningTokens", "outputTokens", "totalTokens"] as const)
          usage[field] += response.tokenUsage[field];
        costCents += response.costCents;
        if (response.data.status === "truncated") return { status: "truncated" };
        return { status: "complete", pins: response.data.pins.map((pin) => ({ ...pin, poste: item.id })) };
      } catch (error) {
        if (!(error instanceof TakeoffError)) throw error;
        if (error.code === TakeoffErrorCode.TAKEOFF_USAGE_UNRECORDED) {
          if (!asRecord(error.details)?.tileAttempted) return { status: "not_read", stop: true };
          calls++;
          return { status: "unknown" };
        }
        const paid = asRecord(error.details)?.paidUsage;
        if (typeof paid !== "number" || paid < 0) throw error;
        calls++;
        usage.totalTokens += paid;
        return { status: asRecord(error.details)?.truncated ? "truncated" : "failed" };
      }
    }, targeted ?? undefined);
    stopped ||= result.stopped;
    const installed = onInstallation ? result.pins.filter(onInstallation) : result.pins;
    const proposed = pageProposals(vector, installed, frame, item.id, diameter, targeted ? { layout: targeted, blocks: targeted } : undefined);
    let limited = proposed.limited;
    for (const mark of proposed.marks) {
      const size = jsonbTextBytes(mark) + (generation.marks.length ? 2 : 0);
      if (generation.marks.length >= 20_000 || bytes + size > 16_777_216) {
        limited = true;
        break;
      }
      generation.marks.push(mark);
      bytes += size;
    }
    coverage.push({ page, vector_state: vectorState, tiles: result.tiles, limited });
    if (targeted) blocksRead.push({ page, blocks: targeted.map((tile) => ({ tile: tile.id + 1, letters: tile.letters,
      status: result.tiles[tile.id], ...(renderIncomplete.has(tile.id) && { render_incomplete: true }) })) });
  }
  return { generation, coverage, usage, costCents, calls, blocks: blocksRead };
}

/** What the result says of the pages read by block, with their coverage: the calls made, the blocks not read and why. */
export function blockReadingWarning(blocks: MarkBlocks, coverage: MarkCoverage) {
  if (!blocks.length) return null;
  const pages = blocks.map(({ page, blocks: read }) =>
    `page ${page} : ${describeMarkBlocks(read, coverage.find((sheet) => sheet.page === page)?.tiles.length ?? 0)}`);
  return { code: "POSTE_REPERES_PAR_BLOC", severity: "info" as const,
    message: `Repères lus par bloc sanitaire du type cité, au lieu des tuiles de la page — ${pages.join(" ; ")}.` };
}
