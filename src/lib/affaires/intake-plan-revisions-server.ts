import "server-only";

import { AFFAIRE_INTAKE_BUCKET, type IntakePlanRevisionProof } from "@/lib/affaires/intake";
import type { AffaireIntakeDocumentRow } from "@/lib/affaires/intake-rows";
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

export async function readIntakePlanIdentity(file: File, timeoutMs = 2000): Promise<IntakePlanRevisionProof | undefined> {
  const filename = readIndexedPlanFilename(file.name);
  const started = performance.now();
  const bytes = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer)).catch(() => null);
  if (!bytes) return undefined;
  type Options = Parameters<typeof renderPdfPages>[1];
  const read = (textRegion: NonNullable<Options["textRegion"]>, remaining: number, textItems?: Options["textItems"]) => renderPdfPages(bytes, {
    ...TAKEOFF_PAGE_TRIAGE_TEXT, pages: [1], textItemOverflow: "truncate",
    textRegion, textItems, limits: { maxPages: 1, timeoutMs: remaining, maxHeapMb: 384 },
  }).catch(() => null);
  const pdf = await read(TAKEOFF_PAGE_TRIAGE_TEXT.textRegion, timeoutMs, INTAKE_TITLE_BLOCK_ITEMS);
  if ((pdf?.pageCount ?? 0) > 1) return null;
  const first = pdf?.pages[0];
  let region = readPlanTitleBlock(first?.regionText ?? "");
  const full = readPlanTitleBlock(first?.text ?? "");
  const numbered = (value: string | null | undefined) => value && /\d/.test(value) ? intakeDrawingNumber(value) : null;
  const remaining = Math.floor(timeoutMs - (performance.now() - started));
  if (!numbered(region?.number) && numbered(full?.number) && full?.revision && remaining >= 250) {
    // Alternative title blocks on the top edge are read spatially too. A body citation is not a cartouche.
    const upper = await read({ x0: 0, y0: 0, x1: 1, y1: 0.25, maxChars: 2_000 }, remaining);
    if (upper?.timedOut && !upper.pages.length) return undefined;
    const title = readPlanTitleBlock(upper?.pages[0]?.regionText ?? "");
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
    if (pdf?.timedOut) return undefined;
    return filename ? { source: "filename", identity: filename } : null;
  }
  // The block reader decides its scope and index itself: a level it left out (its label outside the block) stays out.
  const corroborated = !fromBlock && regionNumber === fullNumber ? full : null;
  const titleIndex = region.revision ?? corroborated?.revision;
  const filenameIndex = regionNumber === numbered(filename?.number) ? filename?.revision : null;
  return { source: "title_block", identity: {
    number: region.number,
    building: region.building ?? corroborated?.building ?? null,
    level: region.level ?? corroborated?.level ?? null,
    discipline: region.discipline ?? corroborated?.discipline ?? null,
    revision: titleIndex ?? filenameIndex ?? null,
  }, ...(!titleIndex && filenameIndex && { indexSource: "filename" }) };
}

async function readOlderPlanIdentity(supabase: SupabaseClient<Database>, doc: AffaireIntakeDocumentRow) {
  if (!doc.storage_path) return undefined;
  try {
    const { data } = await supabase.storage.from(AFFAIRE_INTAKE_BUCKET).download(doc.storage_path, {}, { signal: AbortSignal.timeout(1_000) });
    return data ? await readIntakePlanIdentity(new File([data], doc.file_name, { type: "application/pdf" }), 1_000) : undefined;
  } catch { return undefined; }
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
      const planRevisionProof = await readOlderPlanIdentity(supabase, doc);
      if (planRevisionProof !== undefined) proofs.set(doc.id, planRevisionProof);
    }));
  }
  return documents.map((doc) => proofs.has(doc.id) ? {
    ...doc, extracted_metadata: { ...doc.extracted_metadata, planRevisionProof: proofs.get(doc.id) },
  } : doc);
}
