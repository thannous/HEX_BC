import "server-only";

import { setTimeout as delay } from "node:timers/promises";
import { PDF_CROP_LIMITS, type PdfCropImage } from "@/lib/pdf/page-render-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import type { TakeoffPaymentScope } from "@/lib/takeoff/payment-mandate-server";
import type { Database } from "@/types/database";
import { readTileAnswer } from "./answer";
import { objectBookSchema, objectReadingRefusal, objectTileAnswerSchema, sealedObjectBookSchema, type ObjectReadingStop, type ObjectTileAnswer } from "./contracts";
import { tilePicture, type NormalBox, type TilePicture } from "./grid";
import { openAiTileReader } from "./openai-reader";
import type { ObjectReadingPayment } from "./payment-server";
import { drawPictures, zoneState } from "./pictures";
import { tileParts, zoneCodes } from "./prompt";
import { publishObjectReading, unpublished } from "./publish-server";
import { leastBoundNanoUsd, OBJECT_READER, TileRefusal, tokensOf } from "./reader";
import { sealedBookParts, sheetMasks, withMasksSince, type DrawnExample, type ReadingSheet } from "./sheet-server";

/**
 * Reads the zones of a sheet that still wait, on this machine, after the request that started it has been answered: one
 * alone first, so that the provider keeps the book for the others, then six at a time. Each zone is drawn, allowed (the
 * switch, the payer, the money left), counted, reserved, sent once, and saved with what it cost in one write. The
 * database holds the truth: this process can end anywhere, and whoever resumes sends only what still waits. At the end,
 * what was found is proposed on the postes.
 */
export type ObjectReadingRun = {
  readingId: string; lease: string; scope: TakeoffPaymentScope; payment: ObjectReadingPayment;
  sheet: ReadingSheet; examples: readonly DrawnExample[];
  /** « Relire »: these zones and no other. Null: every zone that waits. */
  named: readonly number[] | null;
};

/** Between two tries when the provider refuses, does not answer or loses an answer; and how many before the reading stops. */
const PAUSE_MS = { least: 20_000, most: 60_000 } as const;
const PAUSES = 3;
/**
 * The database may have recorded a call whose response was lost: the same one is repeated, it changes nothing twice. For
 * three minutes in all: when the network goes away, the answers received and paid wait here for it to come back. They are
 * still taken when someone resumed the reading meanwhile.
 */
const RETRY_DELAYS_MS = [0, 500, 1_000, 2_000, 5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 30_000, 30_000];

type Zone = { tile: number; picture: TilePicture; code: string };
type Functions = Database["public"]["Functions"];
type Settlement = Omit<Functions["settle_takeoff_object_tile"]["Args"], "p_reading" | "p_lease" | "p_tile">;
/** Thrown before a call leaves: it was refused, and its zone already has its place. */
class NotSent extends Error {}

