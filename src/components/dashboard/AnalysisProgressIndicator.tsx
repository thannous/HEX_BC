"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  createProgressReader,
  type FeedState,
  type ProgressPage,
  type Seen,
  startAnalysisProgressFeed,
  unreadAffaires,
  WAITING_INTERVAL_MS,
} from "./analysis-progress-feed";

import AnalysisProgressPopover from "./AnalysisProgressPopover";

const HISTORY_WINDOW_MS = 24 * 60 * 60_000;

function storedCompletions(key: string): Map<string, number> {
  if (typeof window === "undefined") return new Map();
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    const now = Date.now();
    return new Map(Array.isArray(values) ? values.filter(
      (entry): entry is [string, number] => Array.isArray(entry) && /^[a-f0-9]{64}$/.test(entry[0]) &&
        typeof entry[1] === "number" && entry[1] > now,
    ) : []);
  } catch {
    return new Map();
  }
}

export function AnalysisProgressIndicator({ tenantId, userId, active = false, pollingEnabled = true }: {
  tenantId: string; userId: string; active?: boolean; pollingEnabled?: boolean;
}) {
  const storageKey = `mergeone:analysis-progress:completions:${tenantId}:${userId}`;
  const read = useMemo(() => createProgressReader({ tenantId, userId }), [tenantId, userId]);
  const [feed, setFeed] = useState<FeedState>({ head: null, shown: null });
  const [open, setOpen] = useState(false);
  // While open, the page the member keeps in view (null: the first page) and its last read.
  const [pinned, setPinned] = useState<{ cursor: string | null; page: ProgressPage | null } | null>(null);
  const [seen, setSeen] = useState(() => storedCompletions(storageKey));
  const seenRef = useRef<Seen>(seen);
  const openRef = useRef(false);
  const feedRef = useRef<ReturnType<typeof startAnalysisProgressFeed> | null>(null);

  useEffect(() => {
    if (!pollingEnabled) return;
    const started = startAnalysisProgressFeed({
      tenantId, userId, read, onState: setFeed,
      // Whichever tab polls looks behind the first page with every acknowledgement of the member's tabs.
      seen: () => {
        const all = storedCompletions(storageKey);
        for (const [key, expiresAt] of seenRef.current) if (!all.has(key)) all.set(key, expiresAt);
        return all;
      },
    });
    feedRef.current = started;
    return () => {
      started.dispose();
      feedRef.current = null;
    };
  }, [pollingEnabled, read, storageKey, tenantId, userId]);

  // An older page kept in view is read by its own tab, at the waiting cadence, while the panel is open.
  const pinnedCursor = open ? pinned?.cursor ?? null : null;
  useEffect(() => {
    if (pinnedCursor === null) return;
    const cursor = pinnedCursor;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One read at a time: a read still pending when the tab returns schedules the next one when it ends.
    let reading = false;
    async function refresh() {
      if (reading || controller.signal.aborted || document.visibilityState !== "visible") return;
      clearTimeout(timer);
      reading = true;
      let page: ProgressPage | null = null;
      try {
        page = await read(cursor, controller.signal);
      } catch {
        if (controller.signal.aborted) return;
      } finally {
        reading = false;
      }
      setPinned((current) => current?.cursor === cursor ? { cursor, page } : current);
      timer = setTimeout(refresh, WAITING_INTERVAL_MS);
    }
    function onVisibilityChange() {
      clearTimeout(timer);
      if (document.visibilityState === "visible") void refresh();
    }
    document.addEventListener("visibilitychange", onVisibilityChange);
    void refresh();
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [pinnedCursor, read]);

  const progress = open && pinned ? pinned.cursor === null ? feed.head : pinned.page : feed.shown;

  const acknowledge = useCallback((keys: string[]) => {
    if (!openRef.current || document.visibilityState !== "visible" || keys.every((key) => seenRef.current.has(key))) return;
    const now = Date.now();
    const seen = storedCompletions(storageKey);
    for (const [key, expiresAt] of seenRef.current) if (expiresAt > now) seen.set(key, expiresAt);
    for (const key of keys) if (!seen.has(key)) seen.set(key, now + HISTORY_WINDOW_MS);
    seenRef.current = seen;
    try {
      localStorage.setItem(storageKey, JSON.stringify([...seen]));
    } catch {
      // Keep exact acknowledgements in this tab if storage is unavailable.
    }
  }, [storageKey]);

  function changeOpen(next: boolean) {
    openRef.current = next;
    setOpen(next);
    if (next) {
      setPinned({ cursor: feed.shown?.cursor ?? null, page: feed.shown });
      return;
    }
    setSeen(new Map(seenRef.current));
    // Closing an older page looks for unread results again with the new acknowledgements.
    if (progress?.cursor || pinned?.cursor) feedRef.current?.wake();
    setPinned(null);
  }

  const affaires = unreadAffaires(progress?.data, seen);
  const hasUnread = affaires.some(({ lines }) => lines.some(({ completionKeys }) => completionKeys.some(key => !seen.has(key))));

  return <AnalysisProgressPopover
    affaires={affaires}
    hasUnread={hasUnread}
    active={active}
    open={open}
    unavailable={!progress}
    pageCursor={progress?.cursor ?? null}
    nextCursor={progress?.data.nextCursor ?? null}
    onPageChange={(cursor) => setPinned({ cursor, page: progress })}
    onOpenChange={changeOpen}
    onSeen={acknowledge}
  />;
}
