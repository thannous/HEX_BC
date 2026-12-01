"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { SWRConfiguration } from "swr";

import {
  createTakeoffActivityMarkerReader,
  startTakeoffActivityFeed,
  type TakeoffActivityState,
} from "@/components/takeoff/takeoff-activity-feed";
import { nextTakeoffResumeDeadline } from "@/components/takeoff/takeoff-resume-view";
import { TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS } from "@/lib/takeoff/activity-marker";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import type { TakeoffResumeDecision } from "@/lib/takeoff/operator-state";
import { TAKEOFF_REQUEST_WAITING_REFRESH_MS } from "@/lib/takeoff/request-activity";

type Entry = { feed: ReturnType<typeof startTakeoffActivityFeed>; state: TakeoffActivityState | null; listeners: Set<() => void> };
// One feed per member and affaire in this tab, whatever the number of screens that follow it.
const feeds = new Map<string, Entry>();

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
 * marker that answer was read under, or that failed, could not vouch for the affaire or was refused. A check that comes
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
}) {
  const { state, marker, refresh, busy } = input;
  const enabled = input.enabled !== false;
  const handled = useRef<string | null>(null);
  const readAt = useRef(0);
  const latestRefresh = useRef(refresh);
  useEffect(() => {
    latestRefresh.current = refresh;
  }, [refresh]);
  useEffect(() => {
    if (!enabled || input.hold || input.failed || busy || !state?.check || handled.current === state.check) return;
    if (document.visibilityState !== "visible") return;
    handled.current = state.check;
    if (!state.failed && !state.refused && state.marker !== null && state.marker === marker) return;
    readAt.current = Date.now();
    latestRefresh.current();
  }, [enabled, input.hold, input.failed, busy, state, marker]);

  const { waits } = input;
  useEffect(() => {
    const delay = waits ? nextTakeoffResumeDeadline(waits, Date.now()) - Date.now() : Number.POSITIVE_INFINITY;
    if (!enabled || !Number.isFinite(delay) || delay > MAX_TIMER_MS) return;
    let due = false;
    const read = () => {
      due = false;
      readAt.current = Date.now();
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

  useRefreshOnReturn(() => latestRefresh.current(), { readAt, enabled });
}

/** setTimeout keeps at most a signed 32-bit delay. */
const MAX_TIMER_MS = 2 ** 31 - 1;
/** A screen's failed read is tried again after 30 s, then 60 s, then every 110 s, as the marker's own checks. */
const READ_RETRY_MS = [TAKEOFF_REQUEST_WAITING_REFRESH_MS, 60_000, 110_000];

/**
 * SWR's retry of a takeoff screen's failed read: 30 s later, then 60 s, then every 110 s, or once the tab is shown again
 * when it is hidden by then; never a refusal (no session, no right, no affaire), which withdraws what was shown and stops.
 */
export const retryTakeoffReadWhenShown: NonNullable<SWRConfiguration["onErrorRetry"]> = (error, _key, _config, revalidate,
  { retryCount }) => {
  if (isTakeoffApiError(error) && [401, 403, 404].includes(error.status)) return;
  const hidden = () => document.visibilityState === "hidden";
  const whenShown = () => {
    if (!hidden()) return void revalidate({ retryCount });
    const onShown = () => {
      if (hidden()) return;
      document.removeEventListener("visibilitychange", onShown);
      void revalidate({ retryCount });
    };
    document.addEventListener("visibilitychange", onShown);
  };
  setTimeout(whenShown, READ_RETRY_MS[Math.min(Math.max(retryCount, 1), READ_RETRY_MS.length) - 1]);
};

/**
 * Reads a screen's answer again when the member comes back to its tab (visibility or focus) and its last read is at
 * least 5 minutes old: what the takeoff marker does not cover. `readAt` holds when it was last read (0: at mount).
 */
export function useRefreshOnReturn(refresh: () => void,
  { readAt, enabled = true }: { readAt?: { current: number }; enabled?: boolean } = {}) {
  const own = useRef(0);
  const at = readAt ?? own;
  const latest = useRef(refresh);
  useEffect(() => {
    latest.current = refresh;
  }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    if (at.current === 0) at.current = Date.now();
    const onReturn = () => {
      if (document.visibilityState !== "visible" || Date.now() - at.current < TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS) return;
      at.current = Date.now();
      latest.current();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [at, enabled]);
}
