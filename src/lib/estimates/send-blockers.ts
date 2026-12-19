import type { DisplaySendBlocker } from "@/lib/estimates/send-blocker-display";
import { ESTIMATE_GATING_ALWAYS_BLOCKING_FLAG_KEYS } from "@/lib/estimates/gating-policy";
import { resolveEstimateReadinessCategoryFromGatingFlagKey, type EstimateReadinessCategory } from "@/lib/estimates/readiness";
import type { EstimateSendGatingFlag } from "@/lib/estimates/version-lifecycle-client";
import { buildSendBlockerRegisterHref, formatSendBlockerRegisterAction } from "@/lib/estimates/send-blocker-remedies";

/**
 * What blocks or warns before a draft is sent, read from the send gating's own result for a member (TI-742): each flag
 * with the control's label and description, whether it can be forced, and what it points at. Nothing here decides a
 * severity or a label: they are the control's.
 */

/** The sentence of the send window when nothing blocks and nothing warns. */
export const SEND_GATING_CLEAR_MESSAGE = "Aucun point bloquant ni avertissement : la version peut être envoyée.";
/** An issued version is no longer checked: the control only concerns drafts. */
export const SEND_GATING_DRAFT_ONLY_MESSAGE = "Ce devis n’est plus un brouillon : le contrôle d’envoi ne concerne que les brouillons.";
/** How many line titles a flag names; the rest is counted. */
export const SEND_BLOCKER_LINES_SHOWN = 3;

type GatingFlag = {
  key: string;
  category?: EstimateReadinessCategory;
  severity: "blocking" | "warning";
  count: number;
  item_ids: readonly string[];
  label: string;
  description: string;
};
type Gating = { blockingFlags: readonly GatingFlag[]; warningFlags: readonly GatingFlag[]; checkedAt: string };

export type SendBlockerLine = { id: string; title: string };

/** The editor banner and its checklist can wait for the first line. The send dialog uses the full check. */
export function editorSendAlertFlags(flags: readonly EstimateSendGatingFlag[], lineCount: number) {
  return lineCount === 0 ? flags.filter(({ key }) => key !== "no_pdf_generated") : flags;
}

/**
 * Where a draft stands for its send, apart from its calculation criteria (TI-855): the send control's own answer. A
 * draft with every criterion met may still lack its PDF, so the criteria never answer for the send.
 */
export type EstimateDeliveryState =
  /** Sent, accepted or archived: the control only concerns drafts. */
  | { kind: "issued" }
  /** The control has not answered for this draft yet. */
  | { kind: "checking" }
  /** The screen holds work the server has not received: the control is asked once it is saved. */
  | { kind: "unsaved" }
  /** The control could not be read (refusal, network): nothing is claimed either way. */
  | { kind: "unknown" }
  | { kind: "ready" }
  | { kind: "blocked"; flags: readonly EstimateSendGatingFlag[] };

export function resolveEstimateDeliveryState(input: {
  isDraft: boolean;
  /** The control's answer to the draft's current token; null while it has none. */
  answer: { canSend: boolean; blockingFlags: readonly EstimateSendGatingFlag[] } | null;
  /** That token's check is still running. */
  isChecking: boolean;
  /** The screen holds work the server has not received: the answer speaks of the draft before it. */
  hasUnsavedWork: boolean;
  /** The blockers of the last answer shown, for an earlier token. */
  previousBlockingFlags: readonly EstimateSendGatingFlag[];
}): EstimateDeliveryState {
  if (!input.isDraft) return { kind: "issued" };
  if (input.answer) {
    if (input.answer.blockingFlags.length > 0) return { kind: "blocked", flags: input.answer.blockingFlags };
    // « Ready » is the control's word: an answer that refuses the send without naming why claims nothing, and one
    // given before the work still on screen is saved (the editor saves up to a minute later) is not today's.
    if (!input.answer.canSend) return { kind: "unknown" };
    return input.hasUnsavedWork ? { kind: "unsaved" } : { kind: "ready" };
  }
  if (!input.isChecking) return { kind: "unknown" };
  // While a write is checked, a blocker is not called lifted before the control says so, and « ready » does not
  // outlive the token it answered.
  return input.previousBlockingFlags.length > 0 ? { kind: "blocked", flags: input.previousBlockingFlags } : { kind: "checking" };
}

type SendBlockerScope = { versionId: string; projectId: string | null; lines: readonly SendBlockerLine[] };
export type SendBlockerTarget =
  /** Lines of the version: the first titles, and how many more lines the flag names. */
  | { kind: "lines"; lines: SendBlockerLine[]; more: number }
  /** The affaire's register, filtered on the entries behind the flag. */
  | { kind: "register"; href: string }
  /** The version as a whole (margin, budget, PDF, V0 review, business rules): no line. */
  | { kind: "version" };
export type SendBlocker = {
  key: string;
  label: string;
  description: string;
  severity: "blocking" | "warning";
  count: number;
  /** For a blocker: never, or by an administrator. A warning does not stop the send. */
  forcing: "never" | "admin" | null;
  target: SendBlockerTarget;
};
export type SendBlockersReading =
  | { draft: false; message: string }
  | { draft: true; versionId: string; checkedAt: string; blocking: SendBlocker[]; warnings: SendBlocker[] };

/** The lines a flag names; a flag on the version itself (budget, margin tiers, V0) names the version, not a line. */
export function sendBlockerLineIds(itemIds: readonly string[], versionId: string) {
  return itemIds.filter((id) => id !== versionId);
}

/** TI-682 (D25): these blockers are corrected in the estimate, never forced. Any other one an administrator may force. */
export function isNeverForcedSendBlocker(key: string) {
  return (ESTIMATE_GATING_ALWAYS_BLOCKING_FLAG_KEYS as readonly string[]).includes(key);
}

