"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { SWRConfiguration } from "swr";

import {
  createTakeoffActivityMarkerReader,
  startTakeoffActivityFeed,
  type TakeoffActivityState,
} from "@/components/takeoff/takeoff-activity-feed";
import { nextTakeoffResumeDeadline } from "@/components/takeoff/takeoff-resume-view";
import {
  TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS, TAKEOFF_ACTIVITY_WAITING_MS, TAKEOFF_ACTIVITY_WATCHING_MS,
} from "@/lib/takeoff/activity-marker";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffResumeDecision } from "@/lib/takeoff/operator-state";
import { TAKEOFF_REQUEST_WAITING_REFRESH_MS } from "@/lib/takeoff/request-activity";

type Entry = { feed: ReturnType<typeof startTakeoffActivityFeed>; state: TakeoffActivityState | null; listeners: Set<() => void> };
// One feed per member and affaire in this tab, whatever the number of screens that follow it.
const feeds = new Map<string, Entry>();
/**
 * What the screens of one SWR key share: the check last read for it, when it was last read, how many follow it, and while
 * its read fails, the marker it last read for (undefined: its answer's own).
 */
type KeyFollow = { readAt: number; check: string | null; followers: number; tried?: string | null };
const keyFollows = new Map<string, KeyFollow>();

function subscribe(key: string, scope: { tenantId: string; userId: string; projectId: string }, listener: () => void) {
  let entry = feeds.get(key);
  if (!entry) {
    const created: Entry = { state: null, listeners: new Set(), feed: undefined as unknown as Entry["feed"] };
    feeds.set(key, created);
    created.feed = startTakeoffActivityFeed({ ...scope, read: createTakeoffActivityMarkerReader(scope), onState: (state) => {
      created.state = state;
      for (const notify of created.listeners) notify();
    } });
    entry = created;
  } else {
    // A screen that joins a feed other screens of the tab already follow (the hub's hidden zone while « Métrés » opens).
    entry.feed.joined();
  }
  const current = entry;
  current.listeners.add(listener);
  return () => {
    current.listeners.delete(listener);
    // A screen that remounts at once (a re-render, React's development double mount) keeps the feed and its lock.
    queueMicrotask(() => {
      if (current.listeners.size > 0 || feeds.get(key) !== current) return;
      feeds.delete(key);
      current.feed.dispose();
    });
  };
}

/** Parses the takeoff screens' viewer key (`<tenant>:<user>`). */
export function viewerOfKey(viewerKey: string) {
  const [tenantId = "", userId = ""] = viewerKey.split(":");
  return { tenantId: tenantId || null, userId: userId || null };
}

/**
 * The affaire's takeoff marker as this browser checks it (takeoff-activity-feed.ts), for the member. Null before the
 * first check, or without a member.
 */
export function useTakeoffActivityFeed(input: { tenantId: string | null; userId: string | null; projectId: string; enabled?: boolean }) {
  const { tenantId, userId, projectId } = input;
  const key = input.enabled !== false && tenantId && userId ? `${tenantId}:${userId}:${projectId}` : null;
  const subscribeToFeed = useCallback((listener: () => void) =>
    (key ? subscribe(key, { tenantId: tenantId!, userId: userId!, projectId }, listener) : () => undefined),
  [key, tenantId, userId, projectId]);
  const snapshot = useCallback(() => (key ? feeds.get(key)?.state ?? null : null), [key]);
  return useSyncExternalStore(subscribeToFeed, snapshot, () => null);
}

/**
 * Reads a screen's own answer again when the affaire's takeoff moved: once per check whose marker differs from the
 * marker that answer was read under, or that failed, could not vouch for the affaire or was refused. A check that could
 * not vouch (the server cannot tell whether anything moved) is read at each check while a plan is read (every 8 s, the
 * 10 s promise); otherwise at most once per the latest check's cadence for the key (15 s while the zone's result is
 * awaited, 30 s for anything else), one that comes sooner being read when it ends, or later once the tab is shown and the
 * screen follows again, unless the key was read meanwhile. A check that comes
 * while the screen reads waits for that read: its answer may already carry the new marker. A screen that is not shown
 * reads nothing; when the member comes back to it after 5 minutes, it reads once whatever the marker (what the marker
 * does not cover). `hold`: the screen does not follow this check yet (it is checked again when `hold` ends). `failed`:
 * the screen's last read failed; it follows no check until its own retry (retryTakeoffReadWhenShown) reads it.
 * `waits`: the decisions of the answer shown that end by the clock alone, as the server announced them (a retry's delay):
 * the screen reads again when the first one ends, or when it is shown again if it is hidden by then.
 */
