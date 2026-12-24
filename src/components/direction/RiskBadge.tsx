import { Badge, type BadgeProps } from "@/components/ui/badge";
import { RISK_STATES, type RiskState } from "@/lib/direction/risk";

/** « Risque critique · 82/100 »: a file's risk as a tag, with its score when there is one. */
export function RiskBadge({ state, score, ...props }: Readonly<{ state: RiskState; score?: number | null }>
  & Omit<BadgeProps, "variant" | "children">) {
  const { label, variant } = RISK_STATES[state];
  return <Badge variant={variant} {...props}>{label}{typeof score === "number" ? ` · ${score}/100` : ""}</Badge>;
}
