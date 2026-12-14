import { LocalChatGptConnectionWithdrawnError } from "@/lib/ai/chatgpt-sign-in-errors";
import { IntakePayerAccessLost, requireIntakePayerRight } from "@/lib/affaires/intake-payer-server";
import "server-only";

import { after } from "next/server";
import { IntakeAiBudgetStopped, IntakeAiLedgerError, intakeMayUsePlanWithoutBatch, type IntakeAiRunner } from "@/lib/affaires/intake-ai-server";
import { INTAKE_PROFILE_KEY_ERROR, type IntakePersonalAiReceipt } from "@/lib/affaires/intake-ai-settings";
import { isApiKeyError } from "@/lib/ai/access/api-key-errors";
import { AffaireIntakeLeaseUnavailableError } from "@/lib/workflows/affaire-intake-lifecycle";
import { createHash } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";

import {
  INTAKE_TRANSCRIPTION_MAX_PAGES, INTAKE_TRANSCRIPTION_MODEL, INTAKE_TRANSCRIPTION_PAGE_TIMEOUT_MS,
  INTAKE_TRANSCRIPTION_PROMPT_VERSION, INTAKE_TRANSCRIPTION_REASONING_EFFORT, buildIntakeTranscriptionPrompt,
  intakeTranscriptionAnswerSchema, needsIntakeTranscription, summarizeIntakeTranscription,
} from "@/lib/affaires/intake-transcription";
import { AFFAIRE_INTAKE_ANALYSIS_STALE_MS } from "@/lib/affaires/intake";
import { getLocalChatGptCredential } from "@/lib/ai/chatgpt-local-auth";
import {
  assertLocalChatGptOverride, callLocalChatGptStructured, LocalChatGptOverrideUnavailableError,
} from "@/lib/ai/chatgpt-local-inference";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { StructuredAiError } from "@/lib/ai/structured-ai-diagnostic";
import { renderPdfPages, type PdfRenderedPage } from "@/lib/pdf/page-render-server";
import type { StructuredCallFile } from "@/lib/ai/structured-call";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
/** A page shorter than this once trimmed has no text layer worth the name: a scan. */
const SCANNED_PAGE_TEXT_CHARS = 30;
/** Pages whose text layer is checked; scans after them are not read (a dossier's scans come first or alone). */
const CHECKED_PAGES = 200;
/** What one page may weigh when sent (before base64). */
const MAX_PAGE_BYTES = 15 * 1024 * 1024;

const normalizedType = (mimeType: string) => mimeType.split(";")[0].trim().toLowerCase();

/** The formats a transcription may read: an image, or a PDF (whose scanned pages alone are read). */
export function canTranscribeIntakeDocument(mimeType: string) {
  const type = normalizedType(mimeType);
  return IMAGE_TYPES.has(type) || type === "application/pdf";
}

export type IntakeTranscriptionPlan = {
  /** Pages that need a reading: an image's one, the scanned pages among a PDF's checked pages. */
  pagesNeeded: number;
  /** Of these, left out by the bound per piece. */
  pagesSkipped: number;
  /**
   * Pages whose text layer could not be checked (the reading stopped at its deadline, or a page failed): they are
   * counted as needed, so that the reading is partial and read again later, never complete.
   */
  pagesUninspected: number;
  pageCount: number | null;
  /** The pages to read, in order; each is built when it is sent (`file`), so that one page at a time is held. */
  pages: { page: number; file: () => Promise<StructuredCallFile | null> }[];
};

const base64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64");

/** One page of the PDF as a PDF of its own, as the page is: nothing is drawn on it. Null when it weighs too much. */
async function onePagePdf(source: PDFDocument, page: number): Promise<StructuredCallFile | null> {
  const target = await PDFDocument.create();
  const [copied] = await target.copyPages(source, [page - 1]);
  target.addPage(copied);
  const bytes = await target.save();
  return bytes.byteLength > MAX_PAGE_BYTES ? null : { mimeType: "application/pdf", data: base64(bytes) };
}

/**
 * What a piece needs read: an image whole; in a PDF, the pages without text
 * (scans) among its first CHECKED_PAGES, the first
 * INTAKE_TRANSCRIPTION_MAX_PAGES of them. A PDF whose checked pages all have
 * their text, another format, or a PDF that cannot be read: nothing.
 */
