import {
  buildAffaireRegisterSearchHref,
  type AffaireRegisterEntryKind,
  type AffaireRegisterEntrySeverity,
  type AffaireRegisterEntryStatus,
} from "@/lib/affaires/register";
import { ESTIMATE_GATING_FLAG_META, type EstimateGatingFlagKey } from "@/lib/estimates/gating-policy";

/**
 * What lifts a send blocker of the affaire's register, and where (TI-691): the send window, the estimate page and the
 * editor name each blocker with the same action and the same filtered view of the register.
 */
type RegisterRemedy = {
  action: string;
  status: AffaireRegisterEntryStatus;
  severity: AffaireRegisterEntrySeverity | null;
  kind: AffaireRegisterEntryKind;
};

/** What most register blockers ask: a link to the register already says it. */
const REGISTER_ACTION = "À traiter dans le registre de l’affaire.";

const REGISTER_REMEDIES: Record<string, RegisterRemedy> = {
  critical_missing_pieces: {
    action: "Récupérez ces pièces ou requalifiez-les.",
    status: "open", severity: "critical", kind: "missing_piece",
  },
  critical_open_questions: {
    action: REGISTER_ACTION,
    status: "open", severity: "critical", kind: "assumption",
  },
  client_missing_documents_required: {
    action: REGISTER_ACTION,
    status: "clarify_with_client", severity: null, kind: "missing_piece",
  },
  client_clarification_required: {
    action: REGISTER_ACTION,
    status: "clarify_with_client", severity: null, kind: "assumption",
  },
  missing_pieces_pending: {
    action: REGISTER_ACTION,
    status: "open", severity: null, kind: "missing_piece",
  },
  open_questions_pending: {
    action: REGISTER_ACTION,
    status: "open", severity: null, kind: "assumption",
  },
};

/** The register action worth reading beside the link to the register: only one that says more than going there. */
export function readRegisterInstruction(action: string | null, linked: boolean): string | null {
  return linked && action === REGISTER_ACTION ? null : action;
}

/** Flags whose label says all their usual description does, once their remedy stands beside it. */
const SAID_BY_LABEL: readonly EstimateGatingFlagKey[] = [
  "no_pdf_generated", "total_exceeds_budget", "critical_open_questions", "client_missing_documents_required",
  "client_clarification_required", "missing_pieces_pending", "open_questions_pending", "version_zero_review_pending",
];

/**
 * The sentence to show under a flag's label, or `null` when it would only repeat the label, or the broken rules listed
 * under it (`detailed`). A description the application did not write itself is always shown.
 */
export function readFlagExplanation(flag: { key: string; description: string }, detailed = false): string | null {
  const key = flag.key as EstimateGatingFlagKey;
  const usual = Object.hasOwn(ESTIMATE_GATING_FLAG_META, key) && ESTIMATE_GATING_FLAG_META[key].description === flag.description;
  return usual && (SAID_BY_LABEL.includes(key) || (detailed && key === "rule_violation")) ? null : flag.description;
}

/** The action that lifts a register blocker, or `null` when the flag is not one of the register's. */
export function formatSendBlockerRegisterAction(flag: { key: string }): string | null {
  return Object.hasOwn(REGISTER_REMEDIES, flag.key) ? REGISTER_REMEDIES[flag.key].action : null;
}

/** The affaire's register filtered on the entries behind the flag; the affaire itself for any other flag. */
export function buildSendBlockerRegisterHref(projectId: string, flag: { key: string }): string {
  const pathname = `/dashboard/affaires/${projectId}`;
  if (!Object.hasOwn(REGISTER_REMEDIES, flag.key)) return pathname;
  const remedy = REGISTER_REMEDIES[flag.key];
  return buildAffaireRegisterSearchHref({
    pathname,
    searchParams: new URLSearchParams(),
    status: remedy.status,
    severity: remedy.severity,
    kind: remedy.kind,
    cursor: null,
  });
}
