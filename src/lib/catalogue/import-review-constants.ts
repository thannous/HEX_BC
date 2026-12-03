/**
 * Values the supplier reference queue shares with its route, without zod: the screen loads this module, and
 * import-review-contract.ts builds its schemas on it and re-exports it.
 */

export const PENDING_REFERENCE_PAGE_SIZES = [25, 50, 100] as const;

export const REFERENCE_QUEUE_CHANGED = "La liste des références à vérifier a changé. Actualisez-la avant de confirmer à nouveau.";
