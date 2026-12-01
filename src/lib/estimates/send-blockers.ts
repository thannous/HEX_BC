import { ESTIMATE_GATING_ALWAYS_BLOCKING_FLAG_KEYS } from "@/lib/estimates/gating-policy";
import { resolveEstimateReadinessCategoryFromGatingFlagKey, type EstimateReadinessCategory } from "@/lib/estimates/readiness";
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

/** Only the line flags name lines, as the send-blocked alert counts them. */
function namesLines(flag: GatingFlag) {
  return (flag.category ?? resolveEstimateReadinessCategoryFromGatingFlagKey(flag.key)) === "estimate_quality";
}

/** The lines whose titles the reading needs: the first ones of each line flag, the version's own id left out. */
export function sendBlockerCandidateLineIds(gating: Gating, versionId: string) {
  const ids = new Set<string>();
  for (const flag of [...gating.blockingFlags, ...gating.warningFlags]) {
    if (!namesLines(flag) || formatSendBlockerRegisterAction(flag)) continue;
    sendBlockerLineIds(flag.item_ids, versionId).slice(0, SEND_BLOCKER_LINES_SHOWN).forEach((id) => ids.add(id));
  }
  return [...ids];
}

/**
 * The control's result for the assistant. `titles` holds the lines of this version only: an identifier it does not
 * hold is not a line of the version read, and is never named.
 */
export function presentSendBlockers({ gating, versionId, projectId, titles }: {
  gating: Gating; versionId: string; projectId: string; titles: ReadonlyMap<string, string>;
}): SendBlockersReading {
  const present = (flag: GatingFlag): SendBlocker => {
    const ids = sendBlockerLineIds(flag.item_ids, versionId);
    const checked = ids.slice(0, SEND_BLOCKER_LINES_SHOWN);
    const lines = checked.flatMap((id) => {
      const title = titles.get(id);
      return title === undefined ? [] : [{ id, title: title.trim() || "Sans titre" }];
    });
    const target: SendBlockerTarget = formatSendBlockerRegisterAction(flag)
      ? { kind: "register", href: buildSendBlockerRegisterHref(projectId, flag) }
      : namesLines(flag) && lines.length > 0
        // The first identifiers that are not lines of this version are dropped from the count too.
        ? { kind: "lines", lines, more: ids.length - checked.length }
        : { kind: "version" };
    return {
      key: flag.key, label: flag.label, description: flag.description, severity: flag.severity, count: flag.count,
      forcing: flag.severity === "blocking" ? (isNeverForcedSendBlocker(flag.key) ? "never" : "admin") : null,
      target,
    };
  };
  return {
    draft: true, versionId, checkedAt: gating.checkedAt,
    blocking: gating.blockingFlags.map(present), warnings: gating.warningFlags.map(present),
  };
}
