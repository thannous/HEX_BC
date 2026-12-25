import { z } from "zod";

import { apiKeyErrorMessage } from "@/lib/ai/access/api-key-errors";
import { MAX_CEILING_CENTS } from "@/lib/ai/request-ceilings";
import {
  takeoffResponseCountSchema as count,
  takeoffResponseTimestampSchema as timestamp,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";
import type { LookFailure } from "./reader";

/**
 * The card of a sheet, as the server and the screen exchange it: what it would cost, its request, what became of it. The
 * database (20261224155000_takeoff_sheet_looks.sql) decides every gesture again.
 */

const page = z.number().int().min(1).max(100_000);
const sheet = { planFileId: uuid, page };
export const euroCents = z.number().int().positive().max(MAX_CEILING_CENTS);

/**
 * What is asked: the price of three sheets at most, or the card of one, for the key and the ceiling that were shown.
 * `intentKey`: a request sent again is the same card, asked once. `lastCardId`, as it was shown: one that ended well since is not paid for again.
 */
export const sheetLookRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("preview"), sheets: z.array(z.strictObject(sheet)).min(1).max(3) }),
  z.strictObject({ action: z.literal("launch"), ...sheet, intentKey: uuid, expectedConnectionId: uuid, ceilingEuroCents: euroCents, lastCardId: uuid.nullable() }),
]);
export type SheetLookRequest = z.infer<typeof sheetLookRequestSchema>;
export type SheetCardLaunch = Omit<Extract<SheetLookRequest, { action: "launch" }>, "action">;

/** Why a sheet has no price: there is nothing to ask of it, or it is not to leave. */
const SHEET_CARD_HOLDS = ["nothing", "scanned", "left_out", "masked", "over_company_maximum"] as const;
export type SheetCardHold = (typeof SHEET_CARD_HOLDS)[number];

/** `connectionId`: the member's Claude key, null without one. `leftOut`: the pens past the most a card asks. `lastCardId`: the last card of these very bytes that ended well. */
export const sheetCardPreviewSchema = z.strictObject({
  connectionId: uuid.nullable(),
  sheets: z.array(z.discriminatedUnion("status", [
    z.strictObject({ ...sheet, status: z.literal("ready"), pens: count, leftOut: count, estimateEuroCents: euroCents, ceilingEuroCents: euroCents, lastCardId: uuid.nullable() }),
    z.strictObject({ ...sheet, status: z.enum(SHEET_CARD_HOLDS) }),
  ])),
});
export type SheetCardPreview = z.infer<typeof sheetCardPreviewSchema>;

/** Why a look brought nothing, card or check: the sentence the person reads. */
export const SHEET_LOOK_FAILURES: Record<LookFailure, string> = {
  LAPSED: "La demande s’est interrompue avant l’envoi. Rien n’a été facturé.",
  LOST: "Réponse perdue : cet appel a pu être facturé. MergeOne ne l’a pas renvoyé.",
  DISABLED: "La lecture par Claude vient d’être fermée pour votre entreprise.",
  PAYER_NOT_ELIGIBLE: "Votre rôle ne permet plus de payer ce métré.",
  PLAN_REPLACED: "Le plan a été remplacé. Recommencez sur la nouvelle version.",
  MASKED: "Des zones de plans sont masquées dans cette affaire : ses feuilles ne sont pas envoyées à Claude.",
  LEFT_OUT: "Cette feuille n’est pas lue en entier par le métré : elle n’est pas envoyée à Claude.",
  OVER_CEILING: "Le prix dépasserait le montant annoncé. Rien n’a été envoyé : redemandez le prix.",
  // Refused by Claude, or never sent: replaced since, or behind a locked Keychain.
  KEY: "Votre clé Claude n’a pas pu servir. Rien n’a été facturé. Vérifiez-la dans Mon profil.",
  CREDIT: apiKeyErrorMessage("AI_KEY_SPEND_LIMIT", { provider: "claude" }),
  RETENTION: apiKeyErrorMessage("AI_KEY_RETENTION", { provider: "claude" }),
  BUSY: "Claude ne répond pas ou reçoit trop de demandes. Rien n’a été facturé. Réessayez plus tard.",
  REJECTED: "Claude n’a pas accepté cette feuille. Rien n’a été facturé.",
  NOT_DRAWN: "Cette feuille n’a pas pu être dessinée. Rien n’a été envoyé.",
  CUT: "Réponse inutilisable pour cette feuille. Elle a été facturée.",
  INVALID: "Réponse inutilisable pour cette feuille. Elle a été facturée.",
  REFUSED: "Claude a refusé de lire cette feuille. La demande a pu être facturée.",
  FAILED: "La demande a échoué. Elle a pu être facturée.",
};
export const lookFailureSchema = z.enum(Object.keys(SHEET_LOOK_FAILURES) as [LookFailure, ...LookFailure[]]);

