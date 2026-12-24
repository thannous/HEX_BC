import type { ClaudeReply, ClaudeRequest } from "@/lib/ai/access/claude-api";
import { CLAUDE_PRICES } from "@/lib/ai/access/claude-pricing";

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
  promptVersion: "card-1",
  /** The pens asked of a sheet, the longest first. */
  maxPens: 40,
  /** From how sure an answer counts. The trials of the card were made with this value. */
  accepted: 0.85,
} as const;

/** Why a look brought nothing. The database says some of them itself (send_takeoff_sheet_look). */
export type LookFailure = "LAPSED" | "LOST" | "DISABLED" | "PAYER_NOT_ELIGIBLE" | "PLAN_REPLACED" | "MASKED" | "LEFT_OUT" | "OVER_CEILING" | "KEY"
  | "CREDIT" | "RETENTION" | "BUSY" | "REJECTED" | "NOT_DRAWN" | "CUT" | "REFUSED" | "INVALID" | "FAILED";

/** How a look ends when a card had come before it was asked. No screen says it: that card is the one to show. */
export const CARD_ARRIVED = "CARD_ARRIVED";

/** One provider, one payer. `beforeSend` runs last before the request leaves: when it throws, nothing is sent. */
export interface SheetLookReader {
  send(request: ClaudeRequest, beforeSend: () => Promise<void>): Promise<ClaudeReply>;
}
