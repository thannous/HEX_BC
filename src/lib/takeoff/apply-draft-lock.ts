import { releaseOrphanedTabDraftLock } from "@/lib/estimates/release-orphaned-draft-lock";
import { acquireEstimateDraftLock, latestDraftLockAcquisition, renewEstimateDraftLock, type EstimateDraftLock } from "@/lib/estimates/client-locks";
import { isEstimateApiError } from "@/lib/estimates/client-errors";

export type EnsureTakeoffApplyDraftLockResult = {
  acquired: boolean;
  shouldRelease: boolean;
  errorMessage: string | null;
  /**
   * An acquisition was sent, whatever its answer: a lost answer may still have granted the lease, which is then the
   * caller's to release (the lease send by item tracks it). False when the lease was renewed or refused before that.
   */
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

const LOCK_TIMEOUT_MS = 15_000;
type DraftLockStep = { acquisition?: number; abandoned: boolean };

/** The dialogs stay open while they hold the draft: a lock request that never answers must not close the person in. */
export async function ensureTakeoffApplyDraftLock(
  versionId: string
): Promise<EnsureTakeoffApplyDraftLockResult> {
  const step: DraftLockStep = { abandoned: false };
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<EnsureTakeoffApplyDraftLockResult>((resolve) => {
    timeoutId = setTimeout(() => {
      step.abandoned = true;
      resolve({
        acquired: false,
        shouldRelease: false,
        errorMessage: "Le serveur n’a pas répondu à temps, rien n’a été envoyé. Vérifiez la connexion, puis réessayez.",
        acquireAttempted: step.acquisition !== undefined,
      });
    }, LOCK_TIMEOUT_MS);
  });
  try {
    const result = await Promise.race([takeDraftLock(versionId, step), timeout]);
    return step.acquisition === undefined ? result : { ...result, acquisition: step.acquisition };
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
  if (step.abandoned) return { acquired: false, shouldRelease: false, errorMessage: null };
  const acquire = () => {
    const request = acquireEstimateDraftLock(versionId);
    step.acquisition = latestDraftLockAcquisition(versionId);
    return request;
  };
  try {
    let acquireResult = await acquire();
    // A departing editor's POST can also land after our renewal returned 404.
    if (!acquireResult.acquired && !step.abandoned && await releaseOrphanedTabDraftLock(versionId, acquireResult.lock)) {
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
      shouldRelease: false,
      errorMessage:
        isEstimateApiError(acquireError)
          ? acquireError.message
          : "Impossible d'acquérir le verrou de brouillon.",
      acquireAttempted: true,
    };
  }
}
