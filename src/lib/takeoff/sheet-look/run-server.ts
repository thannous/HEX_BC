import "server-only";

import type { ClaudePart, ClaudeReply } from "@/lib/ai/access/claude-api";
import { boundClaudeRequest } from "@/lib/ai/access/claude-pricing";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { jsonbTextBytes } from "@/lib/takeoff/rules/jsonb-size";
import type { Database, Json } from "@/types/database";
import { readCardAnswer } from "./card-answer";
import { drawCard } from "./card-request-server";
import { readCheckAnswer } from "./check-answer";
import { drawCheck, type CheckPlan } from "./check-request-server";
import { lookFailureOf } from "./claude-reader";
import { inDatabase } from "./database-server";
import type { PlannedRequest } from "./planned-request";
import type { CARD_ARRIVED, LookFailure, SheetLookReader } from "./reader";
import type { CardSheet } from "./sheet-server";

/** A look that was started, and the token of the one process that asks it. */
export type StartedLook = { lookId: string; runToken: string };
export type SheetCardRun = StartedLook & { pdf: Uint8Array } & Pick<CardSheet, "card" | "isLeftOut">;
/** What a look asks: how its pictures are drawn, and what is kept of its answer. */
type Asked = { request: PlannedRequest["request"]; draw: () => Promise<ClaudePart[] | null>; read: (text: string) => Json | null; isLeftOut: () => Promise<boolean> };

type End = Omit<Database["public"]["Functions"]["finish_takeoff_sheet_look"]["Args"], "p_look" | "p_run" | "p_failure"> & { p_failure?: LookFailure | typeof CARD_ARRIVED };

/** The database takes 256 KB of an answer, without a null character nor half a surrogate pair. The rest of the look is kept all the same. */
const MAX_KEPT_BYTES = 250_000;
/** And 256 KB of what is kept of it, as it writes it. Heavier, it would be refused, and the look lost with its cost: a doubt about some 45,000 strokes. */
const MAX_RESULT_BYTES = 262_144;
const isStorable = (text: string) => !/\0|\p{Surrogate}/u.test(text) && Buffer.byteLength(JSON.stringify(text)) <= MAX_KEPT_BYTES;

/** Thrown before the request leaves. Without a reason, the database has written it in the look. */
class NotSent extends Error {
  constructor(readonly failure?: LookFailure) { super("The request did not leave."); }
}

/** One sheet is drawn at a time in this process: a heavy one takes more than a gigabyte. */
let drawing: Promise<unknown> = Promise.resolve();
function inTurn<T>(draw: () => Promise<T>): Promise<T> {
  const turn = drawing.then(draw);
  drawing = turn.catch(() => undefined);
  return turn;
}

const UNUSABLE = { cut: "CUT", refused: "REFUSED", invalid: "INVALID" } as const satisfies Record<Exclude<ClaudeReply["outcome"], "complete">, LookFailure>;

/** How a look whose answer has arrived ends: billed, whatever the answer is worth. */
function endOf({ outcome, text, model, costNanoUsd, tokens }: ClaudeReply, read: Asked["read"]): End {
  const billed = { p_cost: costNanoUsd, p_tokens: tokens };
  if (outcome !== "complete") return { ...billed, p_failure: UNUSABLE[outcome] };
  const result = read(text);
  return { ...billed, ...(isStorable(text) && { p_answer: { text, model } }), ...(result && jsonbTextBytes(result) <= MAX_RESULT_BYTES ? { p_result: result } : { p_failure: "INVALID" }) };
}

/** Writes the end of a look. Not recorded for three minutes: the look ends by itself, as lost if it had left. */
export async function endSheetLook({ lookId, runToken }: StartedLook, end: End) {
  const service = createServiceRoleClient();
  await inDatabase(() => service.rpc("finish_takeoff_sheet_look", { p_look: lookId, p_run: runToken, ...end })).catch(() => console.error("takeoff.sheet_look.unrecorded", { look_id: lookId }));
}

/**
 * Asks a look at a sheet, on this machine, after the request that wanted it has been answered: its pictures are drawn, the
 * preparation (a contour), then the database (the switch, the payer, the plan, the masks, the ceiling) are asked whether they may
 * leave, they leave once, and the look ends with what it brought and what it cost, in one write. This process can end anywhere:
 * nobody sends again what it sent.
 */
async function runSheetLook({ lookId, runToken }: StartedLook, asked: Asked, reader: SheetLookReader) {
  const service = createServiceRoleClient(), look = { p_look: lookId, p_run: runToken };

  /** Null: the database has already closed the look. */
  async function ask(): Promise<End | null> {
    const parts = await inTurn(asked.draw).catch(() => null);
    if (!parts) return { p_failure: "NOT_DRAWN", p_cost: 0 };
    const request = { ...asked.request, parts };
    let left = false;
    try {
      const reply = await reader.send(request, async () => {
        // What a person set aside while the sheet was being drawn, which the database does not know. Unread, it does not leave.
        if (await asked.isLeftOut().catch(() => { throw new NotSent("LAPSED"); })) throw new NotSent("LEFT_OUT");
        // Without an answer, or with « LOST », the look may be recorded as sent: here, nothing has left.
        const said = await inDatabase(() => service.rpc("send_takeoff_sheet_look", { ...look, p_bound: boundClaudeRequest(request), p_module_default: takeoffModuleDefault() }))
          .catch(() => "LOST");
        if (said !== "send") throw new NotSent(said === "LOST" ? "LAPSED" : undefined);
        left = true;
      });
      return endOf(reply, asked.read);
    } catch (error) {
      if (error instanceof NotSent) return error.failure ? { p_failure: error.failure, p_cost: 0 } : null;
      const { failure, costNanoUsd } = lookFailureOf(error), cost = left ? costNanoUsd : 0;
      // « FAILED » says that it may have been billed: at no cost, it never left. Without p_cost, the cost is unknown.
      return { p_failure: failure === "FAILED" && cost === 0 ? "LAPSED" : failure, p_cost: cost ?? undefined };
    }
  }

  const end = await ask();
  if (end) await endSheetLook({ lookId, runToken }, end);
}

export const runSheetCard = ({ pdf, card, isLeftOut, ...look }: SheetCardRun, reader: SheetLookReader) =>
  runSheetLook(look, { request: card.request, draw: () => drawCard(pdf, card), read: (text) => readCardAnswer(text, card.pens), isLeftOut }, reader);

export const runDrawingCheck = ({ pdf, check, isLeftOut, ...look }: StartedLook & { pdf: Uint8Array; check: CheckPlan; isLeftOut: Asked["isLeftOut"] }, reader: SheetLookReader) =>
  runSheetLook(look, { request: check.request, draw: () => drawCheck(pdf, check), read: (text) => readCheckAnswer(text, check), isLeftOut }, reader);
