import { z } from "zod";

import { takeoffResponseCountSchema as count, takeoffResponseUuidSchema as uuid } from "@/lib/takeoff/response-contracts";
import { PIPE_NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { euroCents, lookFailureSchema } from "./contracts";
import { CHECK_OBJECTS, DOUBT_KINDS } from "./reader";

/** The check of a measured drawing, as the server and the screen exchange it. Apart from the card's: its screen loads none of this. */

/** The price of one page of a finished reading, or its check, for the key and the ceiling that were shown. `lastCheckId`, as it was shown: one that ended well since is not paid for again. */
export const drawingCheckRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preview"), vectorPageId: uuid }),
  z.strictObject({ action: z.literal("launch"), vectorPageId: uuid, intentKey: uuid, expectedConnectionId: uuid, ceilingEuroCents: euroCents, lastCheckId: uuid.nullable() }),
]);
export type DrawingCheckLaunch = Omit<Extract<z.infer<typeof drawingCheckRequestSchema>, { action: "launch" }>, "action">;

/** `connectionId`: the member's Claude key, null without one. `lastCheckId`: the last check of the page that ended well, the one the list says. A page without a price is a refusal, with its sentence. */
export const drawingCheckPreviewSchema = z.strictObject({ connectionId: uuid.nullable(), estimateEuroCents: euroCents, ceilingEuroCents: euroCents, lastCheckId: uuid.nullable() });
export type DrawingCheckPreview = z.infer<typeof drawingCheckPreviewSchema>;

const metres = z.number().nonnegative();
/** A question for the member. `strokes`: places in the line's own `segments_m`. `metres` is null where the length kept is more than there is to take away. */
const drawingDoubtSchema = z.strictObject({
  kind: z.enum(DOUBT_KINDS),
  seen: z.array(z.enum(CHECK_OBJECTS)).min(1).optional(),
  network: z.enum(PIPE_NETWORK_CODES).optional(),
  lines: z.array(z.strictObject({ id: uuid, metres: metres.nullable(), strokes: z.array(z.number().int().nonnegative()).min(1) })).min(1),
});
export type DrawingDoubtView = z.infer<typeof drawingDoubtSchema>;

/** The last check asked of a page of the reading. `found`: what the last one that ended well, `lastCheckId`, still says today, even if another is under way or failed since. */
export const drawingCheckViewSchema = z.strictObject({
  id: uuid, vectorPageId: uuid,
  state: z.enum(["preparing", "sent", "done", "failed"]),
  failure: lookFailureSchema.nullable(),
  costEuroCents: count.nullable(),
  lastCheckId: uuid.nullable(),
  found: z.strictObject({
    doubts: z.array(drawingDoubtSchema),
    /** More than half of the length is still in doubt: nothing is listed, `changed` and `waiting` are 0, and `others` is every doubt. */
    tooMany: z.boolean(),
    /** Doubts that no longer hold, or whose lines were accepted since. */
    changed: count,
    /** Doubts that hold but wait: the reading already shows ten longer ones. */
    waiting: count,
    /** Doubts that are not listed, as they were when the sheet was checked. */
    others: z.strictObject({ count, metres }),
    /** `shown`: the water and gas on the pictures, lines only proposed included. */
    lengths: z.strictObject({ shown: metres, asked: metres, unsure: metres }),
  }).nullable(),
});
export type DrawingCheckView = z.infer<typeof drawingCheckViewSchema>;

/** The check that was started, or that this same intention had started: the screen waits for it in the list. */
export const drawingCheckLaunchedSchema = z.strictObject({ id: uuid });
