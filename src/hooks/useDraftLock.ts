"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  acquireEstimateDraftLock,
  releaseEstimateDraftLock,
  renewEstimateDraftLock,
  takeoverEstimateDraftLock,
  type EstimateDraftLock,
  type ReleaseEstimateDraftLockOptions,
} from "@/lib/estimates/client-locks";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { releaseOrphanedTabDraftLock } from "@/lib/estimates/release-orphaned-draft-lock";

/**
 * Battement de coeur du verrou de brouillon : trois renouvellements par bail de
 * 120 s (locks.ts). Il sert aussi de detection de perte : c'est au
 * renouvellement, ou au retour sur la page, qu'une page apprend qu'un admin a
 * force le deverrouillage, donc l'intervalle borne la duree pendant laquelle la
 * page evincee croit encore pouvoir editer.
 *
 * Apres un echec, la premiere relance part tout de suite, sans minuterie (une
 * page cachee dont les minuteries ne battent qu'une fois par minute la relance
 * donc aussi) ; les suivantes partent RETRY apres le debut de la tentative
 * precedente, ou tout de suite si ce delai est passe. Un renouvellement sans
 * reponse est abandonne apres STALL. Departs au pire apres le dernier succes,
 * bail perdu a +120 s :
 * - chaque requete reste sans reponse : +40, +60, +80, +100 s (quatre) ;
 * - chaque requete echoue en 8 s : +40, +48, +58, +68 ... +118 s (neuf) ;
 * - chaque requete echoue aussitot : +40, +40, +50 ... +110 s (neuf).
 * Jamais deux renouvellements en vol : la requete abandonnee est annulee.
 */
export const DRAFT_LOCK_HEARTBEAT_INTERVAL_MS = 40 * 1000;
/** Ecart minimal entre les debuts de deux relances apres un echec. */
export const DRAFT_LOCK_HEARTBEAT_RETRY_INTERVAL_MS = 10 * 1000;
/** Un renouvellement sans reponse apres ce delai est annule et compte comme un echec. */
export const DRAFT_LOCK_HEARTBEAT_STALL_MS = 20 * 1000;
/** Page visible qui attend le verrou d'un autre : borne le delai de reprise apres sa liberation. */
export const DRAFT_LOCK_ACQUIRE_RETRY_INTERVAL_MS = 15 * 1000;

const HEARTBEAT_INTERVAL_MS = DRAFT_LOCK_HEARTBEAT_INTERVAL_MS;
const HEARTBEAT_RETRY_INTERVAL_MS = DRAFT_LOCK_HEARTBEAT_RETRY_INTERVAL_MS;
const HEARTBEAT_STALL_MS = DRAFT_LOCK_HEARTBEAT_STALL_MS;
const ACQUIRE_RETRY_INTERVAL_MS = DRAFT_LOCK_ACQUIRE_RETRY_INTERVAL_MS;
const DRAFT_LOCK_LOST_MESSAGE =
  "Le verrou n’a pas pu être renouvelé. Ce brouillon est en lecture seule.";

function isDocumentHidden() {
  return document.visibilityState === "hidden";
}

type UseDraftLockOptions = {
  versionId: string;
  enabled?: boolean;
  currentUserId?: string | null;
};

type DraftLockTarget = {
  versionId: string;
  generation: number;
};

export type UseDraftLockResult = {
  lock: EstimateDraftLock | null;
  holderName: string | null;
  isOwnedByCurrentUser: boolean;
  isLockedByOther: boolean;
  isAcquiring: boolean;
  isForcingUnlock: boolean;
  error: string | null;
  acquire: () => Promise<boolean>;
  release: (options?: ReleaseEstimateDraftLockOptions) => Promise<boolean>;
  forceUnlockAndAcquire: () => Promise<boolean>;
};

function resolveLockOwnership(
  lock: EstimateDraftLock | null,
  currentUserId: string | null | undefined
): boolean | null {
  if (!lock) return null;

  if (typeof lock.isOwnedByCurrentSession === "boolean") {
    return lock.isOwnedByCurrentSession;
  }

  if (typeof lock.isOwnedByCurrentUser === "boolean") {
    return lock.isOwnedByCurrentUser;
  }

  if (currentUserId && lock.userId) {
    return currentUserId === lock.userId;
  }

  return null;
}

/**
 * Vrai lorsque le serveur indique que le verrou renouvele n'existe plus : il a
 * ete supprime par un deverrouillage force. Les erreurs reseau ou serveur
 * generiques ne doivent surtout pas retirer le verrou a la page qui le detient.
 */
