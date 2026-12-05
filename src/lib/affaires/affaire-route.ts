// The affaire's addresses: the hub and the pages under it. Kept apart from the sections' labels and icons so the
// shell can tell an affaire address without loading them.

const AFFAIRE_ROUTE = /^\/dashboard\/affaires\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/[^?#]*)?$/i;

/** The affaire an address belongs to, the first segment under it ("" on the hub) and the segments after it. */
export function parseAffaireRoute(pathname: string): { projectId: string; segment: string; depth: number } | null {
  const match = AFFAIRE_ROUTE.exec(pathname);
  if (!match) return null;
  const segments = (match[2] ?? "").split("/").filter(Boolean);
  return { projectId: match[1].toLowerCase(), segment: segments[0] ?? "", depth: segments.length };
}
