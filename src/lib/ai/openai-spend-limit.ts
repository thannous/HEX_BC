/** Explicit account or model spending limits. A plain 429 is only a temporary rate limit. */
export const SPEND_CODES: ReadonlySet<string> = new Set(["insufficient_quota", "credit_balance_exhausted", "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded", "organization_usage_limit_exceeded", "billing_hard_limit_reached", "billing_not_active"]);
