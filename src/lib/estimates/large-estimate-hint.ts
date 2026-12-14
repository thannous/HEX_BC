/**
 * Creation and bulk copies increment `content_revision` once per item, so a version below this
 * revision holds fewer items than one page of the item reader. A size hint only, never a count:
 * edits raise the revision too, and every reader still checks what it actually reads.
 */
export const LARGE_ESTIMATE_REVISION = 1000;

export function isLikelyLargeEstimate(version: { content_revision?: number | null } | null | undefined): boolean {
  return (version?.content_revision ?? 0) >= LARGE_ESTIMATE_REVISION;
}
