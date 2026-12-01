"use client";

import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";

import {
  createTakeoffActivityMarkerReader,
  startTakeoffActivityFeed,
  type TakeoffActivityState,
} from "@/components/takeoff/takeoff-activity-feed";
import { TAKEOFF_ACTIVITY_FOCUS_REFRESH_MS } from "@/lib/takeoff/activity-marker";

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
 * does not cover). `hold`: the screen does not follow this check yet (it is checked again when `hold` ends).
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
    if (!enabled || input.hold || busy || !state?.check || handled.current === state.check) return;
    if (document.visibilityState !== "visible") return;
    handled.current = state.check;
    if (!state.failed && !state.refused && state.marker !== null && state.marker === marker) return;
    readAt.current = Date.now();
    latestRefresh.current();
  }, [enabled, input.hold, busy, state, marker]);

  useRefreshOnReturn(() => {
    readAt.current = Date.now();
    latestRefresh.current();
  }, readAt, enabled);
}

/**
 * Reads a screen's answer again when the member comes back to its tab (visibility or focus) and its last read is at
 * least 5 minutes old: what the takeoff marker does not cover. `readAt` holds when it was last read (0: at mount).
 */
export function useRefreshOnReturn(refresh: () => void, readAt?: { current: number }, enabled = true) {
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
