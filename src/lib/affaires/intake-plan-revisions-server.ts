import "server-only";

import { AFFAIRE_INTAKE_BUCKET, type IntakePlanRevisionProof } from "@/lib/affaires/intake";
import type { AffaireIntakeDocumentRow } from "@/lib/affaires/intake-rows";
import { readIntakeCover } from "./intake-cover";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { TAKEOFF_PAGE_TRIAGE_TEXT } from "@/lib/takeoff/page-triage-server";
import { readIndexedPlanFilename, readPlanTitleBlock } from "@/lib/takeoff/plan-revision-identity";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/types/database";
import { intakeDrawingNumber, isIntakePlanCandidate } from "./intake-plan-revisions";
import { INTAKE_TITLE_BLOCK_ITEMS, readLabelledTitleBlock } from "./intake-title-block";

const MAX_HISTORICAL_PDF_BYTES = 12 * 1024 * 1024;
const HISTORY_READ_CONCURRENCY = 3;
const MAX_HISTORICAL_READS = 6;

export async function readIntakePdfDeposit(file: File, timeoutMs = 2000) {
  const { proof, coverHint } = await readPlanIdentity(file, timeoutMs);
  if (proof === undefined) return;
  return { planRevisionProof: proof, ...(coverHint && { coverHint }) };
}

export async function readIntakePlanIdentity(file: File, timeoutMs = 2000): Promise<IntakePlanRevisionProof | undefined> {
  return (await readIntakePdfDeposit(file, timeoutMs))?.planRevisionProof;
}

type PlanIdentityRead = { proof: IntakePlanRevisionProof | undefined; complete: boolean; coverHint?: ReturnType<typeof readIntakeCover> };
const UNREAD: PlanIdentityRead = { proof: undefined, complete: false };

/** The identity of the first page, and whether its reading went to its end within the time limit. */
async function readPlanIdentity(file: File, timeoutMs: number): Promise<PlanIdentityRead> {
  const filename = readIndexedPlanFilename(file.name);
  const bytes = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer)).catch(() => null);
  if (!bytes) return UNREAD;
  // Read both corners from the same PDF items, under one deadline and one process.
  const pdf = await renderPdfPages(bytes, {
    ...TAKEOFF_PAGE_TRIAGE_TEXT, pages: [1], textItemOverflow: "truncate",
    alternateTextRegion: { x0: 0, y0: 0, x1: 1, y1: 0.25, maxChars: 2_000 },
    textItems: INTAKE_TITLE_BLOCK_ITEMS, limits: { maxPages: 1, timeoutMs, maxHeapMb: 384 },
  }).catch(() => null);
  const identity = planIdentity(pdf, filename);
  const first = pdf?.pages[0];
  if (!identity.complete || !first || !pdf) return identity;
  return { ...identity, coverHint: readIntakeCover(first, pdf.pageCount, identity.proof?.source === "title_block") };
}

function planIdentity(pdf: Awaited<ReturnType<typeof renderPdfPages>> | null, filename: ReturnType<typeof readIndexedPlanFilename>): PlanIdentityRead {
  const complete = pdf !== null && !pdf.timedOut;
  if ((pdf?.pageCount ?? 0) > 1) return { proof: null, complete };
  const first = pdf?.pages[0];
  let region = readPlanTitleBlock(first?.regionText ?? "");
  const full = readPlanTitleBlock(first?.text ?? "");
  const numbered = (value: string | null | undefined) => value && /\d/.test(value) ? intakeDrawingNumber(value) : null;
  if (!numbered(region?.number) && numbered(full?.number) && full?.revision) {
    // Alternative title blocks on the top edge are read spatially too. A body citation is not a cartouche.
    const title = readPlanTitleBlock(first?.alternateRegionText ?? "");
    if (title?.revision) region = title;
  }
  let fromBlock = false;
  if (!numbered(region?.number)) {
    // A3 and larger sheets: a classic labelled title block beyond the corner, read only when it is one block (TI-783).
    const block = readLabelledTitleBlock(first?.textItems);
    if (numbered(block?.number)) [region, fromBlock] = [block, true];
  }
  const regionNumber = numbered(region?.number);
  const fullNumber = numbered(full?.number);
  if (!regionNumber || !region?.number) {
    if (pdf?.timedOut) return UNREAD;
    return { proof: filename ? { source: "filename", identity: filename } : null, complete };
  }
  // The block reader decides its scope and index itself: a level it left out (its label outside the block) stays out.
  const corroborated = !fromBlock && regionNumber === fullNumber ? full : null;
  const titleIndex = region.revision ?? corroborated?.revision;
  const filenameIndex = regionNumber === numbered(filename?.number) ? filename?.revision : null;
  return { complete, proof: { source: "title_block", identity: {
    number: region.number,
    building: region.building ?? corroborated?.building ?? null,
    level: region.level ?? corroborated?.level ?? null,
    discipline: region.discipline ?? corroborated?.discipline ?? null,
    revision: titleIndex ?? filenameIndex ?? null,
  }, ...(!titleIndex && filenameIndex && { indexSource: "filename" }) } };
}