export async function planIntakeTranscription(input: { mimeType: string; bytes: ArrayBuffer }): Promise<IntakeTranscriptionPlan | null> {
  const mimeType = normalizedType(input.mimeType);
  if (IMAGE_TYPES.has(mimeType)) {
    const fits = input.bytes.byteLength <= MAX_PAGE_BYTES;
    return { pagesNeeded: 1, pagesSkipped: 0, pagesUninspected: 0, pageCount: 1,
      pages: [{ page: 1, file: async () => fits ? { mimeType, data: base64(input.bytes), detail: "high" } : null }] };
  }
  if (mimeType !== "application/pdf") return null;
  const read = await renderPdfPages(input.bytes, {
    pages: Array.from({ length: CHECKED_PAGES }, (_, index) => index + 1),
    maxTextCharsPerPage: 200, textItemOverflow: "truncate", image: null, limits: { timeoutMs: 30_000 },
  });
  if (!read.pages.length || read.pageCount === null) return null;
  const { scanned, uninspected } = scannedPdfPages(read);
  if (!scanned.length) return null;
  let source: PDFDocument;
  try {
    source = await PDFDocument.load(input.bytes, { updateMetadata: false });
  } catch {
    return null;
  }
  const pages = scanned.slice(0, INTAKE_TRANSCRIPTION_MAX_PAGES).map((page) => ({
    page, file: () => onePagePdf(source, page).catch(() => null),
  }));
  return { pagesNeeded: scanned.length + uninspected, pagesSkipped: scanned.length - pages.length, pagesUninspected: uninspected,
    pageCount: read.pageCount, pages };
}

/** The scanned pages among those the text pass checked, and how many of the pages it should have checked it could not. */
export function scannedPdfPages(read: { pageCount: number | null; pages: Pick<PdfRenderedPage, "page" | "text" | "failed">[] }) {
  const inspected = read.pages.filter((page) => !page.failed);
  const scanned = inspected.filter((page) => page.text.trim().length < SCANNED_PAGE_TEXT_CHARS).map((page) => page.page);
  const expected = Math.min(read.pageCount ?? inspected.length, CHECKED_PAGES);
  return { scanned, uninspected: Math.max(0, expected - inspected.length) };
}

function failureCode(error: unknown) {
  if (error instanceof LocalChatGptOverrideUnavailableError) return "MODEL_UNAVAILABLE";
  if (error instanceof StructuredAiError || isApiKeyError(error)) return error.code;
  if (error instanceof SyntaxError || error instanceof z.ZodError) return "INVALID_ANSWER";
  return "PROVIDER_ERROR";
}

type ServiceClient = ReturnType<typeof createServiceRoleClient>;

/**
 * Reads on the source selected by the launch or the individual retry.
 * A completed reading of the same content is kept. A failure is recorded on the piece and
 * never fails its analysis; only the lease's own error goes up (renewLease).
 */
