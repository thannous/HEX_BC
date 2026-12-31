export const AFFAIRE_SEARCH_MAX_LENGTH = 120;

/** The list and the server use the same search term to identify the displayed results. */
export function normalizeAffaireSearch(value: string): string | null {
  const term = value.trim();
  return term.length > 0 && term.length <= AFFAIRE_SEARCH_MAX_LENGTH ? term : null;
}
