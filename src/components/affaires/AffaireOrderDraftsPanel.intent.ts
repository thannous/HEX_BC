const INTENT_STORAGE_PREFIX = "estimate-purchase-intent:v1:";

export function readStoredIntent(versionId: string) {
  const stored = window.localStorage.getItem(
    `${INTENT_STORAGE_PREFIX}${versionId}`,
  );
  if (!stored) return null;
  const parsed: unknown = JSON.parse(stored);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("versionId" in parsed) ||
    !("idempotencyKey" in parsed) ||
    parsed.versionId !== versionId ||
    typeof parsed.idempotencyKey !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      parsed.idempotencyKey,
    )
  ) {
    return null;
  }
  return parsed.idempotencyKey;
}

export function storeIntent(versionId: string, idempotencyKey: string) {
  window.localStorage.setItem(
    `${INTENT_STORAGE_PREFIX}${versionId}`,
    JSON.stringify({ versionId, idempotencyKey }),
  );
  if (readStoredIntent(versionId) !== idempotencyKey)
    throw new Error("Intention non conservée.");
}

export function clearStoredIntent(versionId: string) {
  try {
    window.localStorage.removeItem(`${INTENT_STORAGE_PREFIX}${versionId}`);
  } catch {
    // A remaining key can only trigger a read on the next visit, never a creation.
  }
}