export async function transcribeIntakeDocument(input: {
  supabase: ServiceClient;
  owner: ChatGptOwner;
  ai?: IntakeAiRunner;
  document: { id: string; tenantId: string; fileName: string };
  mimeType: string;
  bytes: ArrayBuffer;
  sourceSha256: string;
  renewLease: () => Promise<void>;
}) {
  const table = () => input.supabase.from("affaire_intake_document_transcriptions");
  const { data: existing, error: existingError } = await table().select("source_sha256,status,error_code,pages")
    .eq("document_id", input.document.id).eq("tenant_id", input.document.tenantId).maybeSingle();
  if (existingError) throw existingError;
  // A reading of the same content is kept, unless a failure stopped it (quota, access): that one is read again.
  if (!needsIntakeTranscription(existing, input.sourceSha256)) return { transcribed: false as const, reason: "already_read" };
  const plan = await planIntakeTranscription({ mimeType: input.mimeType, bytes: input.bytes });
  if (!plan) {
    // An unsuccessful PDF inspection must not erase a partial reading of the same bytes.
    if (existing && existing.source_sha256 !== input.sourceSha256) {
      await input.renewLease();
      const { error } = await table().delete().eq("document_id", input.document.id).eq("tenant_id", input.document.tenantId);
      if (error) throw error;
    }
    return { transcribed: false as const, reason: "nothing_to_read" };
  }

  const read: { page: number; text: string }[] = [];
  let errorCode: string | null = plan.pagesUninspected ? "PDF_INSPECTION_INCOMPLETE" : null;
  let override: Awaited<ReturnType<typeof assertLocalChatGptOverride>> | null = null;
  // Without a batch the key is never spent: a key default reads nothing and records why.
  if (!input.ai && !await intakeMayUsePlanWithoutBatch(input.owner)) {
    // No new reading is attempted: an earlier reading of the same bytes stays as it is rather than being replaced by none.
    if (existing?.source_sha256 === input.sourceSha256 && Array.isArray(existing.pages) && existing.pages.length > 0) {
      return { transcribed: false as const, reason: "profile_key" };
    }
    errorCode = INTAKE_PROFILE_KEY_ERROR;
  } else if (!input.ai) try {
    const credential = await getLocalChatGptCredential(input.owner);
    // The plan's calls require a model chosen in the profile, even when this reading names its own.
    if (!credential?.model) throw new StructuredAiError("AI_NOT_CONFIGURED", "Connectez votre forfait ChatGPT et choisissez un modèle.");
    override = await assertLocalChatGptOverride(input.owner, credential,
      { model: INTAKE_TRANSCRIPTION_MODEL, reasoningEffort: INTAKE_TRANSCRIPTION_REASONING_EFFORT });
  } catch (error) {
    if (input.owner.connection && error instanceof LocalChatGptConnectionWithdrawnError) throw error;
    errorCode = error instanceof LocalChatGptOverrideUnavailableError || error instanceof StructuredAiError ? failureCode(error) : "AI_AUTH_REQUIRED";
  }
  let receipt: IntakePersonalAiReceipt | undefined;
  let budgetStop: IntakeAiBudgetStopped | undefined;
  for (const page of override || input.ai ? plan.pages : []) {
    await input.renewLease();
    const file = await page.file();
    // A page too heavy to send is left unread; the next ones are still read.
    if (!file) {
      errorCode ??= "PAGE_TOO_LARGE";
      continue;
    }
    try {
      const options = {
        beforeSend: input.renewLease,
        prompt: buildIntakeTranscriptionPrompt({ fileName: input.document.fileName, page: page.page, pageCount: plan.pageCount }),
        schema: intakeTranscriptionAnswerSchema, files: [file], timeoutMs: INTAKE_TRANSCRIPTION_PAGE_TIMEOUT_MS,
        context: { promptVersion: INTAKE_TRANSCRIPTION_PROMPT_VERSION },
      };
      const answer = input.ai ? await input.ai.run("transcription", options)
        : await callLocalChatGptStructured(input.owner, options, undefined, override!);
      receipt = "receipt" in answer ? answer.receipt as IntakePersonalAiReceipt
        : { source: "chatgpt_plan", model: answer.model, reasoningEffort: answer.reasoningEffort };
      read.push({ page: page.page, text: answer.data.texte.trim() });
    } catch (error) {
      // The next pages would meet the same refusal (quota, access, model): the reading stops here.
      if (error instanceof IntakePayerAccessLost || error instanceof AffaireIntakeLeaseUnavailableError || error instanceof IntakeAiLedgerError ||
          ((input.ai || input.owner.connection) && error instanceof LocalChatGptConnectionWithdrawnError)) throw error;
      if (error instanceof IntakeAiBudgetStopped) {
        budgetStop = error;
        errorCode = "AI_KEY_CEILING";
        break;
      }
      errorCode = failureCode(error);
      console.error("Affaire intake transcription failed", { documentId: input.document.id, page: page.page, error_code: errorCode });
      break;
    }
  }

  await input.renewLease();
  // Keep the more complete result for the same bytes and its original receipt.
  if (existing?.source_sha256 === input.sourceSha256 && Array.isArray(existing.pages) && existing.pages.length > read.length) {
    if (budgetStop) throw budgetStop;
    if (errorCode) return { transcribed: false as const, reason: "more_complete_reading" };
  }
  const outcome = summarizeIntakeTranscription({ pagesNeeded: plan.pagesNeeded, pagesSkipped: plan.pagesSkipped, read, errorCode });
  const { error } = await table().upsert({
    tenant_id: input.document.tenantId, document_id: input.document.id, source_sha256: input.sourceSha256, ...outcome,
    model: receipt?.model ?? null,
    reasoning_effort: receipt?.reasoningEffort ?? null,
    ai_source: receipt?.source ?? null,
    prompt_version: INTAKE_TRANSCRIPTION_PROMPT_VERSION,
  }, { onConflict: "document_id" });
  if (error) throw error;
  if (budgetStop) throw budgetStop;
  return { transcribed: true as const, status: outcome.status };
}

/** Track deferred readings on this host for the preview. The database owns the reservation. */
export class IntakeRetryReadings {
  private readonly running = new Map<string, { version: string; token: symbol }>();

  claim(documentId: string, version: string) {
    if (this.running.get(documentId)?.version === version) return null;
    const token = Symbol(documentId);
    this.running.set(documentId, { version, token });
    return token;
  }

  isCurrent(documentId: string, token: symbol) {
    return this.running.get(documentId)?.token === token;
  }

  isRunning(documentId: string) {
    return this.running.has(documentId);
  }

  release(documentId: string, token: symbol) {
    if (this.isCurrent(documentId, token)) this.running.delete(documentId);
  }
}

