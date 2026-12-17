export function formatEstimateReference(
  baseReference: string | null | undefined,
  versionNumber: number
): string | null {
  const normalizedReference = baseReference?.trim();
  if (!normalizedReference) return null;
  const normalizedVersionNumber = Number.isFinite(versionNumber)
    ? Math.max(1, Math.trunc(versionNumber))
    : 1;

  return normalizedVersionNumber > 1
    ? `${normalizedReference}_V${normalizedVersionNumber}`
    : normalizedReference;
}

/** A project keeps its base DEV identifier across revisions. Legacy and unnumbered projects
 * have no automatic reference. Never allocate a number from a preview or the next counter. */
export function projectReferenceForDisplay(manual?: string | null, issued?: string | null) {
  return manual?.trim() || issued?.trim().match(/^([A-Z0-9]{1,5}-DEV-\d{4}-[1-9]\d{0,4})(?:_V[1-9]\d*)?$/u)?.[1] || null;
}