function isDraftLockLostError(error: unknown) {
  return (
    isEstimateApiError(error) && (error.status === 404 || error.status === 403)
  );
}

function resolveDraftLockErrorMessage(error: unknown, fallback: string) {
  if (isEstimateApiError(error)) {
    return error.message;
  }

  if (error instanceof Error) {
    const trimmed = error.message.trim();
    if (trimmed.length > 0) {
      return trimmed;
    }
  }

  return fallback;
}

export function useDraftLock({
  versionId,
  enabled = true,
  currentUserId,
}: UseDraftLockOptions): UseDraftLockResult {
  const [lock, setLock] = useState<EstimateDraftLock | null>(null);
  const [isOwnedByCurrentUser, setIsOwnedByCurrentUser] = useState(false);
  const [isLockedByOther, setIsLockedByOther] = useState(false);
  const [isAcquiring, setIsAcquiring] = useState(false);
  const [isForcingUnlock, setIsForcingUnlock] = useState(false);
  const [isAutomaticAcquireSuppressed, setIsAutomaticAcquireSuppressed] =
    useState(false);
  const [error, setError] = useState<string | null>(null);

  const currentUserIdRef = useRef<string | null | undefined>(currentUserId);
  const isOwnedByCurrentUserRef = useRef(false);
  const hasOwnedActiveTargetRef = useRef(false);
  const targetGenerationRef = useRef(0);
  const activeTargetRef = useRef<DraftLockTarget | null>(null);
  const acquisitionInFlightRef = useRef(new Set<number>());
  const takeoverEpochRef = useRef(0);
  const pendingTakeoverRef = useRef<number | null>(null);
  const releaseQueueByVersionRef = useRef(
    new Map<string, Promise<unknown>>()
  );

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  const updateOwnershipState = useCallback((ownsLock: boolean) => {
    isOwnedByCurrentUserRef.current = ownsLock;
    setIsOwnedByCurrentUser(ownsLock);
  }, []);

  const isCurrentTarget = useCallback((target: DraftLockTarget) => {
    const activeTarget = activeTargetRef.current;
    return (
      activeTarget?.generation === target.generation &&
      activeTarget.versionId === target.versionId
    );
  }, []);

  const queueReleaseRequest = useCallback(
    (
      targetVersionId: string,
      options: ReleaseEstimateDraftLockOptions
    ) => {
      const previousRelease =
        releaseQueueByVersionRef.current.get(targetVersionId);
      const releaseOperation = (async () => {
        if (previousRelease) {
          try {
            await previousRelease;
          } catch {
            // A later release must still run after an earlier failed attempt.
          }
        }
        return releaseEstimateDraftLock(targetVersionId, options);
      })();

      releaseQueueByVersionRef.current.set(targetVersionId, releaseOperation);
      void releaseOperation.finally(() => {
        if (
          releaseQueueByVersionRef.current.get(targetVersionId) ===
          releaseOperation
        ) {
          releaseQueueByVersionRef.current.delete(targetVersionId);
        }
      }).catch(() => undefined);
      return releaseOperation;
    },
    []
  );

  const waitForQueuedReleases = useCallback((targetVersionId: string) => {
    const initialRelease =
      releaseQueueByVersionRef.current.get(targetVersionId);
    if (!initialRelease) return null;

    return (async () => {
      let queuedRelease: Promise<unknown> | undefined = initialRelease;
      while (queuedRelease) {
        try {
          await queuedRelease;
        } catch {
          // Acquisition can retry after the release failure has been observed.
        }
        queuedRelease =
          releaseQueueByVersionRef.current.get(targetVersionId);
      }
    })();
  }, []);

  const releaseStaleOwnedTarget = useCallback(
    (target: DraftLockTarget) => {
      if (activeTargetRef.current?.versionId === target.versionId) return;
      void queueReleaseRequest(target.versionId, {
        keepalive: true,
      }).catch(() => false);
    },
    [queueReleaseRequest]
  );

  const releaseForVersion = useCallback(
    async (
      targetVersionId: string,
      options: ReleaseEstimateDraftLockOptions,
      target: DraftLockTarget
    ): Promise<boolean> => {
      if (!targetVersionId) return false;
      if (
        !options.force &&
        !options.keepalive &&
        !isOwnedByCurrentUserRef.current
      ) {
        return false;
      }

      try {
        const result = await queueReleaseRequest(targetVersionId, options);
        if (!isCurrentTarget(target)) {
          return result.released;
        }

        if (!options.force) {
          updateOwnershipState(false);
          setLock(null);
          setIsLockedByOther(false);
        }

        return result.released;
      } catch (releaseError) {
        if (!options.keepalive && isCurrentTarget(target)) {
          setError(
            resolveDraftLockErrorMessage(
              releaseError,
              "Impossible de libérer le verrou de brouillon."
            )
          );
        }
        return false;
      }
    },
    [isCurrentTarget, queueReleaseRequest, updateOwnershipState]
  );

  const acquireForTarget = useCallback(async (target: DraftLockTarget) => {
    if (
      !isCurrentTarget(target) ||
      pendingTakeoverRef.current === target.generation ||
      acquisitionInFlightRef.current.has(target.generation)
    ) {
      return false;
    }

    // A takeover supersedes any pending result, even on the same version.
    const epoch = takeoverEpochRef.current;
    const isLatest = () => isCurrentTarget(target) && epoch === takeoverEpochRef.current;
    acquisitionInFlightRef.current.add(target.generation);
    setIsAcquiring(true);
    setError(null);

    try {
      const releaseBarrier = waitForQueuedReleases(target.versionId);
      if (releaseBarrier) {
        await releaseBarrier;
        if (!isLatest()) return false;
      }

      let result = await acquireEstimateDraftLock(target.versionId);
      if (
        !result.acquired &&
        isLatest() &&
        (await releaseOrphanedTabDraftLock(target.versionId, result.lock)) &&
        isLatest()
      ) {
        result = await acquireEstimateDraftLock(target.versionId);
      }
      const ownership = resolveLockOwnership(result.lock, currentUserIdRef.current);
      const lockedByOther = !result.acquired || ownership === false;
      const ownsLock = result.acquired && !lockedByOther;

      if (!isCurrentTarget(target)) {
        if (ownsLock) {
          releaseStaleOwnedTarget(target);
        }
        return false;
      }

      if (!isLatest()) return false;
      setLock(result.lock);
      updateOwnershipState(ownsLock);
      setIsLockedByOther(lockedByOther);
      if (ownsLock) {
        hasOwnedActiveTargetRef.current = true;
        setIsAutomaticAcquireSuppressed(false);
      } else if (lockedByOther && hasOwnedActiveTargetRef.current) {
        setIsAutomaticAcquireSuppressed(true);
      }

      return ownsLock;
    } catch (acquireError) {
      if (!isLatest()) return false;

      updateOwnershipState(false);
      setIsLockedByOther(false);
      setLock(null);
      setError(
        resolveDraftLockErrorMessage(
          acquireError,
          "Impossible d'acquérir le verrou de brouillon."
        )
      );
      return false;
    } finally {
      acquisitionInFlightRef.current.delete(target.generation);
      if (isCurrentTarget(target)) {
        setIsAcquiring(false);
      }
    }
  }, [
    isCurrentTarget,
    releaseStaleOwnedTarget,
    updateOwnershipState,
    waitForQueuedReleases,
  ]);

  const acquire = useCallback(async (): Promise<boolean> => {
    const target = activeTargetRef.current;
    if (!enabled || !versionId || !target || target.versionId !== versionId) {
      return false;
    }

    return acquireForTarget(target);
  }, [acquireForTarget, enabled, versionId]);

  const renewForTarget = useCallback(async (target: DraftLockTarget, signal?: AbortSignal) => {
    if (!isCurrentTarget(target) || !isOwnedByCurrentUserRef.current) {
      return false;
    }

    try {
      const result = await renewEstimateDraftLock(target.versionId, { signal });
      const ownership = resolveLockOwnership(result.lock, currentUserIdRef.current);
      const lockedByOther = !result.renewed || ownership === false;
      const ownsLock = result.renewed && !lockedByOther;

      if (!isCurrentTarget(target)) {
        if (ownsLock) {
          releaseStaleOwnedTarget(target);
        }
        return false;
      }

      setLock((previous) => result.lock ?? previous);
      updateOwnershipState(ownsLock);
      setIsLockedByOther(lockedByOther);

      if (ownsLock) {
        hasOwnedActiveTargetRef.current = true;
        setError(null);
      } else {
        // Cette page détenait le verrou avant ce renouvellement. Si une autre
        // page l'a repris, elle ne doit pas entrer dans la boucle de tentative
        // automatique et voler le verrou à son tour.
        setIsAutomaticAcquireSuppressed(true);
      }

      return ownsLock;
    } catch (renewError) {
      if (!isCurrentTarget(target)) return false;

      if (isDraftLockLostError(renewError)) {
        setLock(null);
        updateOwnershipState(false);
        setIsLockedByOther(false);
        setIsAutomaticAcquireSuppressed(true);
        setError(DRAFT_LOCK_LOST_MESSAGE);
        return false;
      }

      setError(
        signal?.aborted
          ? "Impossible de renouveler le verrou de brouillon."
          : resolveDraftLockErrorMessage(
              renewError,
              "Impossible de renouveler le verrou de brouillon."
            )
      );
      return false;
    }
  }, [isCurrentTarget, releaseStaleOwnedTarget, updateOwnershipState]);

  const release = useCallback(
    async (options: ReleaseEstimateDraftLockOptions = {}) => {
      const target = activeTargetRef.current;
      if (!versionId || !target || target.versionId !== versionId) return false;
      return releaseForVersion(versionId, options, target);
    },
    [releaseForVersion, versionId]
  );

  const forceUnlockAndAcquire = useCallback(async (): Promise<boolean> => {
    const target = activeTargetRef.current;
    if (!versionId || !target || target.versionId !== versionId) return false;

    if (pendingTakeoverRef.current === target.generation) return false;
    pendingTakeoverRef.current = target.generation;
    takeoverEpochRef.current += 1;
    setIsForcingUnlock(true);
    setError(null);

    try {
      const result = await takeoverEstimateDraftLock(versionId);
      const ownership = resolveLockOwnership(
        result.lock,
        currentUserIdRef.current
      );
      const ownsLock = result.acquired && ownership !== false;

      if (!isCurrentTarget(target)) {
        if (ownsLock) {
          releaseStaleOwnedTarget(target);
        }
        return false;
      }

      setLock(result.lock);
      updateOwnershipState(ownsLock);
      setIsLockedByOther(!ownsLock);
      setIsAutomaticAcquireSuppressed(false);
      if (ownsLock) {
        hasOwnedActiveTargetRef.current = true;
      }

      return ownsLock;
    } catch (takeoverError) {
      if (isCurrentTarget(target)) {
        setError(
          resolveDraftLockErrorMessage(
            takeoverError,
            "Impossible de reprendre le verrou de brouillon."
          )
        );
      }
      return false;
    } finally {
      if (pendingTakeoverRef.current === target.generation) pendingTakeoverRef.current = null;
      if (isCurrentTarget(target)) {
        setIsForcingUnlock(false);
      }
    }
  }, [
    isCurrentTarget,
    releaseStaleOwnedTarget,
    updateOwnershipState,
    versionId,
  ]);

  useEffect(() => {
    const target = enabled && versionId
      ? {
          versionId,
          generation: targetGenerationRef.current + 1,
        }
      : null;
    targetGenerationRef.current += 1;
    activeTargetRef.current = target;

    setIsForcingUnlock(false);
    setIsAutomaticAcquireSuppressed(false);
    hasOwnedActiveTargetRef.current = false;

    if (!target) {
      setLock(null);
      setError(null);
      updateOwnershipState(false);
      setIsLockedByOther(false);
      setIsAcquiring(false);
      return;
    }

    setLock(null);
    setError(null);
    updateOwnershipState(false);
    setIsLockedByOther(false);
    void acquireForTarget(target);

    return () => {
      if (activeTargetRef.current?.generation === target.generation) {
        activeTargetRef.current = null;
      }
      void releaseForVersion(
        target.versionId,
        { keepalive: true },
        target
      );
    };
  }, [acquireForTarget, enabled, releaseForVersion, updateOwnershipState, versionId]);

  // The owner's heartbeat, visible or hidden: a hidden page keeps its lock. One renewal at a
  // time, the next one scheduled from its answer; the retry arithmetic is next to the constants.
  useEffect(() => {
    if (!enabled || !versionId || !isOwnedByCurrentUser) {
      return;
    }
    const target = activeTargetRef.current;
    if (!target || target.versionId !== versionId) return;

    let stopped = false;
    let nextBeatId: number | undefined;
    let stallId: number | undefined;
    let inFlight: AbortController | null = null;
    let failuresInARow = 0;

    const schedule = (delayMs: number) => {
      window.clearTimeout(nextBeatId);
      if (stopped) return;
      // A timer would be throttled in a hidden page: a retry that is already due runs now.
      if (delayMs <= 0) beat();
      else nextBeatId = window.setTimeout(beat, delayMs);
    };
    const beat = () => {
      if (stopped || inFlight) return;
      const controller = new AbortController();
      const startedAt = Date.now();
      inFlight = controller;
      const onAnswer = (renewed: boolean) => {
        if (inFlight !== controller) return;
        inFlight = null;
        window.clearTimeout(stallId);
        if (renewed) {
          failuresInARow = 0;
          schedule(HEARTBEAT_INTERVAL_MS);
          return;
        }
        failuresInARow += 1;
        schedule(
          failuresInARow === 1
            ? 0
            : startedAt + HEARTBEAT_RETRY_INTERVAL_MS - Date.now()
        );
      };
      stallId = window.setTimeout(() => {
        controller.abort();
        onAnswer(false);
      }, HEARTBEAT_STALL_MS);
      void renewForTarget(target, controller.signal).then(onAnswer);
    };
    const renewWhenVisible = () => {
      if (!isDocumentHidden()) beat();
    };

    schedule(HEARTBEAT_INTERVAL_MS);
    window.addEventListener("focus", renewWhenVisible);
    document.addEventListener("visibilitychange", renewWhenVisible);

    return () => {
      stopped = true;
      window.clearTimeout(nextBeatId);
      window.clearTimeout(stallId);
      window.removeEventListener("focus", renewWhenVisible);
      document.removeEventListener("visibilitychange", renewWhenVisible);
    };
  }, [enabled, isOwnedByCurrentUser, renewForTarget, versionId]);

  // A page waiting for another holder's lock tries again while it is visible, the next attempt
  // scheduled from the answer of the previous one. A hidden page sends nothing and tries once as
  // soon as it is visible again.
  useEffect(() => {
    if (
      !enabled ||
      !versionId ||
      isOwnedByCurrentUser ||
      isAutomaticAcquireSuppressed
    ) {
      return;
    }
    const target = activeTargetRef.current;
    if (!target || target.versionId !== versionId) return;

    let stopped = false;
    let nextAttemptId: number | undefined;
    let attemptInFlight = false;

    const schedule = () => {
      window.clearTimeout(nextAttemptId);
      if (!stopped && !isDocumentHidden()) {
        nextAttemptId = window.setTimeout(attempt, ACQUIRE_RETRY_INTERVAL_MS);
      }
    };
    const attempt = () => {
      if (stopped || attemptInFlight) return;
      attemptInFlight = true;
      void acquireForTarget(target).finally(() => {
        attemptInFlight = false;
        schedule();
      });
    };
    const attemptWhenVisible = () => {
      if (isDocumentHidden()) {
        window.clearTimeout(nextAttemptId);
        return;
      }
      attempt();
    };

    schedule();
    window.addEventListener("focus", attemptWhenVisible);
    document.addEventListener("visibilitychange", attemptWhenVisible);

    return () => {
      stopped = true;
      window.clearTimeout(nextAttemptId);
      window.removeEventListener("focus", attemptWhenVisible);
      document.removeEventListener("visibilitychange", attemptWhenVisible);
    };
  }, [
    acquireForTarget,
    enabled,
    isAutomaticAcquireSuppressed,
    isOwnedByCurrentUser,
    versionId,
  ]);

  useEffect(() => {
    if (!enabled || !versionId) return;
    const target = activeTargetRef.current;
    if (!target || target.versionId !== versionId) return;

    const handleBeforeUnload = () => {
      void releaseForVersion(versionId, { keepalive: true }, target);
    };

    window.addEventListener("beforeunload", handleBeforeUnload);

    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [enabled, releaseForVersion, versionId]);

  const holderName = useMemo(() => {
    if (
      lock?.isOwnedByCurrentUser === true &&
      lock.isOwnedByCurrentSession === false
    ) {
      return "vous dans un autre onglet ou appareil";
    }

    return lock?.holderName ?? null;
  }, [
    lock?.holderName,
    lock?.isOwnedByCurrentSession,
    lock?.isOwnedByCurrentUser,
  ]);

  return {
    lock,
    holderName,
    isOwnedByCurrentUser,
    isLockedByOther,
    isAcquiring,
    isForcingUnlock,
    error,
    acquire,
    release,
    forceUnlockAndAcquire,
  };
}
