import { releaseOrphanedTabDraftLock } from "@/lib/estimates/release-orphaned-draft-lock";
import { acquireEstimateDraftLock, latestDraftLockAcquisition, renewEstimateDraftLock, type EstimateDraftLock } from "@/lib/estimates/client-locks";
import { isEstimateApiError } from "@/lib/estimates/client-errors";

export type EnsureTakeoffApplyDraftLockResult = {
  acquired: boolean;
  /** The lease is the caller's to give back: taken here, or perhaps granted by an acquisition whose answer was lost. */
  shouldRelease: boolean;
  errorMessage: string | null;
  /** An acquisition was sent, whatever its answer. False when the lease was renewed or refused before that. */
  acquireAttempted?: boolean;
  /** The acquisition to give back (`releaseEstimateDraftLock`): not the one an editor of this page may have sent since. */
  acquisition?: number;
  /** An active lease blocked this operation, including one held in another tab of the same member. */
  lockedByOther?: boolean;
};

function resolveLockedByOtherMessage(lock: EstimateDraftLock | null) {
  if (lock?.isOwnedByCurrentUser && lock.isOwnedByCurrentSession === false) {
    return "La version cible est verrouillée dans un autre de vos onglets.";
  }
  const normalizedHolder = lock?.holderName?.trim() ?? "";
  const holder = normalizedHolder.length > 0 ? normalizedHolder : "un autre utilisateur";
  return `La version cible est verrouillée par ${holder}.`;
}

type DraftLockStep = { acquisition?: number; abandoned: boolean };

/**
 * `timeoutMs` gives up on a server that never answers, for a dialog that cannot be closed meanwhile. The lock may still
 * be granted later: only a caller that then releases `acquisition` may ask for it, or it would take an editor's lock.
 */
export async function ensureTakeoffApplyDraftLock(
  versionId: string,
  options: { timeoutMs?: number } = {}
): Promise<EnsureTakeoffApplyDraftLockResult> {
  const step: DraftLockStep = { abandoned: false };
  const taking = takeDraftLock(versionId, step).then((result) =>
    step.acquisition === undefined ? result : { ...result, acquisition: step.acquisition });
  if (options.timeoutMs === undefined) return taking;
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<EnsureTakeoffApplyDraftLockResult>((resolve) => {
    timeoutId = setTimeout(() => {
      step.abandoned = true;
      resolve({
        acquired: false,
        shouldRelease: step.acquisition !== undefined,
        errorMessage: "Le serveur n’a pas répondu à temps, rien n’a été envoyé. Vérifiez la connexion, puis réessayez.",
        acquireAttempted: step.acquisition !== undefined,
        ...(step.acquisition !== undefined && { acquisition: step.acquisition }),
      });
    }, options.timeoutMs);
  });
  try {
    return await Promise.race([taking, timeout]);
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Only the API writes its messages for a person: a lost connection carries the browser's own text, in English. */
async function takeDraftLock(
  versionId: string,
  step: DraftLockStep
): Promise<EnsureTakeoffApplyDraftLockResult> {
  try {
    const renewResult = await renewEstimateDraftLock(versionId);
    const isOwnedByCurrentUser = renewResult.lock?.isOwnedByCurrentUser !== false;

    if (renewResult.renewed && isOwnedByCurrentUser) {
      return {
        acquired: true,
        shouldRelease: false,
        errorMessage: null,
      };
    }

    if (!(await releaseOrphanedTabDraftLock(versionId, renewResult.lock))) {
      return {
        acquired: false,
        shouldRelease: false,
        errorMessage: resolveLockedByOtherMessage(renewResult.lock),
        lockedByOther: true,
      };
    }
  } catch (renewError) {
    if (!isEstimateApiError(renewError) || renewError.status !== 404) {
      return {
        acquired: false,
        shouldRelease: false,
        errorMessage:
          isEstimateApiError(renewError)
            ? renewError.message
            : "Impossible de vérifier le verrou de brouillon de la version cible.",
      };
    }
  }

  // The caller has already been answered and would not release what is taken now.
  const abandoned = { acquired: false, shouldRelease: false, errorMessage: null };
  if (step.abandoned) return abandoned;
  const acquire = () => {
    const request = acquireEstimateDraftLock(versionId);
    step.acquisition = latestDraftLockAcquisition(versionId);
    return request;
  };
  try {
    let acquireResult = await acquire();
    // A departing editor's POST can also land after our renewal returned 404.
    if (!acquireResult.acquired && await releaseOrphanedTabDraftLock(versionId, acquireResult.lock)) {
      if (step.abandoned) return abandoned;
      acquireResult = await acquire();
    }
    const isOwnedByCurrentUser = acquireResult.lock?.isOwnedByCurrentUser !== false;

    if (acquireResult.acquired && isOwnedByCurrentUser) {
      return {
        acquired: true,
        shouldRelease: true,
        errorMessage: null,
        acquireAttempted: true,
      };
    }

    return {
      acquired: false,
      shouldRelease: false,
      errorMessage: resolveLockedByOtherMessage(acquireResult.lock),
      acquireAttempted: true,
      lockedByOther: true,
    };
  } catch (acquireError) {
    return {
      acquired: false,
      shouldRelease: true,
      errorMessage:
        isEstimateApiError(acquireError)
          ? acquireError.message
          : "Impossible d'acquérir le verrou de brouillon.",
      acquireAttempted: true,
    };
  }
}
