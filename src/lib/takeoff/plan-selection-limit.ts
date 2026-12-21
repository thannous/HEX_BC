import { isLocalRuntimeBuild } from "@/lib/local-runtime";

// Only the persistent local dev launcher installs the matching PostgreSQL checks.
// Uploads, hosted builds, local production builds and isolated Army stacks keep their own budgets.
export const PLAN_SELECTION_LIMIT = process.env.NODE_ENV === "development"
  && process.env.NEXT_PUBLIC_MERGEONE_DEV_PLAN_LIMIT === "50" && isLocalRuntimeBuild() ? 50 : 20;
export const planSelectionMessage = "Choisissez au maximum " + PLAN_SELECTION_LIMIT + " plans.";