/** The last card asked of a sheet. `named` and `held`: its pens that received a network, and those that seem existing or out of the lot. A null cost once it failed: nobody knows. */
export const sheetLookViewSchema = z.strictObject({
  id: uuid, ...sheet,
  state: z.enum(["preparing", "sent", "done", "failed"]),
  failure: lookFailureSchema.nullable(),
  named: count.nullable(), held: count.nullable(),
  costEuroCents: count.nullable(),
  finishedAt: timestamp.nullable(),
});
export type SheetLookView = z.infer<typeof sheetLookViewSchema>;

/** Why nothing was started: the sentence the person reads. The first part is raised by the database, the second says a sheet without a price. */
export const SHEET_LOOK_REFUSALS = {
  TAKEOFF_LOOKS_DISABLED: "La lecture par Claude n’est pas ouverte pour votre entreprise.",
  TAKEOFF_LOOKS_FORBIDDEN: "Vous ne pouvez rien demander à Claude dans cette affaire.",
  TAKEOFF_LOOKS_INVALID: "Cette demande n’est plus valable : rechargez la page.",
  TAKEOFF_LOOKS_PLAN_REPLACED: SHEET_LOOK_FAILURES.PLAN_REPLACED,
  TAKEOFF_LOOKS_MASKED: SHEET_LOOK_FAILURES.MASKED,
  TAKEOFF_LOOKS_RUNNING: "Une demande est déjà en cours pour cette feuille.",
  TAKEOFF_LOOKS_INTENT_CONFLICT: "Cette demande a déjà été faite avec d’autres réglages : rechargez la page.",
  TAKEOFF_LOOKS_NOTHING: "Rien à demander : la lecture nomme déjà les traits.",
  TAKEOFF_LOOKS_SCANNED: "Cette feuille est une image : la fiche ne peut pas l’aider.",
  TAKEOFF_LOOKS_LEFT_OUT: SHEET_LOOK_FAILURES.LEFT_OUT,
  TAKEOFF_LOOKS_OVER_COMPANY_MAXIMUM: "Cette feuille dépasse le montant maximal de votre entreprise.",
  TAKEOFF_LOOKS_PLAN_UNKNOWN: "Ce plan n’est pas dans cette affaire.",
  TAKEOFF_LOOKS_PRICE_CHANGED: "Le prix de cette feuille a changé : affichez-le de nouveau.",
  TAKEOFF_LOOKS_CARD_ARRIVED: "Claude a répondu pour cette feuille entre-temps : affichez de nouveau le prix.",
  TAKEOFF_LOOKS_NOT_LOCAL: "Ouvrez MergeOne sur votre ordinateur pour demander à Claude.",
  TAKEOFF_LOOKS_KEY_REQUIRED: "Ajoutez votre clé Claude dans Mon profil.",
} as const satisfies Record<string, string> & Record<`TAKEOFF_LOOKS_${Uppercase<SheetCardHold>}`, string>;
export type SheetLookRefusal = keyof typeof SHEET_LOOK_REFUSALS;

/** The refusal a database error names, when it is one of these. */
export function sheetLookRefusal(message: string | null | undefined): SheetLookRefusal | null {
  const code = message?.trim() ?? "";
  return Object.hasOwn(SHEET_LOOK_REFUSALS, code) ? code as SheetLookRefusal : null;
}