/** How a blocker's forcing reads to the member, the same in the chat and in the editor's tool. */
export function sendBlockerForcingLabel(forcing: "never" | "admin") {
  return forcing === "never" ? "Ne peut pas être forcé" : "Peut être forcé par un administrateur";
}

/** Only the line flags name lines, as the send-blocked alert counts them. */
function namesLines(flag: Pick<GatingFlag, "category" | "key">) {
  return (flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key)) === "estimate_quality";
}

export function sendControlLineIds(flag: EstimateSendGatingFlag, versionId: string) {
  return namesLines(flag) && !formatSendBlockerRegisterAction(flag) ? sendBlockerLineIds(flag.itemIds, versionId) : [];
}

/** Whether a line flag names lines (not only the version itself): the reading then needs the version's lines in order. */
export function sendBlockersNameLines(gating: Gating, versionId: string) {
  return [...gating.blockingFlags, ...gating.warningFlags]
    .some((flag) => namesLines(flag) && !formatSendBlockerRegisterAction(flag) && sendBlockerLineIds(flag.item_ids, versionId).length > 0);
}

export type EstimateTreeRow = { id: string; parent_id: string | null; position: number; item_type: string; title: string | null };

/**
 * The lines of a version in the order of the estimate, as the grid shows them: a section before what it holds,
 * siblings by position (then identifier). Positions count among siblings only, so a line's place needs its sections.
 * A row whose parent is not read stands at the root, by its own position. A row the root never reaches (sections that
 * are each other's parent, or a parent that is a line; the database refuses both) comes after all the others, by
 * position: a flag may name it, so it is kept, never dropped.
 */
export function estimateLinesInOrder(rows: readonly EstimateTreeRow[]): SendBlockerLine[] {
  const byPosition = (left: EstimateTreeRow, right: EstimateTreeRow) =>
    left.position - right.position || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const known = new Set(rows.map(({ id }) => id));
  const children = new Map<string | null, EstimateTreeRow[]>();
  for (const row of rows) {
    const parent = row.parent_id !== null && known.has(row.parent_id) ? row.parent_id : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(row);
    else children.set(parent, [row]);
  }
  const ordered: SendBlockerLine[] = [];
  const visited = new Set<string>();
  const visit = (row: EstimateTreeRow) => {
    if (visited.has(row.id)) return;
    visited.add(row.id);
    if (row.item_type === "line") ordered.push({ id: row.id, title: row.title ?? "" });
    else if (row.item_type === "section") (children.get(row.id) ?? []).sort(byPosition).forEach(visit);
  };
  (children.get(null) ?? []).sort(byPosition).forEach(visit);
  [...rows].sort(byPosition).forEach(visit);
  return ordered;
}

/**
 * A flag names the first of its lines in estimate order. Only rows of the version
 * being presented can supply a title or contribute to the remaining-line count.
 */
function createSendBlockerPresenter({ versionId, projectId, lines }: SendBlockerScope) {
  const rank = new Map(lines.map((line, index) => [line.id, index]));
  return (flag: GatingFlag): SendBlocker => {
    const named = [...new Set(sendBlockerLineIds(flag.item_ids, versionId))].flatMap((id) => {
      const index = rank.get(id);
      return index === undefined ? [] : [index];
    }).sort((left, right) => left - right);
    const shown = named.slice(0, SEND_BLOCKER_LINES_SHOWN)
      .map((index) => ({ id: lines[index]!.id, title: lines[index]!.title.trim() || "Sans titre" }));
    const target: SendBlockerTarget = formatSendBlockerRegisterAction(flag)
      ? (projectId ? { kind: "register", href: buildSendBlockerRegisterHref(projectId, flag) } : { kind: "version" })
      : namesLines(flag) && shown.length > 0
        ? { kind: "lines", lines: shown, more: named.length - shown.length }
        : { kind: "version" };
    return {
      key: flag.key, label: flag.label, description: flag.description, severity: flag.severity, count: flag.count,
      forcing: flag.severity === "blocking" ? (isNeverForcedSendBlocker(flag.key) ? "never" : "admin") : null,
      target,
    };
  };
}

/** The control's result for the assistant. */
export function presentSendBlockers({ gating, ...scope }: {
  gating: Gating; versionId: string; projectId: string; lines: readonly SendBlockerLine[];
}): SendBlockersReading {
  const present = createSendBlockerPresenter(scope);
  return {
    draft: true, versionId: scope.versionId, checkedAt: gating.checkedAt,
    blocking: gating.blockingFlags.map(present), warnings: gating.warningFlags.map(present),
  };
}

/** The same presentation for flags parsed by the editor's lifecycle client. */
export function presentClientSendBlockerFlags(
  flags: readonly EstimateSendGatingFlag[],
  scope: SendBlockerScope
) {
  const present = createSendBlockerPresenter(scope);
  return flags.map(({ itemIds, ...flag }) => present({ ...flag, item_ids: itemIds }));
}

/** A draft's detail page needs the correction links, without receiving every line or every id the rules examined. */
export function displaySendBlockers(
  flags: readonly GatingFlag[], versionId: string, rows: readonly EstimateTreeRow[]
): DisplaySendBlocker[] {
  const withLines = flags.some((flag) => namesLines(flag) && !formatSendBlockerRegisterAction(flag) &&
    flag.item_ids.some((id) => id !== versionId));
  const present = createSendBlockerPresenter({
    versionId, projectId: null, lines: withLines ? estimateLinesInOrder(rows) : [],
  });
  return flags.map((flag) => {
    const { key, category, label, description } = flag;
    const { target } = present(flag);
    return { key, category, label, description, target: target.kind === "lines" ? target : null };
  });
}
