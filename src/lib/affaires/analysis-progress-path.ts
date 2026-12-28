/**
 * Where the dashboard reads the analysis progress. The dashboard shell polls it on every page, so this module stays
 * free of zod: analysis-progress-contract.ts builds its schemas when it loads and re-exports this path.
 */
export const AFFAIRE_ANALYSIS_PROGRESS_PATH = "/api/affaires/analysis-progress";

// Scoped to an affaire, stable across retries and publication.
export const BRIEF_PROGRESS_ID = "brief";
export function isBriefProgress(line: { kind: string; id: string }) {
  return line.kind === "dossier" && line.id === BRIEF_PROGRESS_ID;
}
