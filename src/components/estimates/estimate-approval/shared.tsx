import { Badge, type BadgeProps } from "@/components/ui/badge";
import { AFFAIRE_REGISTER_KIND_LABELS, buildAffaireRegisterSearchHref } from "@/lib/affaires/register";
import type {
  EstimateApprovalDecisionCommentInput,
  EstimateApprovalSubmissionSignal,
  EstimateApprovalSummary,
  EstimateReviewCommentScope,
  EstimateReviewCorrectionStatus,
  EstimateReviewDecision,
} from "@/lib/estimates/approval-types";
import { COUNT_FORMAT, formatPercent } from "@/lib/format/fr";

export type DraftComment = EstimateApprovalDecisionCommentInput & {
  id: string;
  scopeLabel: string;
};

export type EstimateApprovalSubmissionOverview = {
  coveragePercent: number | null;
  exceptionCount: number | null;
  openQuestionsCount: number | null;
  openAssumptionCount: number | null;
  openMissingPieceCount: number | null;
  clarifyWithClientCount: number | null;
  marginPercent: number | null;
};

/** The parts of the approval card, one under the other, a hairline between them. */
export const APPROVAL_SECTION_CLASS = "@container border-t border-border-subtle pt-4 first:border-t-0 first:pt-0";

export const SUBMIT_PANEL_QUERY_PARAM = "approvalSubmit";

type BadgeVariant = NonNullable<BadgeProps["variant"]>;

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("fr-FR", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

export const SCOPE_LABELS: Record<EstimateReviewCommentScope, string> = {
  project: "Affaire",
  lot: "Lot",
  line: "Ligne",
  exception: "Exception",
  hypothesis: "Hypothèse",
  approval_rule: "Exception",
};

export const CORRECTION_STATUS_META: Record<
  EstimateReviewCorrectionStatus,
  {
    label: string;
    variant: BadgeVariant;
  }
> = {
  pending: {
    label: "À traiter",
    variant: "warning",
  },
  corrected: {
    label: "Corrigé",
    variant: "success",
  },
  to_discuss: {
    label: "À discuter",
    variant: "info",
  },
};

export const DECISION_META: Record<
  EstimateReviewDecision,
  {
    badgeLabel: string;
    badgeVariant: BadgeVariant;
    buttonLabel: string;
    requiresComment: boolean;
    successTitle: string;
  }
> = {
  approved: {
    badgeLabel: "Approuvée",
    badgeVariant: "success",
    buttonLabel: "Approuver",
    requiresComment: false,
    successTitle: "Version approuvée",
  },
  approved_with_reservations: {
    badgeLabel: "Approuvée sous réserve",
    badgeVariant: "warning",
    buttonLabel: "Approuver sous réserve",
    requiresComment: true,
    successTitle: "Version approuvée sous réserve",
  },
  changes_requested: {
    badgeLabel: "À corriger",
    badgeVariant: "danger",
    buttonLabel: "Renvoyer en correction",
    requiresComment: true,
    successTitle: "Renvoyé en correction",
  },
};

export const REVIEW_SCOPE_ORDER = [
  "exception",
  "hypothesis",
  "lot",
  "line",
  "project",
  "approval_rule",
] as const satisfies readonly EstimateReviewCommentScope[];

export function formatDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "—";
  }

  return DATE_TIME_FORMATTER.format(date);
}

export function getTargetOptions(
  summary: EstimateApprovalSummary,
  scopeType: EstimateReviewCommentScope
) {
  if (scopeType === "project") {
    return [summary.commentTargets.project];
  }

  if (scopeType === "lot") {
    return summary.commentTargets.lots;
  }

  if (scopeType === "line") {
    return summary.commentTargets.lines;
  }

  if (scopeType === "exception") {
    return summary.commentTargets.exceptions;
  }

  if (scopeType === "hypothesis") {
    return summary.commentTargets.hypotheses;
  }

  return summary.commentTargets.approvalRules;
}

export function DecisionBadge({
  decision,
}: Readonly<{
  decision: EstimateReviewDecision;
}>) {
  const meta = DECISION_META[decision];

  return <Badge variant={meta.badgeVariant}>{meta.badgeLabel}</Badge>;
}

export function percentLabel(value: number | null) {
  if (value === null || !Number.isFinite(value)) {
    return "Indisponible";
  }

  return formatPercent(value);
}

export function formatCount(value: number | null) {
  if (value === null || !Number.isFinite(value)) {
    return "Indisponible";
  }

  return COUNT_FORMAT.format(value);
}

