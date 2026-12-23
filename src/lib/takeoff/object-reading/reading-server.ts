import "server-only";

import { headers } from "next/headers";
import { after } from "next/server";

import { assertLocalChatGptHost } from "@/lib/ai/chatgpt-local-auth";
import { NANO_USD_PER_CENT, usdCentsForEuros } from "@/lib/ai/request-ceilings";
import { mapSupabaseError } from "@/lib/http/api-response";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { objectReadingError, objectReadingFailure, type ObjectReadingAccess } from "./access-server";
import { sealedObjectBookSchema, type ObjectReadingCommand, type ObjectReadingLaunch, type ObjectReadingPreview, type ObjectReadingSheet, type ObjectReadingStatus } from "./contracts";
import { confirmObjectReadingPayment, estimateEuroCents, offerObjectReadingPayment, readObjectReadingPayment, sealObjectReadingPayment } from "./payment-server";
import { OBJECT_PROMPT_VERSION } from "./prompt";
import { OBJECT_READER } from "./reader";
import { publishAsked, readObjectPostes, readStored, unpublished } from "./publish-server";
import { runObjectReading, type ObjectReadingRun } from "./run-server";
import { prepareObjectReading, reopenObjectReading } from "./sheet-server";
import { frameOf, isInterrupted, objectReadingFile, objectReadingStatus, type StoredReading, type StoredTile } from "./status";

const READ_FAILURE = "Impossible de lire cette lecture.";
/** What a reading is made with. Another one is another reading: it never ends this one. */
const READER = { provider: OBJECT_READER.provider, model: OBJECT_READER.model, effort: OBJECT_READER.effort, promptVersion: OBJECT_PROMPT_VERSION };

/** The key is on this machine only, and so is what reads: asked before anything is written. */
async function assertReadHere() {
  const asked = await headers();
  try {
    assertLocalChatGptHost(asked.get("host"), asked.get("x-forwarded-proto"));
  } catch {
    throw objectReadingError("TAKEOFF_OBJECTS_NOT_LOCAL");
  }
}

/** The reading outlives the request, and the screen that asked for it. */
const readAfterwards = (run: ObjectReadingRun) => after(() => runObjectReading(run));

/** With the member's own session: what they may not see is not found. */
const readOwn = ({ context, scope }: ObjectReadingAccess, readingId: string) => readStored(context.supabase, scope, readingId);

export async function readObjectReading(access: ObjectReadingAccess, readingId: string): Promise<ObjectReadingStatus> {
  const { reading, tiles } = await readOwn(access, readingId);
  return objectReadingStatus(reading, tiles, { userId: access.context.userId, now: Date.now(), postes: await readObjectPostes(access, readingId) });
}

