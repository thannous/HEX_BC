import { getRootPayload, pickRecord, toBooleanValue, extractBoolean } from "@/lib/estimates/client-json";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { requestJsonUncoordinated as requestJson } from "@/lib/estimates/client-http";
import { ESTIMATE_DRAFT_LOCK_SESSION_HEADER, RETIRE_DRAFT_LOCK_SESSION_HEADER, normalizeEstimateDraftLockSessionId } from "@/lib/estimates/lock-session";
import { getEstimateDraftLockSessionId, holdEstimateDraftLockSessionLiveness, replaceRejectedDraftLockSession, retireEstimateDraftLockSessionId } from "@/lib/estimates/draft-lock-session-client";
import { isRecord, toNonEmptyString } from "@/lib/value-guards";

export type EstimateDraftLock = {
  versionId: string;
  userId: string | null;
  holderName: string | null;
  lockedAt: string | null;
  expiresAt: string | null;
  isOwnedByCurrentUser: boolean | null;
  isOwnedByCurrentSession: boolean | null;
  /** Identité de page du détenteur, telle que le serveur l'expose (`session_id`). */
  sessionId?: string | null;
};

export type AcquireEstimateDraftLockResult = {
  acquired: boolean;
  lock: EstimateDraftLock | null;
};

export type RenewEstimateDraftLockResult = {
  renewed: boolean;
  lock: EstimateDraftLock | null;
};

export type ReleaseEstimateDraftLockOptions = {
  force?: boolean;
  keepalive?: boolean;
  /**
   * Libère le bail d'une autre identité de page que celle de ce document :
   * réservé au bail laissé par un document mort de cet onglet (TI-665).
   */
  sessionId?: string;
  /**
   * L'acquisition que cette libération referme (`latestDraftLockAcquisition`). Si un autre écran de la page a repris le
   * bail depuis, il est à lui : rien n'est envoyé.
   */
  acquisition?: number;
};

export type ReleaseEstimateDraftLockResult = {
  released: boolean;
};

export function parseEstimateDraftLock(
  payload: unknown,
  fallbackVersionId?: string
): EstimateDraftLock | null {
  const root = getRootPayload(payload);
  if (!isRecord(root)) return null;

  const lockEntity =
    pickRecord(root, ["lock", "draft_lock", "draftLock"]) ??
    pickRecord(root, ["data"]) ??
    root;

  const holderEntity = pickRecord(lockEntity, [
    "holder",
    "owner",
    "profile",
    "profiles",
    "locked_by",
  ]);

  const versionId =
    toNonEmptyString(lockEntity.version_id) ??
    toNonEmptyString(lockEntity.versionId) ??
    toNonEmptyString(root.version_id) ??
    toNonEmptyString(root.versionId) ??
    fallbackVersionId ??
    null;

  if (!versionId) return null;

  const userId =
    toNonEmptyString(lockEntity.user_id) ??
    toNonEmptyString(lockEntity.userId) ??
    toNonEmptyString(lockEntity.locked_by_user_id) ??
    (holderEntity
      ? toNonEmptyString(holderEntity.user_id) ?? toNonEmptyString(holderEntity.id)
      : null) ??
    null;

  const holderName =
    toNonEmptyString(lockEntity.holder_name) ??
    toNonEmptyString(lockEntity.holderName) ??
    toNonEmptyString(lockEntity.locked_by_name) ??
    toNonEmptyString(lockEntity.lockedByName) ??
    (holderEntity
      ? toNonEmptyString(holderEntity.full_name) ??
        toNonEmptyString(holderEntity.fullName) ??
        toNonEmptyString(holderEntity.name)
      : null) ??
    null;

  const lockedAt =
    toNonEmptyString(lockEntity.locked_at) ??
    toNonEmptyString(lockEntity.lockedAt) ??
    null;

  const expiresAt =
    toNonEmptyString(lockEntity.expires_at) ??
    toNonEmptyString(lockEntity.expiresAt) ??
    null;

  const isOwnedByCurrentUser =
    toBooleanValue(lockEntity.is_current_user) ??
    toBooleanValue(lockEntity.isCurrentUser) ??
    toBooleanValue(lockEntity.is_owner) ??
    toBooleanValue(lockEntity.isOwnedByCurrentUser) ??
    toBooleanValue(lockEntity.owned_by_current_user) ??
    toBooleanValue(lockEntity.ownedByCurrentUser) ??
    toBooleanValue(root.is_owner) ??
    toBooleanValue(root.isOwnedByCurrentUser) ??
    toBooleanValue(root.owned_by_current_user) ??
    toBooleanValue(root.ownedByCurrentUser) ??
    null;

  const isOwnedByCurrentSession =
    toBooleanValue(lockEntity.is_current_session) ??
    toBooleanValue(lockEntity.isCurrentSession) ??
    toBooleanValue(lockEntity.is_owned_by_current_session) ??
    toBooleanValue(lockEntity.isOwnedByCurrentSession) ??
    toBooleanValue(root.is_current_session) ??
    toBooleanValue(root.isOwnedByCurrentSession) ??
    null;

  const sessionId = normalizeEstimateDraftLockSessionId(
    toNonEmptyString(lockEntity.session_id) ?? toNonEmptyString(lockEntity.sessionId)
  );

  return {
    versionId,
    userId,
    holderName,
    lockedAt,
    expiresAt,
    isOwnedByCurrentUser,
    isOwnedByCurrentSession,
    sessionId,
  };
}