export async function runObjectReading({ readingId, lease, scope, payment, sheet, examples, named }: ObjectReadingRun) {
  const service = createServiceRoleClient();
  const reader = openAiTileReader(scope, payment.mandate);
  let stop: ObjectReadingStop | null = null;
  const halt = (reason: ObjectReadingStop) => { stop ??= reason; };

  async function inDatabase<T>(call: () => PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
    let failure: { message: string } | null = null;
    for (const pause of RETRY_DELAYS_MS) {
      if (pause > 0) await delay(pause);
      const { data, error } = await call();
      if (!error) return data;
      failure = error;
      // Its answer, not a fault: asked again, it would be the same.
      if (objectReadingRefusal(error.message)) break;
    }
    throw new Error(`The reading could not be recorded: ${failure?.message}`);
  }

  /** The zones without their final answer yet; those to send; the pictures drawn and still to be used. */
  const left = new Set<number>(), queue: Zone[] = [];
  const pictures = new Map<number, { image: PdfCropImage; droppedImages: number }>();
  const over = ({ tile }: Zone) => { left.delete(tile); pictures.delete(tile); };
  /** The calls reserved and not settled; how many were settled. */
  const sent = new Set<Promise<void>>();
  let settledCalls = 0, pauseMs = 0, pauses = 0, bookKept = false;

  const unavailable = (retryAt: string | null = null) => {
    const asked = retryAt ? Date.parse(retryAt) - Date.now() : 0;
    pauseMs = Math.max(pauseMs, PAUSE_MS.least, Math.min(asked, PAUSE_MS.most));
  };

  /** Asks the ledger whether this zone may go, and holds `bound` when given. Null: not now, and `zone` has its place. */
  async function allowed(zone: Zone, bound?: { nanoUsd: number; tokens: number }) {
    while (!stop) {
      const row = (await inDatabase(() => service.rpc("reserve_takeoff_object_tile", { p_reading: readingId, p_lease: lease, p_tile: zone.tile,
        p_module_default: takeoffModuleDefault(), ...(bound && { p_bound: bound.nanoUsd, p_tokens: bound.tokens }) })))?.[0];
      switch (row?.reason) {
        case null: return row;
        // This very reservation, whose response was lost.
        case "IN_FLIGHT": if (bound) return row; break;
        case "ALREADY_READ": case "ATTEMPTS_SPENT": case "UNREAD": over(zone); return null;
        // Asked again once a call on its way has given back what it did not use: it may just have.
        case "CAPACITY_HELD": if (sent.size > 0) await Promise.race(sent); continue;
        // Prepared for more than what the other zones left: once more, for less.
        case "BUDGET_EXHAUSTED": if (bound && row.remaining_nano_usd > 0) { queue.push(zone); return null; } halt("BUDGET_EXHAUSTED"); return null;
        case "STOPPED": halt("PERSON"); return null;
        case "DISABLED": case "PAYER_NOT_ELIGIBLE": case "PLAN_REPLACED": case "CALL_OVER_BOUND": halt(row.reason); return null;
      }
      // LEASE_LOST included: the database takes nothing more from this process.
      halt("FAILED");
    }
    return null;
  }

  async function settle(zone: Zone, settlement: Settlement) {
    const state = await inDatabase(() => service.rpc("settle_takeoff_object_tile", { p_reading: readingId, p_lease: lease, p_tile: zone.tile, ...settlement }));
    if (!state) halt("FAILED");
    else if (state !== "waiting") over(zone);
    return state;
  }

  /**
   * The ledger, asked after `settledBefore` calls, left too little for this zone: it waits for those on their way to give
   * back what they did not use. With none since then, nothing more will come.
   */
  async function waitForRoom(zone: Zone, settledBefore: number) {
    if (sent.size > 0) await Promise.race(sent);
    else if (settledCalls === settledBefore) return halt("BUDGET_EXHAUSTED");
    queue.push(zone);
  }

  async function refused(zone: Zone, { reason, retryAt }: TileRefusal, settledBefore: number) {
    if (reason === "ceiling") return waitForRoom(zone, settledBefore);
    if (reason === "busy") {
      unavailable(retryAt);
      queue.push(zone);
    } else if (reason === "rejected") {
      await settle(zone, { p_state: "unread", p_unread_reason: "refused" });
      // Nothing was read beside it: the others may well be refused too, and keep their turn.
      if (!bookKept) halt("REQUEST_REJECTED");
    } else halt(reason === "credit" ? "KEY_EMPTY" : reason === "reduced" ? "PICTURE_REDUCED" : "KEY_REFUSED");
  }

  async function read() {
    const [reading, tiles] = await Promise.all([
      inDatabase(() => service.from("takeoff_object_readings").select("book").eq("id", readingId).single()),
      inDatabase(() => service.from("takeoff_object_reading_tiles").select("tile, frame, denominator, state").eq("reading_id", readingId).order("tile")),
    ]);
    const book = sealedObjectBookSchema.parse(reading?.book);
    const kinds = book.kinds.filter(({ enabled }) => enabled).map(({ key }) => key);
    const codes = zoneCodes(readingId, tiles?.length ?? 0);
    const waiting = (tiles ?? []).filter(({ state }) => state === "waiting");
    for (const { tile } of waiting) left.add(tile);
    const zones = waiting.filter(({ tile }) => named?.includes(tile) ?? true).map(({ tile, frame, denominator }): Zone => (
      { tile, code: codes[tile], picture: tilePicture({ frame: frame as unknown as NormalBox, denominator }, sheet.size) }));
    if (zones.length === 0) return;
    queue.push(...zones);

    const bookParts = sealedBookParts(book, examples);
    /** Asked for each drawing: what a person masks while the sheet is read, or before it is resumed, holds from there on. */
    async function masksNow() {
      const now = await inDatabase(() => service.from("takeoff_object_books").select("masks").eq("project_id", scope.projectId).maybeSingle());
      return sheetMasks(withMasksSince(book, objectBookSchema.shape.masks.parse(now?.masks ?? [])), sheet);
    }
    // Opening a heavy plan takes longer than drawing a zone of it: the zones are drawn several at a time, in the order
    // they are sent, and the next ones while these are read. Never two drawings at once: each may take a gigabyte.
    const batches: Promise<void>[] = [];
    const drawBatch = (index: number) => {
      const own = zones.slice(index * PDF_CROP_LIMITS.count, (index + 1) * PDF_CROP_LIMITS.count);
      if (own.length === 0) return;
      batches[index] ??= (batches[index - 1] ?? Promise.resolve()).then(async () => {
        const { images, droppedImages } = await drawPictures(sheet.pdf, sheet.page, own, await masksNow());
        own.forEach(({ tile }, i) => pictures.set(tile, { image: images[i], droppedImages }));
      });
      // Said by the zone that needs it, if one ever does.
      batches[index].catch(() => undefined);
    };
    async function pictureOf(zone: Zone) {
      const index = Math.floor(zones.indexOf(zone) / PDF_CROP_LIMITS.count);
      drawBatch(index);
      drawBatch(index + 1);
      await batches[index];
      return pictures.get(zone.tile)!;
    }

    async function readZone(zone: Zone) {
      const { image, droppedImages } = await pictureOf(zone);
      const state = zoneState(image, droppedImages);
      if (state !== "waiting") {
        await settle(zone, state === "blank" ? { p_state: state } : { p_state: "unread", p_unread_reason: state });
        return;
      }

      const parts = [...bookParts, ...tileParts(zone.picture, image.data)];
      // Asked after the drawing, just before the picture leaves: counting its tokens already sends it.
      const settledBefore = settledCalls, room = await allowed(zone);
      if (!room) return;
      if (room.remaining_nano_usd < leastBoundNanoUsd(tokensOf(parts))) return waitForRoom(zone, settledBefore);
      let callId: string | null = null, settled = () => {};
      try {
        const { call, boundNanoUsd, boundTokens } = await reader.prepare(parts, kinds, room.remaining_nano_usd);
        const reply = await reader.execute(call, async () => {
          const reserved = await allowed(zone, { nanoUsd: boundNanoUsd, tokens: boundTokens });
          if (!reserved) throw new NotSent();
          callId = reserved.call_id;
          const onItsWay = new Promise<void>((resolve) => {
            settled = () => { sent.delete(onItsWay); settledCalls += 1; resolve(); };
          });
          sent.add(onItsWay);
        });
        const answer: ObjectTileAnswer = objectTileAnswerSchema.parse({ code: zone.code, text: reply.text, complete: reply.complete,
          picture: { width: zone.picture.width, height: zone.picture.height, frame: zone.picture.framePx } });
        const outcome = readTileAnswer(answer, { code: zone.code, kinds, width: zone.picture.width, height: zone.picture.height });
        const state = await settle(zone, { p_state: outcome.state, p_call: callId!, p_answer: answer, p_cost: reply.costNanoUsd ?? undefined, p_tokens: reply.tokens ?? undefined,
          ...(outcome.state === "unread" && { p_unread_reason: outcome.reason }) });
        // Its one automatic second attempt.
        if (state === "waiting") queue.push(zone);
        if (reply.text === null) unavailable();
        else [bookKept, pauses] = [true, 0];
      } catch (error) {
        if (error instanceof NotSent) return;
        if (!(error instanceof TileRefusal)) throw error;
        // Refused by the provider once reserved: free, the zone waits as if it had never been sent.
        if (callId) await settle(zone, { p_state: "unread", p_unread_reason: "lost", p_call: callId, p_cost: 0, p_tokens: 0 });
        await refused(zone, error, settledBefore);
      } finally {
        settled();
      }
    }

    const active = new Set<Promise<void>>();
    for (;;) {
      while (!stop && pauseMs === 0 && queue.length > 0 && active.size < (bookKept ? OBJECT_READER.parallel : 1)) {
        const task = readZone(queue.shift()!).catch(failed).finally(() => active.delete(task));
        active.add(task);
      }
      if (active.size > 0) await Promise.race(active);
      else if (stop || queue.length === 0) return;
      else if (pauses === PAUSES) return halt("PROVIDER_BUSY");
      else {
        pauses += 1;
        await delay(pauseMs);
        // One alone again: the book may no longer be kept, and the provider may still refuse.
        [pauseMs, bookKept] = [0, false];
      }
    }
  }

  function failed(error: unknown) {
    console.error("takeoff.object_reading.failed", { readingId, message: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
    halt("FAILED");
  }

  const complete = await read().then(() => left.size === 0, (error: unknown) => { failed(error); return false; });
  await inDatabase(() => service.rpc("finish_takeoff_object_reading", { p_reading: readingId, p_lease: lease,
    // Without a reason, the zones named were read, and the others still wait as the person left them.
    ...(complete ? { p_state: "done" } : { p_state: "stopped", p_reason: stop ?? "PERSON" }) })).catch(failed);
  await publishObjectReading({ service, scope }, readingId, { geometry: async () => sheet.geometry }).catch((error: unknown) => unpublished(readingId, error));
}