/** The reading of a sheet that is not ended, else the last one that did, whoever launched it: where a screen opened anew starts from. */
export async function readLatestObjectReading(access: ObjectReadingAccess, { sha256, page }: ObjectReadingSheet): Promise<ObjectReadingStatus | null> {
  const { data, error } = await access.context.supabase.from("takeoff_object_readings").select("id").eq("tenant_id", access.context.tenantId)
    .eq("project_id", access.project.id).eq("plan_content_sha256", sha256).eq("page", page).order("finished_at", { ascending: false, nullsFirst: true }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return data && readObjectReading(access, data.id);
}

export async function readObjectReadingFile(access: ObjectReadingAccess, readingId: string, document: string) {
  const { reading, tiles } = await readOwn(access, readingId);
  return objectReadingFile(reading, tiles, document);
}

/** What a reading already there still needs to go on: who launched it, on their computer, and what read it so far. */
async function assertMayGoOn({ scope }: ObjectReadingAccess, reading: StoredReading) {
  if (reading.created_by !== scope.userId) throw objectReadingError("TAKEOFF_OBJECTS_NOT_PAYER");
  await assertReadHere();
  const madeWith = reading.reader as Record<string, unknown>;
  if (Object.entries(READER).some(([name, value]) => madeWith[name] !== value)) throw objectReadingError("TAKEOFF_OBJECTS_READER_CHANGED");
}
const reopen = (access: ObjectReadingAccess, reading: StoredReading, tiles: readonly StoredTile[]) => reopenObjectReading(access,
  { planFileId: reading.plan_file_id, sha256: reading.plan_content_sha256, page: reading.page }, sealedObjectBookSchema.parse(reading.book),
  tiles.map((tile) => ({ tile: tile.tile, frame: frameOf(tile), denominator: tile.denominator, state: tile.state })));

/** `readingId`: the price of a reading already there, that its own book and zones make: the affaire's may no longer be read at all. */
export async function previewObjectReading(access: ObjectReadingAccess, { readingId, ...at }: { planFileId: string; page: number; readingId?: string }): Promise<ObjectReadingPreview> {
  if (readingId) {
    const { reading, tiles } = await readOwn(access, readingId);
    await assertMayGoOn(access, reading);
    const { bookRevision, examples, estimate } = await reopen(access, reading, tiles);
    return { planFileId: reading.plan_file_id, page: reading.page, bookRevision, examples: examples.length, ...await offerObjectReadingPayment(access, estimate),
      tiles: tiles.map((tile) => ({ tile: tile.tile, frame: [...frameOf(tile)], denominator: tile.denominator, state: tile.state === "blank" ? "blank" : "waiting" })) };
  }
  await assertReadHere();
  const { book, tiles, examples, estimate } = await prepareObjectReading(access, at);
  return { planFileId: at.planFileId, page: at.page, bookRevision: book.revision, tiles: tiles.map((tile) => ({ ...tile, frame: [...tile.frame] })), examples: examples.length,
    ...await offerObjectReadingPayment(access, estimate) };
}

/**
 * Starts what the preview showed. Sent again with the same intention and the same ceiling, it gives the same reading and
 * starts nothing, whatever changed in between: it is already being read and paid. With another ceiling, the database
 * refuses it.
 */
export async function launchObjectReading(access: ObjectReadingAccess, launch: ObjectReadingLaunch): Promise<ObjectReadingStatus> {
  const { service, scope } = access;
  const known = await service.from("takeoff_object_readings").select("id").match({ project_id: scope.projectId, intent_key: launch.intentKey,
    created_by: scope.userId, plan_file_id: launch.planFileId, page: launch.page, book_revision: launch.bookRevision,
    launch_ceiling_nano_usd: usdCentsForEuros(launch.ceilingEuroCents) * NANO_USD_PER_CENT }).maybeSingle();
  if (known.error) throw mapSupabaseError(known.error, READ_FAILURE);
  if (known.data) return readObjectReading(access, known.data.id);
  await assertReadHere();
  const payment = await confirmObjectReadingPayment(access, launch);
  const { book, sheet, tiles, examples, estimate } = await prepareObjectReading(access, launch);
  if (book.revision !== launch.bookRevision) throw objectReadingError("TAKEOFF_OBJECTS_BOOK_CHANGED");
  // Another scale is another cutting: more zones than those the ceiling was offered for.
  if (estimateEuroCents(estimate) !== launch.estimateEuroCents) throw objectReadingError("TAKEOFF_OBJECTS_SHEET_CHANGED");
  await sealObjectReadingPayment(access, payment);
  const { data, error } = await service.rpc("start_takeoff_object_reading", {
    p_tenant: scope.tenantId, p_project: scope.projectId, p_actor: scope.userId, p_intent: launch.intentKey, p_mandate: payment.id,
    p_plan_file: sheet.planFileId, p_sha256: sheet.sha256, p_page: sheet.page, p_page_width: sheet.size.width, p_page_height: sheet.size.height,
    p_book_revision: launch.bookRevision, p_reader: READER, p_tiles: tiles.map((tile) => ({ ...tile, frame: [...tile.frame] })),
    p_estimate: Math.ceil(estimate.expectedNanoUsd), p_module_default: takeoffModuleDefault(),
  });
  if (error) throw objectReadingFailure(error, "Impossible de lancer la lecture.");
  const [started] = data;
  if (!started.replayed) readAfterwards({ readingId: started.reading_id, lease: started.lease_token, scope, payment, sheet, examples, named: null });
  return readObjectReading(access, started.reading_id);
}

/** « Arrêter », « Reprendre », « Relire » and « Proposer ». What was read is kept, and never asked again. */
export async function commandObjectReading(access: ObjectReadingAccess, readingId: string, command: ObjectReadingCommand): Promise<ObjectReadingStatus> {
  const { service, scope } = access;
  // The database's functions know the reading only: this is where it is checked to be this affaire's.
  const { reading, tiles } = await readOwn(access, readingId);
  if (command.action === "stop") {
    const { error } = await service.rpc("stop_takeoff_object_reading", { p_reading: readingId, p_actor: scope.userId });
    if (error) throw objectReadingFailure(error, "Impossible d’arrêter la lecture.");
    // The process that reads proposes what it found once it has ended: here nobody does any more.
    if (isInterrupted(reading, Date.now())) await publishAsked(access, readingId).catch((failure: unknown) => unpublished(readingId, failure));
    return readObjectReading(access, readingId);
  }
  if (command.action === "publish") {
    await publishAsked(access, readingId, command.again);
    return readObjectReading(access, readingId);
  }
  await assertMayGoOn(access, reading);
  const { data: sealed, error: sealedError } = await service.from("takeoff_object_readings").select("mandate_id").eq("id", readingId).single();
  if (sealedError) throw mapSupabaseError(sealedError, READ_FAILURE);
  const payment = command.payment ? await confirmObjectReadingPayment(access, command.payment) : await readObjectReadingPayment(access, sealed.mandate_id);
  const { sheet, examples } = await reopen(access, reading, tiles);
  if (command.payment) await sealObjectReadingPayment(access, payment);
  const named = command.action === "reread" ? command.tiles : null;
  const { data: lease, error } = await service.rpc("claim_takeoff_object_reading", { p_reading: readingId, p_actor: scope.userId,
    p_tiles: named ?? [], ...(command.payment && { p_mandate: payment.id }) });
  if (error) throw objectReadingFailure(error, "Impossible de reprendre la lecture.");
  readAfterwards({ readingId, lease, scope, payment, sheet, examples, named });
  return readObjectReading(access, readingId);
}
