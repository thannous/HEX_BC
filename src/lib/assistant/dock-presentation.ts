import { OPENAI_LIVE_PRICING } from "@/lib/ai/access/openai-pricing";

import { assistantPageInfo, type AssistantPage } from "./page-context";
import { VOICE_MAX_SECONDS } from "./voice-contract";

/**
 * What the chatbox shows around a conversation: tab names, the context chip,
 * the page's action chips and the voice bar's meter. Nothing here reads data:
 * each value comes from what the page or the voice session already declared.
 */
export type AssistantConversationMode = "page" | "help" | "project" | "workbook";

/** The tab of a conversation mode. The page tab is named after the page it reads. */
export function assistantModeLabel(mode: AssistantConversationMode, page?: AssistantPage) {
  if (mode === "project") return "Affaire";
  if (mode === "help") return "Aide";
  if (mode === "workbook") return "Classeur";
  if (page === "estimate") return "Ce devis";
  return page ? assistantPageInfo(page).page : "Cette page";
}

/** The chip at the top of the composer: what the next message is about. */
export function assistantContextChip({ help, line, page }: { help: boolean; line?: string | null; page?: AssistantPage }) {
  if (help) return "Aide générale";
  const title = line?.trim();
  if (title) return `Ligne · ${title}`;
  return page ? assistantPageInfo(page).page : "Cette page";
}

export type AssistantActionChip =
  | { kind: "explain"; label: string }
  | { kind: "missing_prices"; count: string; label: string }
  | { kind: "cctp"; count: string; label: string }
  | { kind: "send_blockers"; count: string | null; label: string }
  | { kind: "takeoff_review"; count: string | null; label: string };

/**
 * The page's actions above the composer. A chip exists only when its action can
 * run: a single saved line for the explanation, at least one line without a
 * price, at least one CCTP requirement still to arbitrate, a draft whose send the
 * editor checks (its blockers counted once the editor has read them, no count at zero).
 */
export function assistantActionChips({ explainable, missingPrices, cctp, sendBlockers = null, takeoffGaps = null }: {
  explainable: boolean;
  missingPrices: number | null;
  cctp: { count: number; more: boolean } | null;
  sendBlockers?: { count: number | null } | null;
  /** The takeoff page's guided review of the gaps: their count once the page shows them, else none (nothing is read for it). */
  takeoffGaps?: { count: number | null } | null;
}): AssistantActionChip[] {
  const chips: AssistantActionChip[] = [];
  if (explainable) chips.push({ kind: "explain", label: "Expliquer ce calcul" });
  if (missingPrices && missingPrices > 0) {
    chips.push({ kind: "missing_prices", count: String(missingPrices), label: missingPrices > 1 ? "lignes sans prix" : "ligne sans prix" });
  }
  if (cctp && cctp.count > 0) {
    const several = cctp.count > 1 || cctp.more;
    chips.push({ kind: "cctp", count: cctp.count + (cctp.more ? "+" : ""),
      label: several ? "exigences CCTP à arbitrer" : "exigence CCTP à arbitrer" });
  }
  if (sendBlockers) {
    // Nothing blocking reads as no count: the chip stays, and its card says the version can be sent.
    chips.push({ kind: "send_blockers", count: sendBlockers.count ? String(sendBlockers.count) : null, label: "Ce qui bloque l’envoi" });
  }
  if (takeoffGaps) {
    const count = takeoffGaps.count || null;
    chips.push({ kind: "takeoff_review", count: count === null ? null : String(count),
      label: count === null ? "Écarts du métré à vérifier" : count > 1 ? "écarts du métré à vérifier" : "écart du métré à vérifier" });
  }
  return chips;
}

const twoDigits = (value: number) => String(value).padStart(2, "0");
const clock = (seconds: number) => `${twoDigits(Math.floor(seconds / 60))}:${twoDigits(seconds % 60)}`;
const usd = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * The voice bar's meter: time since the session's limit started, bounded by the
 * maximum duration, and its estimated cost at the active GPT-Live rate (the
 * reading model is billed apart). The cost is shown only for an API key session.
 */
export function voiceMeter(elapsedMs: number, priced: boolean) {
  const seconds = Math.min(VOICE_MAX_SECONDS, Math.max(0, Math.floor(elapsedMs / 1_000)));
  const nanoUsd = seconds * OPENAI_LIVE_PRICING.activeNanoUsdPerMinute / 60;
  return {
    elapsed: `${clock(seconds)} / ${clock(VOICE_MAX_SECONDS)}`,
    cost: priced ? `≈ ${usd.format(nanoUsd / 1e9).replace(/\s/g, " ")} $` : null,
  };
}

const SUBTITLE_LENGTH = 140;

/** The end of what the voice said, for a one-line subtitle. The full transcript stays in its own region. */
export function voiceSubtitle(transcript: string) {
  const last = transcript.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean).at(-1) ?? "";
  if (last.length <= SUBTITLE_LENGTH) return last;
  const tail = last.slice(-SUBTITLE_LENGTH);
  const space = tail.indexOf(" ");
  return "…" + (space > 0 && space < 30 ? tail.slice(space + 1) : tail);
}

type ShortcutEvent = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** Ctrl+J, or ⌘+J on a Mac. */
export function isAssistantShortcut(event: ShortcutEvent) {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "j";
}

// Base UI marks an open popup `data-open`; a popup kept mounted while closed stays in the page with `data-closed` and
// `hidden`. Base UI marks nothing for a non-modal popup, so our dialog and sheet contents say it with `data-modal="false"`
// (an alert dialog is always modal). Only an open, modal window counts.
const MODAL = [
  "[data-slot='dialog-content'][data-open]:not([data-modal='false'])", "[data-slot='sheet-content'][data-open]:not([data-modal='false'])",
  "[data-slot='alert-dialog-content'][data-open]",
  // No `:modal`: a browser that does not know it would reject the whole selector, in a listener of every page.
  "[aria-modal='true']:not([hidden])", "dialog[open]",
].join(", ");

/** An open modal dialog holds the keyboard: the shortcut leaves it alone. */
export function modalDialogOpen(root: ParentNode = document) {
  return root.querySelector(MODAL) !== null;
}