export function buildEstimateDraftLockPath(
  versionId: string,
  options?: { force?: boolean }
) {
  const query = new URLSearchParams();
  if (options?.force) {
    query.set("force", "1");
  }

  const basePath = `/api/estimates/${versionId}/lock`;
  const queryString = query.toString();
  if (!queryString) return basePath;
  return `${basePath}?${queryString}`;
}

let discarded = false;
const draftLeaseRequestsInFlight = new Map<string, number>();

// The editor can load after beforeunload and still obtain a lease before pagehide.
// Keep grants until the document explicitly releases them or is discarded.
const unreleasedDraftLeases = new Map<string, "granted" | "unknown">();

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", (event) => {
    // A page kept in the back/forward cache may come back and still uses its lease.
    if (event.persisted) return;
    discarded = true;
    const released = new Set([...unreleasedDraftLeases.keys(), ...draftLeaseRequestsInFlight.keys()]);
    for (const versionId of released) {
      const retire = draftLeaseRequestsInFlight.has(versionId) || unreleasedDraftLeases.get(versionId) === "unknown";
      void requestJson(buildEstimateDraftLockPath(versionId), {
        method: "DELETE", keepalive: true, headers: retire ? { [RETIRE_DRAFT_LOCK_SESSION_HEADER]: "1" } : {},
      }, "Impossible de libérer le verrou de brouillon.").catch(() => undefined);
    }
    // After the release is sent, so that a reload cannot reuse this identity: a delayed DELETE
    // (scoped by version, user and session) would otherwise delete the reloaded document's lease.
    released.forEach(retireEstimateDraftLockSessionId);
  });
}

async function requestDraftLease<T extends { acquired: boolean }>(
  versionId: string,
  request: () => Promise<T>,
  retryRetired = true
): Promise<T> {
  if (discarded) throw new Error("Cette page d’édition a été fermée.");
  const sessionId = getEstimateDraftLockSessionId(versionId);
  holdEstimateDraftLockSessionLiveness(sessionId);
  draftLeaseRequestsInFlight.set(versionId, (draftLeaseRequestsInFlight.get(versionId) ?? 0) + 1);
  // null: unknown outcome (lost reply, server error), counted as granted.
  let granted: boolean | null = null;
  try {
    const result = await request();
    granted = result.acquired;
    return result;
  } catch (error) {
    if (isEstimateApiError(error) && error.status < 500) granted = false;
    if (isEstimateApiError(error) && error.code === "DRAFT_LOCK_SESSION_RETIRED" && !discarded && retryRetired) {
      if (replaceRejectedDraftLockSession(versionId, sessionId)) unreleasedDraftLeases.delete(versionId);
      return requestDraftLease(versionId, request, false);
    }
    throw error;
  } finally {
    const remaining = (draftLeaseRequestsInFlight.get(versionId) ?? 1) - 1;
    if (remaining > 0) draftLeaseRequestsInFlight.set(versionId, remaining);
    else draftLeaseRequestsInFlight.delete(versionId);
    if (typeof window !== "undefined" && granted !== false && getEstimateDraftLockSessionId(versionId) === sessionId &&
        unreleasedDraftLeases.get(versionId) !== "unknown") {
      unreleasedDraftLeases.set(versionId, granted === null ? "unknown" : "granted");
    }
  }
}

const RELEASE_WAIT_MS = 5_000;
const pendingReleases = new Map<string, Promise<unknown>>();
const acquisitions = new Map<string, number>();

/** Every screen of the page shares one identity: a release still travelling would remove the lease asked for after it. */
function afterPendingRelease<T>(versionId: string, request: () => Promise<T>): Promise<T> {
  const pending = pendingReleases.get(versionId);
  return pending ? pending.then(request) : request();
}

function trackPendingRelease(versionId: string, release: Promise<unknown>) {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const pending = Promise.race([
    Promise.allSettled([release, pendingReleases.get(versionId)]),
    new Promise((resolve) => { timeoutId = setTimeout(resolve, RELEASE_WAIT_MS); }),
  ]).then(() => {
    clearTimeout(timeoutId);
    if (pendingReleases.get(versionId) === pending) pendingReleases.delete(versionId);
  });
  pendingReleases.set(versionId, pending);
}

