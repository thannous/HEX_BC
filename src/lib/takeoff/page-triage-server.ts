import "server-only";

import { createHash } from "node:crypto";

import {
  classifySheetReading, sheetCache, sheetDocumentKey, takeoffPageTriageRenderLimits,
  TAKEOFF_PAGE_TRIAGE_MAX_PAGES, TAKEOFF_PAGE_TRIAGE_TEXT, TAKEOFF_PAGE_TRIAGE_THUMBNAIL,
} from "@/lib/takeoff/sheet-reading-server";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { callOpenAiDecisions, OPENAI_DECISIONS_MODEL, type OpenAiDecisionAnswer, type OpenAiDecisionsResult } from "@/lib/ai/decisions";
import type { DecisionsTokenBudget } from "@/lib/ai/decisions-budget";
import { renderPdfPages, type PdfRenderedPage, type PdfRenderLimits } from "@/lib/pdf/page-render-server";
import {
  buildTakeoffPageTriageQuestions,
  canResumeTriagePage,
  decideTakeoffPageTriage,
  extractTakeoffLevelZoneCandidates,
  takeoffScopeFreeLevels,
  TAKEOFF_PAGE_TRIAGE_UNKNOWN,
  TAKEOFF_PAGE_TYPES,
  type TakeoffPageTriage,
  type TakeoffPageTriageCallStatus,
  type TakeoffPageTriagePage,
  type TakeoffPageTriageReviewReason,
} from "@/lib/takeoff/page-triage";

/** Version of the questions and evidence sent per page; bump on any change. */
export const TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION = "takeoff-page-triage-v2";
/** One Decisions call per page, at most this many in flight. */
export const TAKEOFF_PAGE_TRIAGE_CONCURRENCY = 4;
/** Product token ceiling of one triage (one document). */
export const TAKEOFF_PAGE_TRIAGE_MAX_TOKENS = 200_000;
/** Reserve per call before the first answer (thumbnail + bounded page and title-block excerpts). */
export const TAKEOFF_PAGE_TRIAGE_CALL_ESTIMATE_TOKENS = 8_000;
/** No new call starts after this delay from the start of a triage (server action limit 300 s). */
export const TAKEOFF_PAGE_TRIAGE_DEADLINE_MS = 200_000;
export { TAKEOFF_PAGE_TRIAGE_MAX_PAGES, TAKEOFF_PAGE_TRIAGE_TEXT, TAKEOFF_PAGE_TRIAGE_THUMBNAIL, takeoffPageTriageRenderLimits };

export type TakeoffPageTriageDecide = (input: Parameters<typeof callOpenAiDecisions>[0]) => Promise<OpenAiDecisionsResult>;

type AnswerRecord = { status: OpenAiDecisionAnswer["status"]; value: OpenAiDecisionAnswer["value"]; confidence: number | null } | null;

export type TakeoffPageTriageCall = {
  page: number;
  status: "cached" | TakeoffPageTriageCallStatus | "skipped";
  duration_ms: number | null;
  render_ms: number | null;
  usage: { input_tokens: number; output_tokens: number; total_tokens: number } | null;
  request_fingerprint: string | null;
  answers: { type: AnswerRecord; level: AnswerRecord; zone: AnswerRecord };
  proposal: TakeoffPageTriagePage["proposal"];
  reason: TakeoffPageTriageReviewReason | null;
  /** `dropped_images`: embedded images the thumbnail lacks (above the decoded bound or undecodable). */
  thumbnail: { width: number; height: number; bytes: number; blank: boolean; dropped_images: number } | null;
  text_chars: number;
  message: string | null;
};

export type TakeoffPageTriageStop = {
  /** Pages still in progress when the first quota refusal was observed, excluding that refusal. */
  in_flight?: number[];
  reason: "quota" | "call_failed" | "budget_reached" | "time_limit" | "render_failed" | "page_limit" | "page_count_mismatch";
  message: string;
};

