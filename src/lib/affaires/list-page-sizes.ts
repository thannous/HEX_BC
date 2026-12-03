/**
 * Page sizes of the affaires list, without zod: the list screen loads this module, and schemas.ts builds the list
 * query schemas on it and re-exports it.
 */
export const AFFAIRE_PAGE_SIZE_OPTIONS = [20, 50, 100, 1000] as const;
export type AffairePageSize = (typeof AFFAIRE_PAGE_SIZE_OPTIONS)[number];