// One registry per process: Next bundles each route apart, and the retry's server action and the preview's route each
// load their own copy of this module, which must see the same readings.
const REGISTRY = Symbol.for("mergeone.intakeRetryReadings");
const retryReadings: IntakeRetryReadings = ((globalThis as { [REGISTRY]?: IntakeRetryReadings })[REGISTRY] ??= new IntakeRetryReadings());

/** Whether a retry's reading of the piece still runs on this instance: its preview waits for it. */
export const isIntakeRetryReadingRunning = (documentId: string) => retryReadings.isRunning(documentId);

/**
 * « Relancer l’analyse » reads the piece's text again when it needs it: no
 * reading was recorded, the recorded one stopped on a failure (quota, access,
 * model) or read another content. The reading runs after the response, on the
 * ChatGPT plan of the member who asked for the analysis, as the analysis does;
 * its outcome is recorded on its own row and never changes the classification.
 * Returns whether a reading was scheduled.
 */
export async function scheduleIntakeTranscriptionAfterRetry(input: {
  /** The member's own client (their rights read the stored reading) and identity (their plan reads the piece). */
  projectId: string;
  context: { supabase: ServiceClient; userId: string; tenantId: string };
  document: { id: string; fileName: string }; mimeType: string; readBytes: () => Promise<ArrayBuffer>; sourceSha256: string;
  reservation: { updatedAt: string; finalIssues: string[] };
  readAi?: () => Promise<IntakeAiRunner>;
  defer?: (effect: () => Promise<void>) => void;
}) {
  const { context, document } = input;
  const owner = { userId: context.userId, tenantId: context.tenantId };
  let version = input.reservation.updatedAt;
  const reserved = (client: ServiceClient, update?: { issues: string[] } | { updated_at: string }) => {
    const documents = client.from("affaire_intake_documents");
    const query = update ? documents.update(update).select("updated_at") : documents.select("updated_at");
    return query.eq("tenant_id", owner.tenantId).eq("project_id", input.projectId).eq("id", document.id)
      .eq("updated_at", version).eq("upload_status", "uploaded").is("deletion_token", null).is("deleted_at", null);
  };
  const release = async (client: ServiceClient) => {
    const { error } = await reserved(client, { issues: input.reservation.finalIssues });
    if (error) throw error;
  };
  let token: symbol | null = null;
  let releaseHere = true;
  try {
    const { data: existing, error } = await context.supabase.from("affaire_intake_document_transcriptions")
      .select("source_sha256,error_code").eq("tenant_id", context.tenantId).eq("document_id", document.id).maybeSingle();
    if (error) {
      console.error("Affaire intake transcription state could not be read", { documentId: document.id });
      return false;
    }
    if (!needsIntakeTranscription(existing, input.sourceSha256)) return false;
    token = retryReadings.claim(document.id, version);
    if (!token) {
      releaseHere = false; // The callback for this reservation already owns its release.
      return false;
    }
    const reading = token;
    (input.defer ?? after)(async () => {
      const supabase = createServiceRoleClient();
      const stillActive = async () => {
        if (!retryReadings.isCurrent(document.id, reading)) throw new Error("A newer retry supersedes this reading.");
        // One paid page has a three-minute deadline. Extend the ten-minute reservation
        // between pages so a long, healthy reading never becomes reclaimable.
        const refresh = Date.now() - Date.parse(version) >= AFFAIRE_INTAKE_ANALYSIS_STALE_MS / 2;
        const current = await reserved(supabase, refresh ? { updated_at: new Date().toISOString() } : undefined).maybeSingle();
        if (current.error || !current.data) throw new Error("The piece changed during its reading.");
        version = current.data.updated_at;
        await requireIntakePayerRight(owner, input.projectId, supabase);
      };
      try {
        await stillActive();
        const ai = await input.readAi?.();
        const bytes = await input.readBytes();
        if (createHash("sha256").update(Buffer.from(bytes)).digest("hex") !== input.sourceSha256) {
          throw new Error("La source de la pièce a changé depuis son classement.");
        }
        await transcribeIntakeDocument({ supabase, owner, ai, mimeType: input.mimeType, bytes, sourceSha256: input.sourceSha256,
          renewLease: stillActive, document: { id: document.id, tenantId: owner.tenantId, fileName: document.fileName } });
      } catch (error) {
        if (error instanceof IntakeAiBudgetStopped) {
          input.reservation.finalIssues = [error.message, ...input.reservation.finalIssues].slice(0, 10);
        } else {
          console.error("Affaire intake transcription after a retry could not be recorded", { documentId: document.id });
        }
      } finally {
        retryReadings.release(document.id, reading);
        await release(supabase);
      }
    });
    releaseHere = false;
    return true;
  } finally {
    if (releaseHere) {
      if (token) retryReadings.release(document.id, token);
      await release(context.supabase);
    }
  }
}
