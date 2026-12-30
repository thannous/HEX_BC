import "server-only";

import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import { after } from "next/server";

import { assertLocalChatGptHost } from "@/lib/ai/chatgpt-local-auth";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import type { Database } from "@/types/database";
import { sheetLookError, sheetLookFailure, type SheetLookAccess } from "./access-server";
import { cardResultSchema } from "./card-answer";
import type { CardPlan } from "./card-request-server";
import { claudeLookReader } from "./claude-reader";
import { lookFailureSchema, type SheetCardHold, type SheetCardLaunch, type SheetCardPreview, type SheetLookRefusal, type SheetLookView } from "./contracts";
import { inDatabase, WAITED_FOR } from "./database-server";
import { cardPrice, confirmSheetLookPayment, euroCentsOf, offerSheetLookPayment, sealedNanoUsd } from "./payment-server";
import { CARD_ARRIVED, SHEET_CARD, type LookKind, type SheetLookReader } from "./reader";
import { endSheetLook, runSheetCard, type StartedLook } from "./run-server";
import { openSheetForCard, type OpenedPlans } from "./sheet-server";

export const READ_FAILURE = "Impossible de lire les demandes faites à Claude.";
/** What a member may read of a look: never its run token, its intent nor the raw answer. */
export const VIEW_COLUMNS = "id, plan_file_id, page, state, failure, result, cost_nano_usd, sent_at, expires_at, finished_at";
export type StoredLook = Pick<Database["public"]["Tables"]["takeoff_sheet_looks"]["Row"],
  "id" | "plan_file_id" | "page" | "state" | "failure" | "result" | "cost_nano_usd" | "sent_at" | "expires_at" | "finished_at">;

/** The key is on this machine only, and so is what draws: asked before anything is read. */
export async function assertAskedHere() {
  const asked = await headers();
  try {
    assertLocalChatGptHost(asked.get("host"), asked.get("x-forwarded-proto"));
  } catch {
    throw sheetLookError("TAKEOFF_LOOKS_NOT_LOCAL");
  }
}

const refusalOf = (hold: SheetCardHold) => `TAKEOFF_LOOKS_${hold.toUpperCase() as Uppercase<SheetCardHold>}` as const satisfies SheetLookRefusal;

/** How a look stands, whatever it asked. */
export function lookEnd(look: StoredLook, now: number) {
  // Its process ended without a word. The database says it too, but only at the next request on the affaire.
  const over = (look.state === "preparing" || look.state === "sent") && Date.parse(look.expires_at) <= now;
  // Closed by the database before it left: nothing was billed, and nobody wrote a cost.
  const cost = look.cost_nano_usd ?? ((over || look.state === "failed") && look.sent_at === null ? 0 : null);
  return {
    state: over ? "failed" : look.state as SheetLookView["state"],
    failure: over ? (look.state === "sent" ? "LOST" : "LAPSED") : look.failure === null ? null : lookFailureSchema.catch("FAILED").parse(look.failure),
    costEuroCents: cost === null ? null : euroCentsOf(cost),
    finishedAt: over ? look.expires_at : look.finished_at,
  } as const;
}

function sheetLookView(look: StoredLook, now: number): SheetLookView {
  const { counts } = cardResultSchema.safeParse(look.result).data ?? {};
  return { id: look.id, planFileId: look.plan_file_id, page: look.page, named: counts?.named ?? null, held: counts?.held ?? null, ...lookEnd(look, now) };
}

/** The cards of the affaire, with the member's own session. */
const cardsOf = ({ context, project }: SheetLookAccess, columns: typeof VIEW_COLUMNS) => context.supabase.from("takeoff_sheet_looks").select(columns)
  .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("kind", "card");

/** The last card asked of each sheet of the affaire, whoever asked for it, the latest first. One stopped for a card that had come gives way to it. */
export async function readSheetLooks(access: SheetLookAccess): Promise<SheetLookView[]> {
  const { data, error } = await cardsOf(access, VIEW_COLUMNS).order("created_at", { ascending: false }).limit(500);
  if (error) throw sheetLookFailure(error, READ_FAILURE);
  const last = new Map<string, StoredLook>();
  for (const look of data) {
    const at = `${look.plan_file_id}:${look.page}`;
    if (look.failure !== CARD_ARRIVED && !last.has(at)) last.set(at, look);
  }
  const now = Date.now();
  return [...last.values()].map((look) => sheetLookView(look, now));
}

