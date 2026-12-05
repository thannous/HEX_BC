// The affaire's addresses: the hub and the pages under it. Kept apart from the sections' labels and icons so the
// shell can tell an affaire address without loading them.

/**
 * `z.uuid()`'s rule, copied so the shell's first bundle does not carry zod (a test holds it to zod's own pattern).
 */
export const AFFAIRE_ID = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
const AFFAIRE_ROUTE = /^\/dashboard\/affaires\/([^/?#]+)(\/[^?#]*)?$/;

/**
 * An affaire id as its pages accept it: `z.uuid()`'s own rule, so the shell never builds the navigation of an affaire
 * the layout turns away (an id shaped like a UUID without its version and variant digits, for example).
 */
export function isAffaireId(value: string) {
  return AFFAIRE_ID.test(value);
}

/** The affaire an address belongs to, the first segment under it ("" on the hub) and the segments after it. */
export function parseAffaireRoute(pathname: string): { projectId: string; segment: string; depth: number } | null {
  const match = AFFAIRE_ROUTE.exec(pathname);
  if (!match || !isAffaireId(match[1])) return null;
  const segments = (match[2] ?? "").split("/").filter(Boolean);
  return { projectId: match[1].toLowerCase(), segment: segments[0] ?? "", depth: segments.length };
}
