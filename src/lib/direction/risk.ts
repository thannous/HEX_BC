import type { DirectionAlertLevel } from "@/lib/direction/alerts";

/** How much a file asks for the direction's attention: the four words of the approvals, the cockpit and its alerts. */
export type RiskState = "critical" | "review" | "low" | "unknown";

/** The one word and the one tint (a `Badge` variant) of each state: show it with `RiskBadge`. */
export const RISK_STATES = {
  critical: { label: "Risque critique", variant: "danger" },
  review: { label: "Risque à examiner", variant: "warning" },
  low: { label: "Risque faible", variant: "info" },
  unknown: { label: "Risque non évalué", variant: "neutral" },
} as const satisfies Record<RiskState, { label: string; variant: string }>;

/**
 * The state of a file from its score out of 100 (critical from 70, to examine from 40) and, where the screen counts
 * them, its open alerts: a critical one is a critical risk, any other a risk to examine.
 */
export function riskStateOf(score: number | null, alertLevels: readonly DirectionAlertLevel[] = []): RiskState {
  if (alertLevels.includes("critical") || (score !== null && score >= 70)) return "critical";
  if (score === null) return "unknown";
  return score >= 40 || alertLevels.length > 0 ? "review" : "low";
}

/** The state one alert says by its own level. */
export const ALERT_RISK_STATES = { critical: "critical", warning: "review", info: "low" } as const satisfies
  Record<DirectionAlertLevel, RiskState>;