export type TakeoffPageTriageRun = {
  reusedDocument?: true;
  /** `usage` accumulates the tokens of the previous triage it continues; `run_usage` is this run's. */
  triage: TakeoffPageTriage | null;
  run_usage: { input_tokens: number; output_tokens: number; total_tokens: number };
  calls: TakeoffPageTriageCall[];
  render: { status: "complete" | "partial" | "failed"; page_count: number | null; duration_ms: number; timed_out: boolean; canvas_available: boolean };
  stop: TakeoffPageTriageStop | null;
};

const sha256 = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");

// Only a complete render can attest to all the per-page answers at once.
// Status and acceptance are the estimator's edits and come from the current draft.
const receipts = sheetCache<number[]>();
function receiptKey(document: string, triage: TakeoffPageTriage) {
  return sha256(JSON.stringify([
    document, triage.source_version, triage.questions_fingerprint, triage.model, triage.prompt_version, triage.page_count,
    triage.pages.map((p) => [p.page, p.request_fingerprint, p.type, p.level, p.zone, p.confidence, p.proposal, p.reason]),
  ]));
}

function record(answer: OpenAiDecisionAnswer | undefined): AnswerRecord {
  return answer ? { status: answer.status, value: answer.value, confidence: answer.confidence } : null;
}

function token(answer: OpenAiDecisionAnswer | undefined) {
  return answer?.status === "answered" && typeof answer.value === "string" && answer.value !== TAKEOFF_PAGE_TRIAGE_UNKNOWN ? answer.value : null;
}

// A pathological sheet can kill the isolated reader before it reports a page.
// Skip that sheet once and salvage the suffix within the original time and memory limits.
// The missing page stays "render_failed", and this document is never a cache hit.
async function renderTriageSheets(bytes: Uint8Array, limits: PdfRenderLimits, expected?: number | null) {
  const started = performance.now();
  const read = (pages: number[], timeoutMs: number) => renderPdfPages(bytes, {
    pages, ...TAKEOFF_PAGE_TRIAGE_TEXT, textItemOverflow: "truncate",
    image: { mode: "each", ...TAKEOFF_PAGE_TRIAGE_THUMBNAIL, jpegQualities: [...TAKEOFF_PAGE_TRIAGE_THUMBNAIL.jpegQualities] },
    limits: { ...limits, timeoutMs }, maxDocumentPages: limits.maxPages,
  });
  const result = await read(Array.from({ length: limits.maxPages }, (_, index) => index + 1), limits.timeoutMs);
  const count = result.pageCount;
  const skip = result.pages.length + 1;
  const remaining = Math.floor(limits.timeoutMs - (performance.now() - started));
  if (result.status === "complete" || result.timedOut || !count || count > limits.maxPages || skip >= count
    || (expected != null && count !== expected) || remaining < 1) return result;
  const tail = await read(Array.from({ length: count - skip }, (_, index) => skip + index + 1), remaining);
  if (tail.pageCount === count) result.pages.push(...tail.pages);
  result.durationMs += tail.durationMs;
  result.timedOut = tail.timedOut;
  if (result.pages.length) result.status = "partial";
  return result;
}

/**
 * Triage every page of one PDF: render text and thumbnail, one Decisions call
 * per page (bounded concurrency and token ceiling), reuse unchanged pages, and
 * stop on global refusals, draining the other calls. Never throws for a provider
 * or limit error; pages that could not be decided stay « À vérifier ».
 */
