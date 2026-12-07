/** The list and the server use the same search term to identify the displayed results. */
export function normalizeAffaireSearch(value: string): string | null {
  const term = value.trim();
  return term.length > 0 && term.length <= 120 ? term : null;
}
