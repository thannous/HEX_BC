import type { StateSignKind } from "@/components/ui/state-sign";
import type {
  TakeoffDpgfComparisonProof,
  TakeoffDpgfReviewDecision,
  TakeoffDpgfReviewStatus,
  TakeoffRiskSeverity,
  TakeoffRiskStatus,
} from "@/lib/takeoff/types";

export type ReviewStatusFilter = TakeoffDpgfReviewStatus | "all";
export type SortKey = "position" | "confidence_desc" | "delta_desc" | "matching_desc";
export type ProofKind = TakeoffDpgfComparisonProof["kind"];

export const STATUS_LABELS: Record<ReviewStatusFilter, string> = {
  all: "Tous statuts",
  reliable_match: "Fiable",
  to_confirm: "À confirmer",
  significant_gap: "Écart fort",
  unlinked: "Sans preuve",
  forced_manual: "Revue manuelle",
};

/**
 * The sign beside each status word: a reliable line is validated, a gap blocks, a line without proof has no source, and
 * the two lines a person must still judge are proposed.
 */
export const STATUS_SIGN: Record<TakeoffDpgfReviewStatus, StateSignKind> = {
  reliable_match: "validated",
  to_confirm: "proposed",
  significant_gap: "blocking",
  unlinked: "manual",
  forced_manual: "proposed",
};

export const DECISION_LABELS: Record<TakeoffDpgfReviewDecision, string> = {
  keep_dpgf: "Garder DPGF",
  keep_takeoff: "Garder métré",
  manual_fix: "Corriger manuellement",
  out_of_scope: "Hors périmètre",
};

export const PROOF_KIND_LABELS: Record<ProofKind, string> = {
  fact: "Faits",
  hypothesis: "Hypothèses",
  inference: "Inférences",
};

export const RISK_SEVERITY_LABELS: Record<TakeoffRiskSeverity, string> = {
  info: "Info",
  warning: "Attention",
  critical: "Critique",
};

/**
 * The sign beside each risk word: a critical risk blocks, a warning is to verify, an information has nothing to settle
 * (the neutral dash).
 */
export const RISK_SEVERITY_SIGN: Record<TakeoffRiskSeverity, StateSignKind> = {
  info: "manual",
  warning: "proposed",
  critical: "blocking",
};

export const RISK_SEVERITY_VARIANT: Record<
  TakeoffRiskSeverity,
  "info" | "warning" | "danger"
> = {
  info: "info",
  warning: "warning",
  critical: "danger",
};

export const RISK_STATUS_LABELS: Record<TakeoffRiskStatus, string> = {
  to_process: "À traiter",
  assumed: "Assumé",
  false_positive: "Faux positif",
};

export const RISK_STATUS_VARIANT: Record<
  TakeoffRiskStatus,
  "warning" | "success" | "neutral"
> = {
  to_process: "warning",
  assumed: "success",
  false_positive: "neutral",
};

export const PROOF_TYPE_LABELS: Record<TakeoffDpgfComparisonProof["type"], string> = {
  dpgf: "DPGF",
  takeoff: "Métré",
  plan_zone: "Plan",
  formula: "Formule",
  price_source: "Prix",
  comment: "Note",
};

export const SORT_OPTIONS: Array<{ value: SortKey; label: string }> = [
  { value: "position", label: "Position DPGF" },
  { value: "confidence_desc", label: "Confiance décr." },
  { value: "delta_desc", label: "Écart décr." },
  { value: "matching_desc", label: "Pertinence décr." },
];

export const STATUS_OPTIONS: Array<{ value: ReviewStatusFilter; label: string }> = [
  { value: "all", label: STATUS_LABELS.all },
  { value: "reliable_match", label: STATUS_LABELS.reliable_match },
  { value: "to_confirm", label: STATUS_LABELS.to_confirm },
  { value: "significant_gap", label: STATUS_LABELS.significant_gap },
  { value: "unlinked", label: STATUS_LABELS.unlinked },
  { value: "forced_manual", label: STATUS_LABELS.forced_manual },
];