export function formatCurrencyDelta(value: number | null) {
  if (value === null || !Number.isFinite(value)) {
    return "Indisponible";
  }

  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 0,
    signDisplay: "always",
  }).format(value / 100);
}

export function setSubmitPanelUrlState(nextOpen: boolean, clearApprovalTarget = false) {
  if (typeof window === "undefined") {
    return;
  }

  const nextUrl = new URL(window.location.href);
  if (nextOpen) {
    nextUrl.searchParams.set(SUBMIT_PANEL_QUERY_PARAM, "open");
  } else {
    nextUrl.searchParams.delete(SUBMIT_PANEL_QUERY_PARAM);
  }

  const previous = window.location.href;
  const clearHash = !nextOpen && clearApprovalTarget && nextUrl.hash === "#approval";
  if (clearHash) nextUrl.hash = "";
  window.history.replaceState(window.history.state, "", nextUrl);
  // replaceState does not notify listeners. Release the target so the same link can reopen the form.
  if (clearHash) {
    window.dispatchEvent(new HashChangeEvent("hashchange", { oldURL: previous, newURL: nextUrl.href }));
  }
}

const REGISTER_KIND = Object.values(AFFAIRE_REGISTER_KIND_LABELS).join("|");
// « Contrôle technique » is a kind of its own: it stays before its point.
const REGISTER_POINT = `(?:${REGISTER_KIND}|Contrôle technique) : `;

/** What the register asks, when neither the group nor the link under it says so. */
const REGISTER_LEADS: Record<string, string> = {
  "register:critical_open_questions": "Hypothèses ouvertes",
  "register:open_questions_pending": "Hypothèses ouvertes",
  "register:client_missing_documents_required": "À demander au client",
  "register:client_clarification_required": "À clarifier avec le client",
};

/**
 * The points a register signal names, without the sentence and the prefixes its message puts around them (built by
 * `buildAffaireRegisterSubmissionSignalMessage`). `null` for any other message, which is then shown whole.
 */
export function readRegisterSignalPoints(signal: Pick<EstimateApprovalSubmissionSignal, "id" | "message">) {
  if (!signal.id.startsWith("register:")) return null;
  const start = signal.message.search(new RegExp(` ${REGISTER_POINT}`));
  if (start < 0) return null;
  return {
    lead: REGISTER_LEADS[signal.id] ?? null,
    points: signal.message.slice(start + 1).split(new RegExp(` · (?=${REGISTER_POINT})`))
      .map((point) => point.replace(new RegExp(`^(?:${REGISTER_KIND}) : `), "")),
  };
}

function buildRegisterHref(projectId: string, signalId: string) {
  if (!signalId.startsWith("register:")) {
    return null;
  }

  if (signalId === "register:critical_open_questions") {
    return buildAffaireRegisterSearchHref({
      pathname: `/dashboard/affaires/${projectId}`,
      searchParams: new URLSearchParams(),
      status: "open",
      severity: "critical",
      kind: null,
      cursor: null,
    });
  }

  if (signalId === "register:client_clarification_required") {
    return buildAffaireRegisterSearchHref({
      pathname: `/dashboard/affaires/${projectId}`,
      searchParams: new URLSearchParams(),
      status: "clarify_with_client",
      severity: null,
      kind: null,
      cursor: null,
    });
  }

  if (signalId === "register:open_questions_pending") {
    return buildAffaireRegisterSearchHref({
      pathname: `/dashboard/affaires/${projectId}`,
      searchParams: new URLSearchParams(),
      status: "open",
      severity: null,
      kind: null,
      cursor: null,
    });
  }

  return `/dashboard/affaires/${projectId}`;
}

export function resolveSubmissionSignalAction(input: {
  projectId: string;
  signal: EstimateApprovalSubmissionSignal;
}) {
  if (input.signal.actionHref) {
    return {
      href: input.signal.actionHref,
      label: input.signal.actionLabel?.trim() || "Ouvrir le registre",
    };
  }

  switch (input.signal.id) {
    case "register:critical_open_questions":
      return {
        href:
          buildRegisterHref(input.projectId, input.signal.id) ??
          `/dashboard/affaires/${input.projectId}`,
        label: "Ouvrir les points critiques",
      };
    case "register:open_questions_pending":
      return {
        href:
          buildRegisterHref(input.projectId, input.signal.id) ??
          `/dashboard/affaires/${input.projectId}`,
        label: "Ouvrir les points ouverts",
      };
    case "register:client_clarification_required":
      return {
        href:
          buildRegisterHref(input.projectId, input.signal.id) ??
          `/dashboard/affaires/${input.projectId}`,
        label: "Ouvrir les clarifications client",
      };
    default:
      return null;
  }
}