export function useFollowTakeoffActivity(input: {
  state: TakeoffActivityState | null;
  /** The marker of the answer shown; undefined while there is none. */
  marker: string | null | undefined;
  refresh: () => void;
  /** The screen is reading its answer now. */
  busy: boolean;
  enabled?: boolean;
  hold?: boolean;
  failed?: boolean;
  waits?: ReadonlyArray<{ resume?: TakeoffResumeDecision | null }>;
  /** The SWR key the screen reads (serialized): the screens of one key read it once per event, not once each. */
  readKey?: string;
}) {
  const { state, marker, refresh, busy, readKey } = input;
  const enabled = input.enabled !== false;
  const handled = useRef<string | null>(null);
  const own = useRef<KeyFollow>({ readAt: 0, check: null, followers: 1 });
  const shared = useRef<KeyFollow | null>(null);
  const latestRefresh = useRef(refresh);
  useEffect(() => {
    latestRefresh.current = refresh;
  }, [refresh]);
  // The read of an unvouched check put off until the pace's cadence since the key's last read ends (how to drop it).
  // Dropped while the screen holds, follows nothing or reads another key: its check is then followed again once the
  // screen can (put off again, or read at once if its time is past); a failed read's own retry reads it.
  const unvouched = useRef<(() => void) | undefined>(undefined);
  const hold = input.hold === true;
  const failing = input.failed === true;
  useEffect(() => {
    if (enabled && !hold && !failing) return;
    if (dropPutOff(unvouched)) handled.current = null;
  }, [enabled, hold, failing]);
  useEffect(() => () => void dropPutOff(unvouched), []);
  useEffect(() => {
    if (!readKey) return;
    let entry = keyFollows.get(readKey);
    // A key the screen starts to read: SWR reads it then, its cadence counts from there.
    if (!entry) keyFollows.set(readKey, entry = { readAt: Date.now(), check: null, followers: 0 });
    const joined = entry;
    joined.followers += 1;
    shared.current = joined;
    return () => {
      joined.followers -= 1;
      if (joined.followers === 0 && keyFollows.get(readKey) === joined) keyFollows.delete(readKey);
      if (shared.current === joined) shared.current = null;
      if (dropPutOff(unvouched)) handled.current = null;
    };
  }, [readKey]);
  useEffect(() => {
    (shared.current ?? own.current).tried = undefined;
  }, [marker]);
  useEffect(() => {
    if (!enabled || input.hold || busy || !state?.check || handled.current === state.check) return;
    if (document.visibilityState !== "visible") return;
    handled.current = state.check;
    const follow = shared.current ?? own.current;
    // Another screen of the same key read it for this check.
    if (follow.check === state.check) return;
    if (input.failed) {
      // The screen's read fails and its retry chain runs: only a real move of the marker since it last read is read at
      // once (a failure joins the chain); a failed, unvouched or refused check, or the same marker, waits for the chain.
      const last = follow.tried === undefined ? marker : follow.tried;
      if (last === undefined) {
        // Its first read failed: no marker to compare with yet; this check's is the one a later move is compared with.
        follow.tried = state.marker;
        return;
      }
      if (state.failed || state.refused || state.marker === null || state.marker === last) return;
    } else if (!state.failed && !state.refused) {
      if (state.marker !== null && state.marker === marker) return;
      const readAt = follow.readAt;
      const wait = readAt + unvouchedReadGap(state.pace) - Date.now();
      if (state.marker === null && wait > 0) {
        // A marker that cannot vouch comes at each check, and checks also come with the member's returns and the screens
        // that join: the key is read at most once per the pace's cadence, the check put off being read when it ends unless
        // the key was read since (a check, a return, a delay). Each check puts it off again: its pace may have changed.
        dropPutOff(unvouched);
        unvouched.current = putOff(wait, () => {
          unvouched.current = undefined;
          if (follow.readAt !== readAt) return;
          follow.readAt = Date.now();
          latestRefresh.current();
        });
        return;
      }
    }
    dropPutOff(unvouched);
    follow.tried = state.marker;
    follow.check = state.check;
    follow.readAt = Date.now();
    latestRefresh.current();
  }, [enabled, input.hold, input.failed, busy, state, marker, readKey]);

  const { waits } = input;
  useEffect(() => {
    const now = Date.now();
    const deadline = waits ? nextTakeoffResumeDeadline(waits, now) : Number.POSITIVE_INFINITY;
    const delay = deadline - now;
    if (!enabled || !Number.isFinite(delay) || delay > MAX_TIMER_MS) return;
    let due = false;
    const read = () => {
      due = false;
      const follow = shared.current ?? own.current;
      // The key was read since the deadline (another screen of it, or a check): that answer is the one due.
      if (follow.readAt >= deadline) return;
      follow.readAt = Date.now();
      latestRefresh.current();
    };
    const onShown = () => {
      if (due && document.visibilityState === "visible") read();
    };
    const timer = setTimeout(() => {
      due = true;
      onShown();
    }, Math.max(0, delay));
    document.addEventListener("visibilitychange", onShown);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [enabled, waits]);

  // What the takeoff marker does not cover: read again when the member comes back to the tab (visibility or focus) and
  // the key's last read is at least 5 minutes old, once for the key, whatever the number of its screens; not while the
  // screen holds (not on view, its options open). A read that fails then joins the key's retry chain.
  useEffect(() => {
    if (!enabled || hold) return;
    const start = shared.current ?? own.current;
    if (start.readAt === 0) start.readAt = Date.now();
    const onReturn = () => {
      const follow = shared.current ?? own.current;
      if (document.visibilityState !== "visible" || Date.now() - follow.readAt < TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS) return;
      follow.readAt = Date.now();
      latestRefresh.current();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [enabled, hold]);
}

/**
 * How often a key is read for checks whose marker cannot vouch: at each check while a plan is read (its 10 s promise) or
 * when nothing runs (a check then comes from a wake: a return after 30 s, or the member's own gesture); otherwise once per
 * the pace's own cadence.
 */
function unvouchedReadGap(pace: TakeoffActivityState["pace"]) {
  return pace === "watching" ? TAKEOFF_ACTIVITY_WATCHING_MS : pace === "waiting" ? TAKEOFF_ACTIVITY_WAITING_MS : 0;
}

/** Calls `read` once `wait` has passed and the tab is shown; returns how to drop it. */
function putOff(wait: number, read: () => void) {
  let onShown: (() => void) | undefined;
  const timer = setTimeout(() => {
    if (document.visibilityState === "visible") return read();
    const shown = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", shown);
      read();
    };
    onShown = shown;
    document.addEventListener("visibilitychange", shown);
  }, wait);
  return () => {
    clearTimeout(timer);
    if (onShown) document.removeEventListener("visibilitychange", onShown);
  };
}

/** Drops a read put off; whether one was. */
function dropPutOff(put: { current: (() => void) | undefined }) {
  const drop = put.current;
  put.current = undefined;
  drop?.();
  return drop !== undefined;
}

/** setTimeout keeps at most a signed 32-bit delay. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** A screen's failed read is tried again after 30 s, then 60 s, then every 110 s, as the marker's own checks. */
const READ_RETRY_MS = [TAKEOFF_REQUEST_WAITING_REFRESH_MS, 60_000, 110_000];

type RetryChain = { attempt: number; timer?: ReturnType<typeof setTimeout>; onShown?: () => void };
/** One retry chain per SWR cache and key: whatever starts a read of the key, its failures share it. */
const retryChains = new WeakMap<object, Map<string, RetryChain>>();
/** SWR hands its cache with the configuration it passes to onErrorRetry and onSuccess (FullConfiguration). */
const chainsOf = (config: unknown) => {
  const cache = (config as { cache?: object }).cache ?? retryChains;
  let chains = retryChains.get(cache);
  if (!chains) retryChains.set(cache, chains = new Map());
  return chains;
};
function endRetryChain(chains: Map<string, RetryChain>, key: string) {
  const chain = chains.get(key);
  if (!chain) return;
  clearTimeout(chain.timer);
  if (chain.onShown) document.removeEventListener("visibilitychange", chain.onShown);
  chains.delete(key);
}

/**
 * SWR's retry of a takeoff screen's failed read: 30 s later, then 60 s, then every 110 s, or once the tab is shown again
 * when it is hidden by then; never a refusal (no session, no right, no affaire), which withdraws what was shown and stops.
 * One chain per key: a failed read of any origin (a return to the tab, a gesture, a move of the marker, the chain's own
 * try) advances it and never starts another; only a read that succeeds ends it (takeoffReadRetry's onSuccess).
 */
export const retryTakeoffReadWhenShown: NonNullable<SWRConfiguration["onErrorRetry"]> = (error, key, config, revalidate) => {
  const chains = chainsOf(config);
  if (isTakeoffApiError(error) && [401, 403, 404].includes(error.status)) return endRetryChain(chains, key);
  let chain = chains.get(key);
  if (!chain) chains.set(key, chain = { attempt: 0 });
  chain.attempt += 1;
  // A try is already planned: this failure joins it, its next step waits longer.
  if (chain.timer !== undefined || chain.onShown) return;
  const planned = chain;
  const hidden = () => document.visibilityState === "hidden";
  const run = () => {
    planned.onShown = undefined;
    void revalidate({ retryCount: planned.attempt });
  };
  planned.timer = setTimeout(() => {
    planned.timer = undefined;
    if (!hidden()) return run();
    planned.onShown = () => {
      if (hidden()) return;
      document.removeEventListener("visibilitychange", planned.onShown!);
      run();
    };
    document.addEventListener("visibilitychange", planned.onShown);
  }, READ_RETRY_MS[Math.min(planned.attempt, READ_RETRY_MS.length) - 1]);
};

/** The retry of a takeoff screen's read, for its SWR configuration: the chain above, ended by a read that succeeds. */
export const takeoffReadRetry: Pick<SWRConfiguration, "onErrorRetry" | "onSuccess"> = {
  onErrorRetry: retryTakeoffReadWhenShown,
  onSuccess: (_data, key, config) => endRetryChain(chainsOf(config), key),
};
