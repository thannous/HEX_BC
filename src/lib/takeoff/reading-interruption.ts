import type { ReadingRecovery } from "./reading-recovery";

/** Navigation and copy depend on an allow-listed cause. Never send provider errors to the dashboard. */
export const readingIssues = [
  "control", "document", "changed", "access", "budget", "uncertain", "host", "wait", "retry", "unavailable",
] as const;
export type ReadingIssue = (typeof readingIssues)[number];

export function readingIssue(code: string | null, incompleteControl: boolean): ReadingIssue {
  if (incompleteControl) return "control";
  switch (code) {
    case "TAKEOFF_FILE_TYPE_INVALID":
    case "TAKEOFF_PDF_CORRUPTED":
    case "TAKEOFF_PDF_NOT_INTERPRETABLE":
    case "TAKEOFF_FILE_TOO_LARGE":
    case "AI_SAFETY": return "document";
    case "TAKEOFF_PREPARATION_SOURCE_CHANGED":
    case "TAKEOFF_JOB_NOT_RETRIABLE": return "changed";
    case "FORBIDDEN": return "access";
    case "TAKEOFF_LEVEL_C_BUDGET_EXCEEDED":
    case "TAKEOFF_REQUEST_BUDGET_EXHAUSTED": return "budget";
    case "TAKEOFF_USAGE_UNRECORDED":
    case "TAKEOFF_WORKER_OUTCOME_UNKNOWN": return "uncertain";
    case "TAKEOFF_WORKER_NOT_STARTED":
    case "TAKEOFF_WORKER_HOST_SILENT":
    case "TAKEOFF_WORKER_QUEUE_EXPIRED": return "host";
    case "AI_RATE_LIMIT": return "wait";
    default: return "retry";
  }
}

/** A part is one measurement followed by one check in automatic mode, one reading otherwise. */
export function retainedReading({ mode, calls, total }: ReadingRecovery) {
  if (calls === total) return {
    title: mode === "list" ? "Postes relevés" : "Lectures terminées",
    next: "Les relevés enregistrés seront réutilisés pour terminer le traitement.",
  };
  if (mode === "automatic" && calls % 2 === 1) {
    const last = calls + 1 === total;
    return {
      title: total === 2 ? "Mesure conservée" : "Mesure conservée · partie " + (calls + 1) / 2 + " sur " + total / 2,
      next: last ? "Reprenez le contrôle sans refaire la mesure."
        : "Le contrôle reprendra sur cette mesure. Les parties suivantes restent à lire.",
    };
  }
  const count = mode === "automatic" ? calls / 2 : calls;
  return {
    title: count === 1 ? "1 partie conservée" : count + " parties conservées",
    next: "La lecture reprendra à la partie " + (count + 1) + ", sans relire les parties enregistrées.",
  };
}