/** Whether something was hidden on a plan of the affaire, of any version: then no whole sheet of it leaves. */
export async function isMasked({ context, project }: SheetLookAccess) {
  const { data, error } = await context.supabase.from("takeoff_object_books").select("masks").eq("tenant_id", context.tenantId).eq("project_id", project.id).maybeSingle();
  if (error) throw sheetLookFailure(error, READ_FAILURE);
  return Array.isArray(data?.masks) && data.masks.length > 0;
}

/** Which looks: `about` tells those of one sheet apart, and is kept in their `reader`. {} for a card, which every look holds. */
type LookOf = { kind: LookKind; about: Record<string, string>; planFileId: string; page: number };
/** The looks asked of these very bytes of a sheet, by whoever. */
const looksOn = (client: SheetLookAccess["service"], { tenantId, projectId }: SheetLookAccess["scope"], { kind, about, planFileId, page }: LookOf, sha256: string) =>
  client.from("takeoff_sheet_looks").select("id, state, expires_at")
    .match({ tenant_id: tenantId, project_id: projectId, kind, plan_file_id: planFileId, page, plan_content_sha256: sha256 }).contains("reader", about);
/** The last asked of those that ended well. In the order of the lists, not of the answers: the screen must know the one it is told. */
export const lastDoneOn = (...of: Parameters<typeof looksOn>) => looksOn(...of).eq("state", "done").order("created_at", { ascending: false }).limit(1).maybeSingle();

const CARD = { kind: "card", about: {} } as const;

/** What the cards of these sheets would ask and cost. The plans are read on this machine: nothing is sent, nothing is written. */
export async function previewSheetCards(access: SheetLookAccess, asked: ReadonlyArray<{ planFileId: string; page: number }>): Promise<SheetCardPreview> {
  await assertAskedHere();
  const { context, scope } = access;
  const { connectionId, maximumNanoUsd } = await offerSheetLookPayment(access), masked = await isMasked(access);
  const plans: OpenedPlans = new Map(), sheets: SheetCardPreview["sheets"] = [];
  // One after the other: a heavy sheet takes more than a gigabyte to read.
  for (const { planFileId, page } of asked) {
    const at = { planFileId, page }, sheet = masked ? "masked" : await openSheetForCard(access, at, plans);
    if (typeof sheet === "string") {
      sheets.push({ ...at, status: sheet });
      continue;
    }
    const { sha256, card } = sheet, price = cardPrice(card);
    if (sealedNanoUsd(price.ceilingEuroCents) > maximumNanoUsd) {
      sheets.push({ ...at, status: "over_company_maximum" });
      continue;
    }
    const known = await lastDoneOn(context.supabase, scope, { ...at, ...CARD }, sha256);
    if (known.error) throw sheetLookFailure(known.error, READ_FAILURE);
    sheets.push({ ...at, status: "ready", pens: card.pens.length, leftOut: card.leftOut, ...price, lastCardId: known.data?.id ?? null });
  }
  return { connectionId, sheets };
}

type LookLaunch = LookOf & Pick<SheetCardLaunch, "intentKey" | "expectedConnectionId" | "ceilingEuroCents"> & {
  /** What the look is made with, recorded with it. */
  reader: { provider: string; model: string; effort: string; promptVersion: string };
  /** The last one that ended well, as the person was shown it: they pay for another. Null when they were shown none. */
  last: string | null;
  /** The sheet read on this machine, its price, and what asks it once it is started. Throws the refusal of a sheet that has no price. */
  open: () => Promise<{ sha256: string; price: Pick<CardPlan, "expectedNanoUsd" | "boundNanoUsd">; run: (look: StartedLook, reader: SheetLookReader) => Promise<void> }>;
};

/**
 * Asks what the preview showed, for the price it showed. Sent again with the same intention, it gives the same look and starts
 * nothing, whatever changed in between: it is already being asked and paid. With another sheet or ceiling, the database refuses it.
 */
