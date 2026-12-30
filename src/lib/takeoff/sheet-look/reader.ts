import type { ClaudeReply, ClaudeRequest } from "@/lib/ai/access/claude-api";
import { CLAUDE_PRICES } from "@/lib/ai/access/claude-pricing";

/** The card of a sheet, before it is measured; the check of its drawing, after. One table, one switch each (20261224155000_takeoff_sheet_looks.sql). */
export type LookKind = "card" | "check";

/**
 * The look of Claude at a whole sheet before it is measured: the sheet's card, which names the pens the rules leave open.
 * The one place that says who is asked, how, and what is kept of the answer. Another provider is another implementation of
 * SheetLookReader. Pure: the screen may read it.
 */
export const SHEET_CARD = {
  provider: "anthropic",
  model: CLAUDE_PRICES.model,
  effort: "medium",
  /** The thinking and the answer. Past it, the answer is cut and billed. */
  maxTokens: 32_000,
  /** What a card should write, thinking included: a guess, no card has been billed yet. */
  expectedOutput: 10_000,
  /** Changes with any word of the brief, any fact and any picture: a look records the version it was made with. */
  promptVersion: "card-2",
  /** The pens asked of a sheet, the longest first. */
  maxPens: 40,
  /** From how sure an answer counts. The trials of the card were made with this value. */
  accepted: 0.85,
} as const;

/**
 * The look of Claude at the drawing once it is measured: the counted strokes that seem to be no pipe, counted twice or of another
 * network. It asks a member, it changes no quantity. Same provider and model as the card.
 */
export const DRAWING_CHECK = {
  effort: "medium",
  maxTokens: 32_000,
  /** What a check should write, thinking included: a guess, no check has been billed yet. */
  expectedOutput: 14_000,
  promptVersion: "check-2",
  /** The pieces asked about, and the shortest: a stroke of 10 points has 3.5 mm on the sheet. */
  maxPieces: 200,
  minPiece_pt: 10,
  /** The places of the sheet shown from close by. */
  maxPlaces: 12,
  /** From how sure an answer makes a doubt. */
  accepted: 0.7,
  /** The doubts listed, and the least a doubt may weigh: the sheet's others are counted, not listed. */
  maxDoubts: 3,
  minDoubt_m: 1,
  /** The doubts shown at once in a whole reading, all its sheets together. */
  maxDoubtsOfReading: 10,
} as const;

/** What a doubt asks: is it a pipe? Is it counted several times? Is it of this other network? */
export const DOUBT_KINDS = ["not_pipe", "repeated", "other_network"] as const;
/** What is taken for a pipe, as the answer names it. « autre » and « je ne sais pas » bring no doubt. */
export const CHECK_OBJECTS = ["cadre", "trait de rappel", "flèche", "axe ou coupe", "gaine d’air", "bâtiment", "appareil", "légende", "schéma"] as const;
export type CheckObject = (typeof CHECK_OBJECTS)[number];

/** Why a look brought nothing. The database says some of them itself (send_takeoff_sheet_look). */
export type LookFailure = "LAPSED" | "LOST" | "DISABLED" | "PAYER_NOT_ELIGIBLE" | "PLAN_REPLACED" | "MASKED" | "LEFT_OUT" | "OVER_CEILING" | "KEY"
  | "CREDIT" | "RETENTION" | "BUSY" | "REJECTED" | "NOT_DRAWN" | "CUT" | "REFUSED" | "INVALID" | "FAILED";

/** How a look ends when a card had come before it was asked. No screen says it: that card is the one to show. */
export const CARD_ARRIVED = "CARD_ARRIVED";

/** One provider, one payer. `beforeSend` runs last before the request leaves: when it throws, nothing is sent. */
export interface SheetLookReader {
  send(request: ClaudeRequest, beforeSend: () => Promise<void>): Promise<ClaudeReply>;
}
