/**
 * Where the dashboard reads the analysis progress. The dashboard shell polls it on every page, so this module stays
 * free of zod: analysis-progress-contract.ts builds its schemas when it loads and re-exports this path.
 */
export const AFFAIRE_ANALYSIS_PROGRESS_PATH = "/api/affaires/analysis-progress";
