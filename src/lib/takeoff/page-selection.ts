// The pages of one piece, as the estimator types them in the métré preparation: « 1-3, 5 », « 2 à 4 ; 7 », « 12 ».
// An entry that does not name pages is refused with its reason and never stands for other pages: no page is dropped,
// added or guessed (an empty entry is every page of the piece, as the field says).

/** The most pages one piece may retain (the preparation schema's bound). */
export const MAX_SELECTED_PAGES = 2000;
/** No piece has more pages: a larger number is a typing slip, and past the safe integers the server refuses it. */
const MAX_PAGE_NUMBER = 99_999;

export type PageSelection = { pages: number[] } | { error: string };

const TOKEN = /^(\d+)(?:-(\d+))?$/;

/**
 * The pages a typed entry names, sorted and once each, or why it names none. Pages and ranges are separated by commas,
 * semicolons or spaces; a range is written with a hyphen or a dash (« 1-3 », « 1 – 3 ») or « à » (« 1 à 3 »), in
 * either order. `pageCount`, when known, refuses a page past the end of the piece.
 */
export function parsePageSelection(text: string, pageCount: number | null = null): PageSelection {
  const normalized = text.trim().replace(/\s+à\s+/giu, "-").replace(/\s*[-‐-―−]\s*/gu, "-");
  if (normalized === "") return { pages: [] };
  const tokens = normalized.split(/[\s,;]+/u).filter(Boolean);
  // Separators alone name no page: only an empty entry means every page.
  if (tokens.length === 0) return { error: "Indiquez des pages, ou videz le champ pour lire toutes les pages." };
  const pages = new Set<number>();
  for (const token of tokens) {
    const match = TOKEN.exec(token);
    if (!match) return { error: `« ${token} » n’est ni une page ni une plage de pages.` };
    const first = Number(match[1]), last = match[2] === undefined ? first : Number(match[2]);
    const low = Math.min(first, last), high = Math.max(first, last);
    if (low < 1) return { error: `« ${token} » : la première page est la page 1.` };
    if (pageCount !== null && high > pageCount) {
      return { error: `« ${token} » dépasse la dernière page de la pièce (${pageCount}).` };
    }
    if (high - low >= MAX_SELECTED_PAGES) return { error: `Au plus ${MAX_SELECTED_PAGES.toLocaleString("fr-FR")} pages par pièce.` };
    if (high > MAX_PAGE_NUMBER) return { error: `« ${token} » : aucune pièce n’a autant de pages.` };
    for (let page = low; page <= high; page += 1) pages.add(page);
    if (pages.size > MAX_SELECTED_PAGES) return { error: `Au plus ${MAX_SELECTED_PAGES.toLocaleString("fr-FR")} pages par pièce.` };
  }
  return { pages: [...pages].sort((a, b) => a - b) };
}

/** Pages as the field shows them: runs as ranges, « 1-3, 5 ». */
export function formatPageSelection(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const start = sorted[index]!;
    while (index + 1 < sorted.length && sorted[index + 1] === sorted[index]! + 1) index += 1;
    parts.push(sorted[index] === start ? String(start) : `${start}-${sorted[index]}`);
  }
  return parts.join(", ");
}
