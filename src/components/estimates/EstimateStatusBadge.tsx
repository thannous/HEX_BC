import { Badge, type BadgeProps } from "@/components/ui/badge";
import { ESTIMATE_STATES, type EstimateState } from "@/lib/estimates/status";

/** The state of an estimate as a tag: `size="sm"` in a table, the default size beside a title. */
export function EstimateStatusBadge({ status, ...props }: Readonly<{ status: EstimateState }
  & Omit<BadgeProps, "variant" | "children">>) {
  const { label, variant } = ESTIMATE_STATES[status];
  return <Badge variant={variant} {...props}>{label}</Badge>;
}