/** The rank of the latest acquisition this page asked for, to release that one and no later one. */
export function latestDraftLockAcquisition(versionId: string) {
  return acquisitions.get(versionId) ?? 0;
}

function requestNewDraftLease(versionId: string, request: () => Promise<AcquireEstimateDraftLockResult>) {
  acquisitions.set(versionId, latestDraftLockAcquisition(versionId) + 1);
  return afterPendingRelease(versionId, () => requestDraftLease(versionId, request));
}

export function acquireEstimateDraftLock(
  versionId: string
): Promise<AcquireEstimateDraftLockResult> {
  return requestNewDraftLease(versionId, () => requestEstimateDraftLockAcquisition(versionId));
}

export function takeoverEstimateDraftLock(
  versionId: string
): Promise<AcquireEstimateDraftLockResult> {
  return requestNewDraftLease(versionId, () => requestEstimateDraftLockTakeover(versionId));
}

export function renewEstimateDraftLock(
  versionId: string,
  options: { signal?: AbortSignal } = {}
): Promise<RenewEstimateDraftLockResult> {
  holdEstimateDraftLockSessionLiveness(getEstimateDraftLockSessionId(versionId));
  return afterPendingRelease(versionId, () => requestEstimateDraftLockRenewal(versionId, options));
}

export async function releaseEstimateDraftLock(
  versionId: string,
  options: ReleaseEstimateDraftLockOptions = {}
): Promise<ReleaseEstimateDraftLockResult> {
  if (options.acquisition !== undefined && options.acquisition !== latestDraftLockAcquisition(versionId)) {
    return { released: false };
  }
  // A plain DELETE can precede a POST whose reply was lost. Keep the unknown outcome until pagehide.
  if (!options.sessionId && unreleasedDraftLeases.get(versionId) !== "unknown") unreleasedDraftLeases.delete(versionId);
  try {
    const request = requestJson<unknown>(
      buildEstimateDraftLockPath(versionId, { force: options.force }),
      {
        method: "DELETE",
        keepalive: options.keepalive,
        ...(options.sessionId
          ? { headers: { [ESTIMATE_DRAFT_LOCK_SESSION_HEADER]: options.sessionId } }
          : {}),
      },
      options.force
        ? "Impossible de forcer le déverrouillage."
        : "Impossible de libérer le verrou de brouillon."
    );
    if (!options.sessionId) trackPendingRelease(versionId, request);
    const payload = await request;

    const released =
      extractBoolean(payload, ["released", "ok", "success"]) ?? true;

    return {
      released,
    };
  } catch (error) {
    if (isEstimateApiError(error) && error.status === 404) {
      return {
        released: true,
      };
    }
    throw error;
  }
}

export async function requestEstimateDraftLockAcquisition(
  versionId: string
): Promise<AcquireEstimateDraftLockResult> {
  try {
    const payload = await requestJson<unknown>(
      buildEstimateDraftLockPath(versionId),
      {
        method: "POST",
      },
      "Impossible d'acquérir le verrou de brouillon."
    );

    const lock = parseEstimateDraftLock(payload, versionId);
    const acquired =
      extractBoolean(payload, ["acquired", "is_acquired"]) ??
      lock?.isOwnedByCurrentSession ??
      true;

    return {
      acquired,
      lock,
    };
  } catch (error) {
    if (isEstimateApiError(error) && error.status === 409 && error.code !== "DRAFT_LOCK_SESSION_RETIRED") {
      return {
        acquired: false,
        lock: parseEstimateDraftLock(error.details, versionId),
      };
    }
    throw error;
  }
}

export async function requestEstimateDraftLockRenewal(
  versionId: string,
  options: { signal?: AbortSignal } = {}
): Promise<RenewEstimateDraftLockResult> {
  try {
    const payload = await requestJson<unknown>(
      buildEstimateDraftLockPath(versionId),
      {
        method: "PATCH",
        ...(options.signal ? { signal: options.signal } : {}),
      },
      "Impossible de renouveler le verrou de brouillon."
    );

    const lock = parseEstimateDraftLock(payload, versionId);
    const renewed =
      extractBoolean(payload, ["renewed", "is_renewed"]) ??
      lock?.isOwnedByCurrentSession ??
      true;

    return {
      renewed,
      lock,
    };
  } catch (error) {
    if (isEstimateApiError(error) && error.status === 409) {
      return {
        renewed: false,
        lock: parseEstimateDraftLock(error.details, versionId),
      };
    }
    throw error;
  }
}

export async function requestEstimateDraftLockTakeover(
  versionId: string
): Promise<AcquireEstimateDraftLockResult> {
  const payload = await requestJson<unknown>(
    buildEstimateDraftLockPath(versionId, { force: true }),
    {
      method: "PATCH",
    },
    "Impossible de reprendre le verrou de brouillon."
  );

  const lock = parseEstimateDraftLock(payload, versionId);
  return {
    acquired: lock?.isOwnedByCurrentSession ?? true,
    lock,
  };
}