export async function runTakeoffPageTriage(input: {
  owner: ChatGptOwner;
  projectId: string;
  bytes: Uint8Array;
  fileName: string;
  sourceVersion: string;
  scope: { levels: string[]; zones: string[] };
  previous: TakeoffPageTriage | null;
  budget: DecisionsTokenBudget;
  concurrency?: number;
  /** Strict benchmark mode also stops on a page-local failure or a temporary rate limit. */
  stopOnFailure?: boolean;
  maxPages?: number;
  pageCountHint?: number | null;
  /** Page count the preparation already stores: a different read is refused before any call. */
  expectedPageCount?: number | null;
  /** Wall-clock limit from the start; the bench passes Infinity. */
  deadlineMs?: number;
  onProgress?: (event: { done: number; total: number; page: number; status: TakeoffPageTriageCall["status"] }) => void;
  decide?: TakeoffPageTriageDecide;
}): Promise<TakeoffPageTriageRun> {
  const decide = input.decide ?? callOpenAiDecisions;
  const startedAt = performance.now();
  const deadlineMs = input.deadlineMs ?? TAKEOFF_PAGE_TRIAGE_DEADLINE_MS;
  const maxPages = Math.min(input.maxPages ?? TAKEOFF_PAGE_TRIAGE_MAX_PAGES, TAKEOFF_PAGE_TRIAGE_MAX_PAGES);
  const scope = { levels: input.scope.levels.slice(0, 200), zones: input.scope.zones.slice(0, 200) };
  const limits = { ...takeoffPageTriageRenderLimits(input.pageCountHint ?? maxPages), maxPages };
  const key = input.bytes.length <= limits.maxInputBytes ? sheetDocumentKey(input) : null;
  const document = sha256(JSON.stringify([
    key, limits, scope, TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION, OPENAI_DECISIONS_MODEL, TAKEOFF_PAGE_TRIAGE_THUMBNAIL,
  ]));
  const saved = input.previous;
  if (key && saved && (input.expectedPageCount == null || input.expectedPageCount === saved.page_count)) {
    const lengths = receipts.get(receiptKey(document, saved));
    if (lengths) {
      const calls = saved.pages.map((p, index): TakeoffPageTriageCall => {
        input.onProgress?.({ done: index + 1, total: saved.page_count, page: p.page, status: "cached" });
        return {
          page: p.page, status: "cached", duration_ms: null, render_ms: null, usage: null,
          request_fingerprint: p.request_fingerprint, answers: { type: null, level: null, zone: null },
          proposal: p.proposal, reason: p.reason, thumbnail: null, text_chars: lengths[index], message: null,
        };
      });
      return {
        reusedDocument: true, triage: saved, calls, stop: null,
        run_usage: { input_tokens: 0, output_tokens: 0, total_tokens: 0 },
        render: { status: "complete", page_count: saved.page_count, duration_ms: 0, timed_out: false, canvas_available: true },
      };
    }
  }
  const rendered = await renderTriageSheets(input.bytes, limits, input.expectedPageCount);
  const render: TakeoffPageTriageRun["render"] = {
    status: rendered.status, page_count: rendered.pageCount, duration_ms: rendered.durationMs,
    timed_out: rendered.timedOut, canvas_available: rendered.canvasAvailable,
  };
  const noRun = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  if (rendered.pageCount !== null && rendered.pageCount > maxPages) {
    return { triage: null, run_usage: noRun, calls: [], render, stop: { reason: "page_limit", message: `Ce document compte ${rendered.pageCount} pages : le tri automatique est limité à ${maxPages} pages. Sélectionnez les pages manuellement.` } };
  }
  if (rendered.pageCount === null || !rendered.pages.some((page) => !page.failed)) {
    return { triage: null, run_usage: noRun, calls: [], render, stop: { reason: "render_failed", message: "Le PDF n’a pas pu être lu pour le tri. La sélection manuelle des pages reste disponible." } };
  }
  if (input.expectedPageCount != null && rendered.pageCount !== input.expectedPageCount) {
    return { triage: null, run_usage: noRun, calls: [], render, stop: { reason: "page_count_mismatch",
      message: `Le PDF lu compte ${rendered.pageCount} pages, le dossier en indique ${input.expectedPageCount} : vérifiez le fichier. La sélection manuelle des pages reste disponible.` } };
  }
  const pageCount = rendered.pageCount;
  if (key) classifySheetReading(key, input.fileName, rendered, pageCount);
  const scopeCandidates = extractTakeoffLevelZoneCandidates("", scope);
  // The free levels (TI-687) are no candidate of an empty text: they enter the identity by name, and a scope of
  // known levels keeps the fingerprint it had.
  const freeLevels = takeoffScopeFreeLevels(scope);
  const questionsFingerprint = sha256(JSON.stringify({
    prompt: TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION, model: OPENAI_DECISIONS_MODEL, types: TAKEOFF_PAGE_TYPES, scope: scopeCandidates,
    ...(freeLevels.length ? { free_levels: freeLevels } : {}),
  }));
  const previous = input.previous?.source_version === input.sourceVersion && input.previous.page_count === pageCount ? input.previous : null;
  const byPage = new Map<number, PdfRenderedPage>(rendered.pages.map((page) => [page.page, page]));
  // Without a complete render the scoped fingerprint cannot prove the old answer still applies.
  // Leave the stored proposal intact, before any paid request could be made and then discarded.
  const lost = previous?.pages.find((entry) => {
    if (canResumeTriagePage(entry)) return false;
    const page = byPage.get(entry.page);
    return !page || page.failed || (entry.proposal !== "review" && (!page.image || page.image.blank || page.droppedImages > 0));
  });
  if (lost) {
    return { triage: null, run_usage: noRun, calls: [], render, stop: { reason: "render_failed",
      message: `La page ${lost.page} déjà classée n’a pas pu être relue entièrement. Le tri précédent est conservé. Réessayez plus tard.` } };
  }
  const calls = new Map<number, TakeoffPageTriageCall>();
  const entries = new Map<number, TakeoffPageTriagePage>();
  const usage = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };
  let stop: TakeoffPageTriageStop | null = null;
  const inFlight = new Set<number>();
  const stopForQuota = (message: string) => {
    if (stop?.reason !== "quota") stop = { reason: "quota", message, in_flight: [...inFlight] };
  };
  let done = 0;
  const progress = (page: number, status: TakeoffPageTriageCall["status"]) => {
    done += 1;
    input.onProgress?.({ done, total: pageCount, page, status });
  };
  const empty = { type: null, level: null, zone: null };
  // A correction stays « Corrigée » even when its page is asked again: a later acceptance keeps the user's choice.
  const corrected = new Set(previous?.pages.filter((entry) => entry.status === "corrected").map((entry) => entry.page) ?? []);
  const settle = (page: number, call: Omit<TakeoffPageTriageCall, "page">, entry: Omit<TakeoffPageTriagePage, "page" | "status"> & { status?: TakeoffPageTriagePage["status"] }) => {
    calls.set(page, { page, ...call });
    entries.set(page, { page, ...entry, status: entry.status ?? (corrected.has(page) ? "corrected" : entry.proposal === "review" ? "to_review" : "proposed") });
    progress(page, call.status);
  };
  const review = (reason: TakeoffPageTriageReviewReason) => ({ request_fingerprint: null, type: null, level: null, zone: null, confidence: null, proposal: "review" as const, reason });

  const queue: Array<{ page: number; rendered: PdfRenderedPage; fingerprint: string; questions: ReturnType<typeof buildTakeoffPageTriageQuestions> }> = [];
  for (let page = 1; page <= pageCount; page += 1) {
    const current = byPage.get(page);
    if (!current || current.failed) {
      settle(page, { status: "skipped", duration_ms: null, render_ms: current?.renderMs ?? null, usage: null, request_fingerprint: null, answers: empty, proposal: "review", reason: "render_failed", thumbnail: null, text_chars: 0, message: !current && rendered.timedOut ? "Lecture de la page limitée dans le temps." : "Page illisible." }, review("render_failed"));
      continue;
    }
    const image = current.image && !current.image.blank ? current.image : null;
    const questions = buildTakeoffPageTriageQuestions(extractTakeoffLevelZoneCandidates(current.text, scope, current.regionText));
    const fingerprint = sha256(JSON.stringify({
      tenant: input.owner.tenantId, user: input.owner.userId, project: input.projectId, provider: "decisions",
      prompt: TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION, model: OPENAI_DECISIONS_MODEL, source: input.sourceVersion, page, file: input.fileName,
      questions, text: sha256(current.text), text_truncated: current.textTruncated,
      title_block_text: current.regionText ? sha256(current.regionText) : null, image: image ? sha256(image.data) : null,
      // A thumbnail that lacks an image is decided otherwise.
      ...(image && current.droppedImages ? { dropped_images: current.droppedImages } : {}),
    }));
    const cached = previous?.pages.find((entry) => entry.page === page);
    if (cached && cached.request_fingerprint === fingerprint && !canResumeTriagePage(cached)) {
      settle(page, { status: "cached", duration_ms: null, render_ms: current.renderMs, usage: null, request_fingerprint: fingerprint, answers: empty, proposal: cached.proposal, reason: cached.reason, thumbnail: null, text_chars: current.text.length, message: null }, cached);
      continue;
    }
    queue.push({ page, rendered: current, fingerprint, questions });
  }

  const thumbnailOf = (page: PdfRenderedPage) => page.image
    ? { width: page.image.width, height: page.image.height, bytes: page.image.bytes, blank: page.image.blank, dropped_images: page.droppedImages }
    : null;
  const work = async (job: (typeof queue)[number]) => {
    const { page, rendered: current, fingerprint, questions } = job;
    const thumbnail = thumbnailOf(current);
    const image = current.image && !current.image.blank ? current.image : null;
    const base = { render_ms: current.renderMs, request_fingerprint: fingerprint, thumbnail, text_chars: current.text.length };
    if (!stop && performance.now() - startedAt > deadlineMs) {
      stop = { reason: "time_limit", message: "La durée maximale du tri est atteinte : les pages restantes sont à vérifier." };
    }
    if (stop) {
      const reason = stop.reason === "budget_reached" || stop.reason === "time_limit" ? stop.reason : "stopped";
      settle(page, { ...base, status: "skipped", duration_ms: null, usage: null, answers: empty, proposal: "review", reason, message: null }, { ...review(reason), request_fingerprint: fingerprint });
      return;
    }
    if (!input.budget.tryStart()) {
      stop ??= { reason: "budget_reached", message: "Le plafond de jetons du tri est atteint : les pages restantes sont à vérifier." };
      settle(page, { ...base, status: "skipped", duration_ms: null, usage: null, answers: empty, proposal: "review", reason: "budget_reached", message: null }, { ...review("budget_reached"), request_fingerprint: fingerprint });
      return;
    }
    const started = performance.now();
    let result: OpenAiDecisionsResult | null = null;
    let status: TakeoffPageTriageCallStatus;
    let message: string | null = null;
    inFlight.add(page);
    try {
      result = await decide({
        owner: input.owner,
        context: { tenantId: input.owner.tenantId, projectId: input.projectId, preparationFingerprint: sha256(`${input.sourceVersion}:${TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION}`) },
        evidence: {
          task: "takeoff_page_triage",
          prompt_version: TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION,
          document: { file_name: input.fileName, page, page_count: pageCount },
          page: page,
          page_text: current.text,
          page_text_truncated: current.textTruncated,
          ...(current.regionText ? { title_block_text: current.regionText } : {}),
          thumbnail: Boolean(image),
        },
        images: image ? [{ mimeType: image.mimeType, data: image.data }] : [],
        questions,
      });
      status = result.status;
      message = result.message;
    } catch (error) {
      status = "exception";
      message = error instanceof Error ? error.message.slice(0, 300) : "Demande Decisions refusée avant l’envoi.";
    }
    inFlight.delete(page);
    const callUsage = result?.provenance.usage ?? null;
    input.budget.finish(callUsage);
    if (callUsage) {
      usage.input_tokens += callUsage.input_tokens;
      usage.output_tokens += callUsage.output_tokens;
      usage.total_tokens += callUsage.total_tokens;
    }
    // A global refusal outranks a concurrent budget/deadline stop, including for the next document.
    // The set belongs to this invocation only. A second refusal must not replace the first snapshot.
    if (result?.failure === "quota") {
      stopForQuota(result.message);
    } else if (status === "unavailable" || (status === "failed" && (input.stopOnFailure ?? !result?.failure))) {
      stop ??= { reason: "call_failed", message: message ?? "La demande Decisions a échoué." };
    }
    const answers = result?.answers ?? [];
    const typeAnswer = answers.find((entry) => entry.name === "page_type");
    const decision = decideTakeoffPageTriage({ callStatus: status, thumbnail: Boolean(image) && current.droppedImages === 0, type: typeAnswer ?? null });
    const type = typeAnswer?.status === "answered" && (TAKEOFF_PAGE_TYPES as readonly unknown[]).includes(typeAnswer.value) ? typeAnswer.value as TakeoffPageTriagePage["type"] : null;
    if (status === "failed" && result?.failure) decision.reason = result.failure;
    const levelAnswer = answers.find((entry) => entry.name === "page_level");
    const zoneAnswer = answers.find((entry) => entry.name === "page_zone");
    settle(page, {
      ...base, status, duration_ms: Math.round(performance.now() - started), usage: callUsage,
      answers: { type: record(typeAnswer), level: record(levelAnswer), zone: record(zoneAnswer) },
      proposal: decision.proposal, reason: decision.reason, message,
    }, {
      request_fingerprint: fingerprint, type, level: token(levelAnswer), zone: token(zoneAnswer),
      confidence: typeAnswer?.status === "answered" ? typeAnswer.confidence : null, proposal: decision.proposal, reason: decision.reason,
    });
  };
  const workers = Math.max(1, Math.min(input.concurrency ?? TAKEOFF_PAGE_TRIAGE_CONCURRENCY, TAKEOFF_PAGE_TRIAGE_CONCURRENCY, queue.length || 1));
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < queue.length) await work(queue[next++]);
  }));

  const pages = Array.from({ length: pageCount }, (_, index) => entries.get(index + 1)!);
  const allCached = [...calls.values()].every((call) => call.status === "cached");
  const cumulative = previous ? {
    input_tokens: previous.usage.input_tokens + usage.input_tokens,
    output_tokens: previous.usage.output_tokens + usage.output_tokens,
    total_tokens: previous.usage.total_tokens + usage.total_tokens,
  } : usage;
  const triage: TakeoffPageTriage = {
    source_version: input.sourceVersion, page_count: pageCount, questions_fingerprint: questionsFingerprint,
    model: OPENAI_DECISIONS_MODEL, prompt_version: TAKEOFF_PAGE_TRIAGE_PROMPT_VERSION, usage: cumulative,
    generated_at: new Date().toISOString(), accepted: Boolean(previous?.accepted && allCached), pages,
  };
  if (key && !stop && rendered.status === "complete" && !rendered.timedOut && rendered.canvasAvailable
    && pages.every((p) => {
      const page = byPage.get(p.page);
      return page?.image && !page.failed && !page.droppedImages && p.request_fingerprint
        && (!p.reason || p.reason === "low_confidence" || (p.reason === "thumbnail_missing" && page.image.blank));
    })) {
    receipts.set(receiptKey(document, triage), pages.map((p) => calls.get(p.page)!.text_chars));
  }
  return {
    triage,
    run_usage: usage,
    calls: Array.from({ length: pageCount }, (_, index) => calls.get(index + 1)!),
    render,
    stop,
  };
}