export async function launchSheetLook(access: SheetLookAccess, launch: LookLaunch): Promise<StoredLook> {
  const { service, scope } = access, { kind, about, last } = launch;
  const answered = (look: StoredLook) => {
    // Stopped for one that had come: refused again in the same words. A screen drops an intention once it is refused.
    if (look.failure === CARD_ARRIVED) throw sheetLookError("TAKEOFF_LOOKS_CARD_ARRIVED");
    return look;
  };
  /** Whether the last one that ended well came since the price: it is shown before one more is paid. With none left, nothing came. */
  const isUnseen = (done: { id: string } | null | undefined) => done != null && done.id !== last;
  const known = await service.from("takeoff_sheet_looks").select(VIEW_COLUMNS).match({ tenant_id: scope.tenantId, project_id: scope.projectId, kind, intent_key: launch.intentKey,
    created_by: scope.userId, plan_file_id: launch.planFileId, page: launch.page, ceiling_nano_usd: sealedNanoUsd(launch.ceilingEuroCents) }).contains("reader", about).maybeSingle();
  if (known.error) throw sheetLookFailure(known.error, READ_FAILURE);
  if (known.data) return answered(known.data);

  await assertAskedHere();
  const { connection, ceilingNanoUsd } = await confirmSheetLookPayment(access, launch);
  // Asked again under the lock of the affaire, and once more before the pictures leave: here, before the plan is even opened.
  if (await isMasked(access)) throw sheetLookError("TAKEOFF_LOOKS_MASKED");
  const { sha256, price, run } = await launch.open();
  // The price shown is the one sealed: a sheet that became dearer, or cheaper, is shown again first.
  if (cardPrice(price).ceilingEuroCents !== launch.ceilingEuroCents) throw sheetLookError("TAKEOFF_LOOKS_PRICE_CHANGED");
  // A sheet whose card came since the price was shown would be paid twice. The start below refuses one still awaited, but by then
  // it may have come: refused here too. The same intention is not another card: it may have been asked while this plan was opened.
  const others = await looksOn(service, scope, launch, sha256).neq("intent_key", launch.intentKey).neq("state", "failed").order("created_at", { ascending: false }), now = Date.now();
  if (others.error) throw sheetLookFailure(others.error, READ_FAILURE);
  if (others.data.some((one) => one.state !== "done" && Date.parse(one.expires_at) > now)) throw sheetLookError("TAKEOFF_LOOKS_RUNNING");
  if (isUnseen(others.data.find((one) => one.state === "done"))) throw sheetLookError("TAKEOFF_LOOKS_CARD_ARRIVED");

  const runToken = randomUUID();
  const [started] = await inDatabase(() => service.rpc("start_takeoff_sheet_look", {
    p_tenant: scope.tenantId, p_project: scope.projectId, p_actor: scope.userId, p_intent: launch.intentKey, p_run: runToken, p_kind: kind,
    p_plan_file: launch.planFileId, p_sha256: sha256, p_page: launch.page, p_reader: { ...launch.reader, ...about }, p_ceiling: ceilingNanoUsd, p_module_default: takeoffModuleDefault(),
  }), WAITED_FOR) ?? [];
  // Two processes with one intention: only the one that started it goes on.
  if (!started.replayed) {
    const look = { lookId: started.look_id, runToken };
    // Another card may have been asked and finished since the check above. Now nobody else can start this sheet: what is there is final.
    // When it cannot be read, nothing is asked and the look is closed: left open, it would hold the sheet for twenty minutes.
    const arrived = await lastDoneOn(service, scope, launch, sha256);
    if (arrived.error) {
      after(() => endSheetLook(look, { p_failure: "LAPSED", p_cost: 0 }));
      throw sheetLookFailure(arrived.error, READ_FAILURE);
    }
    if (isUnseen(arrived.data)) {
      await endSheetLook(look, { p_failure: CARD_ARRIVED, p_cost: 0 });
      throw sheetLookError("TAKEOFF_LOOKS_CARD_ARRIVED");
    }
    // The look outlives the request, and the screen that asked for it.
    after(() => run(look, claudeLookReader(scope, connection)));
  }
  const { data, error } = await service.from("takeoff_sheet_looks").select(VIEW_COLUMNS).eq("id", started.look_id).single();
  if (error) throw sheetLookFailure(error, READ_FAILURE);
  return answered(data);
}

export async function launchSheetCard(access: SheetLookAccess, { lastCardId, ...launch }: SheetCardLaunch): Promise<SheetLookView> {
  const look = await launchSheetLook(access, { ...launch, ...CARD, last: lastCardId,
    reader: { provider: SHEET_CARD.provider, model: SHEET_CARD.model, effort: SHEET_CARD.effort, promptVersion: SHEET_CARD.promptVersion },
    open: async () => {
      const sheet = await openSheetForCard(access, launch);
      if (typeof sheet === "string") throw sheetLookError(refusalOf(sheet));
      return { sha256: sheet.sha256, price: sheet.card, run: (started, reader) => runSheetCard({ ...started, ...sheet }, reader) };
    } });
  return sheetLookView(look, Date.now());
}