async function readOlderPlanIdentity(supabase: SupabaseClient<Database>, doc: AffaireIntakeDocumentRow): Promise<PlanIdentityRead> {
  if (!doc.storage_path) return UNREAD;
  try {
    const { data } = await supabase.storage.from(AFFAIRE_INTAKE_BUCKET).download(doc.storage_path, {}, { signal: AbortSignal.timeout(1_000) });
    return data ? await readPlanIdentity(new File([data], doc.file_name, { type: "application/pdf" }), 1_000) : UNREAD;
  } catch { return UNREAD; }
}

/**
 * Indexes read from the title block of older sheets, by stored file. Each read of the dossier recovered them within a
 * second: a read slowed past it came back without the index notice, and the comparison open on it closed (PLAN-INDICE).
 * A deposit's stored file is never rewritten (a new deposit has its own path), so the index its title block gave holds
 * for the process. Only an index the title block itself gave, from a reading that went to its end, is kept: a reading
 * cut short, a sheet without an index and an index taken from the file name are read again.
 */
// The dossier page and the intake API can load separate copies of this module
// in the same Next server. Only a confirmed index of an already authorized,
// immutable document may cross that boundary, never a request or a signed URL.
const INDEXES = Symbol.for("mergeone.intake.titleBlockIndexes.v1");
const titleBlockIndexes = ((globalThis as {
  [INDEXES]?: Map<string, IntakePlanRevisionProof>;
})[INDEXES] ??= new Map());
const MAX_TITLE_BLOCK_INDEXES = 1_000;

async function readOlderPlanIdentityOnce(supabase: SupabaseClient<Database>, doc: AffaireIntakeDocumentRow) {
  const key = JSON.stringify([doc.tenant_id, doc.project_id, doc.id, doc.storage_path, doc.size_bytes,
    doc.content_sha256, doc.plan_copy_generation]);
  const known = titleBlockIndexes.get(key);
  if (known) return known;
  const { proof, complete } = await readOlderPlanIdentity(supabase, doc);
  // Another read may have finished while this download or render timed out.
  const confirmed = titleBlockIndexes.get(key);
  if (confirmed) return confirmed;
  if (complete && proof?.source === "title_block" && proof.identity.revision && !proof.indexSource) {
    if (titleBlockIndexes.size >= MAX_TITLE_BLOCK_INDEXES) {
      titleBlockIndexes.delete(titleBlockIndexes.keys().next().value!);
    }
    titleBlockIndexes.set(key, proof);
  }
  return proof;
}

/** Recover older local sheets in the read, without changing analysis or brief input versions. */
export async function withLegacyIntakePlanIdentities(supabase: SupabaseClient<Database>, documents: AffaireIntakeDocumentRow[]) {
  const latest = documents.findLast((doc) => isIntakePlanCandidate(doc) && (doc.extracted_metadata.planRevisionProof?.identity.revision ||
    (doc.extracted_metadata.planRevisionProof === undefined && readIndexedPlanFilename(doc.file_name)?.revision)));
  if (!latest) return documents;
  const priority = (doc: AffaireIntakeDocumentRow) => {
    return Number(doc.document_kind === "plans") * 2 + Number(!readIndexedPlanFilename(doc.file_name)?.revision);
  };
  const candidates = documents.filter((doc) => doc.created_at <= latest.created_at && isIntakePlanCandidate(doc)
    && doc.extracted_metadata.planRevisionProof === undefined && doc.size_bytes <= MAX_HISTORICAL_PDF_BYTES)
    .map((doc) => ({ doc, priority: priority(doc) }))
    .sort((a, b) => b.priority - a.priority || a.doc.created_at.localeCompare(b.doc.created_at))
    .slice(0, MAX_HISTORICAL_READS);
  if (!candidates.length) return documents;
  const proofs = new Map<string, IntakePlanRevisionProof>();
  for (let index = 0; index < candidates.length; index += HISTORY_READ_CONCURRENCY) {
    await Promise.all(candidates.slice(index, index + HISTORY_READ_CONCURRENCY).map(async ({ doc }) => {
      const planRevisionProof = await readOlderPlanIdentityOnce(supabase, doc);
      if (planRevisionProof !== undefined) proofs.set(doc.id, planRevisionProof);
    }));
  }
  return documents.map((doc) => proofs.has(doc.id) ? {
    ...doc, extracted_metadata: { ...doc.extracted_metadata, planRevisionProof: proofs.get(doc.id) },
  } : doc);
}
