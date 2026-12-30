"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { useToast } from "@/components/feedback/toast-provider";
import type { AnalysisProgress, AnalysisProgressLine } from "@/lib/affaires/analysis-progress-contract";
import { isBriefProgress } from "@/lib/affaires/analysis-progress-path";
import { affaireSectionHref } from "@/lib/affaires/sections";
import { refreshProgress, useDceRefreshes } from "./DceRefreshProvider";

import {
  createProgressReader,
  isActiveAnalysis,
  type FeedState,
  type ProgressPage,
  type Seen,
  startAnalysisProgressFeed,
  unreadAffaires,
  pastTakeoff,
  progressCadence,
  WAITING_INTERVAL_MS,
} from "./analysis-progress-feed";

import AnalysisProgressPopover from "./AnalysisProgressPopover";

const HISTORY_WINDOW_MS = 24 * 60 * 60_000;

// The notification list is server rendered. Reuse the global feed when an analysis
// finishes or a reviewer settles a hold while that page is open.
function RefreshNotifications({ data }: { data: AnalysisProgress }) {
  const router = useRouter();
  const signature = JSON.stringify([
    data.affaires.flatMap(group => group.lines.filter(line => line.kind === "takeoff" && line.state === "finished")
      .flatMap(line => line.completionKeys)).sort(),
    data.controls?.map(item => item.answerId ?? item.itemId).sort(),
  ]);
  const previous = useRef(signature);
  useEffect(() => {
    if (previous.current === signature) return;
    previous.current = signature;
    router.refresh();
  }, [router, signature]);
  return null;
}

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

function isDocumentProgress(line: AnalysisProgressLine) {
  return line.kind === "dossier" && !isBriefProgress(line);
}

function newCompletions(previous: AnalysisProgress, current: AnalysisProgress) {
  const previousLinesByAffaire = new Map(previous.affaires.map(({ id, lines }) => [id, lines]));
  const previousReadAt = Date.parse(previous.observedAt);

  return current.affaires.flatMap(({ id, name, lines }) => {
    const previousLines = previousLinesByAffaire.get(id) ?? [];
    const previousKeys = new Set(previousLines.flatMap((line) => line.completionKeys));
    const dossierInProgress = lines.some((line) => isDocumentProgress(line) && line.state !== "finished");

    return lines.flatMap((line) => {
      if (line.state !== "finished" || (isDocumentProgress(line) && dossierInProgress) ||
          !line.completionKeys.some((key) => !previousKeys.has(key))) return [];

      // A late commit can carry a timestamp older than the poll which still saw it in progress.
      const wasActive = previousLines.some((old) => old.state !== "finished" && old.kind === line.kind &&
        (isDocumentProgress(line) ? isDocumentProgress(old) : old.id === line.id));
      const recent = !isDocumentProgress(line) && Date.parse(line.updatedAt) >= previousReadAt;
      return wasActive || recent ? [{ name, line }] : [];
    });
  });
}

export function AnalysisProgressIndicator({ tenantId, userId, active = false, pollingEnabled = true, side = "bottom" }: {
  tenantId: string; userId: string; active?: boolean; pollingEnabled?: boolean;
  /** Where the list opens from its button: beside the rail from 64rem, above the bottom bar under it. */
  side?: "top" | "right" | "bottom";
}) {
  const storageKey = `mergeone:analysis-progress:completions:${tenantId}:${userId}`;
  const toast = useToast();
  const jobs = useDceRefreshes();
  const lastJobs = useRef(jobs);
  useEffect(() => {
    for (const job of jobs) {
      if (job.state === "running" || !lastJobs.current.some(old =>
        old.project === job.project && old.state === "running")) continue;
      toast.info({
        title: job.state === "done" ? "Analyse des pièces terminée" : "Actualisation interrompue",
        description: job.name,
        action: { label: "Voir le dossier", href: affaireSectionHref(job.project, "dossier") },
      });
    }
    lastJobs.current = jobs;
  }, [jobs, toast]);
  const read = useMemo(() => createProgressReader({ tenantId, userId }), [tenantId, userId]);
  const [feed, setFeed] = useState<FeedState>({ head: null, shown: null });
  const [open, setOpen] = useState(false);
  const [showRecent, setShowRecent] = useState(false);
  // While open, the page the member keeps in view (null: the first page) and its last read.
  const [pinned, setPinned] = useState<{ cursor: string | null; page: ProgressPage | null } | null>(null);
  const [seen, setSeen] = useState(() => storedCompletions(storageKey));
  const seenRef = useRef<Seen>(seen);
  const openRef = useRef(false);
  const feedRef = useRef<ReturnType<typeof startAnalysisProgressFeed> | null>(null);

  useEffect(() => {
    if (!pollingEnabled) return;
    let previous: AnalysisProgress | undefined;
    const started = startAnalysisProgressFeed({
      tenantId, userId, read,
      onState: (next) => {
        setFeed(next);
        const current = next.head?.data;
        if (!current || current === previous) return;
        const before = previous;
        previous = current;
        if (!before || document.visibilityState !== "visible") return;

        const completions = newCompletions(before, current);
        const [completion] = completions;
        if (completions.length > 1) {
          toast.info({ title: "Nouveaux résultats d'analyse" });
        } else if (completion) {
          toast.info({
            title: completion.line.status,
            description: completion.name,
            action: { label: isBriefProgress(completion.line) ? "Voir le brief" : "Voir le suivi", href: completion.line.href },
          });
        }
      },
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
  }, [pollingEnabled, read, storageKey, tenantId, toast, userId]);

  // A pinned page follows the same live cadence while the panel is open.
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
      timer = setTimeout(refresh, page ? Math.min(progressCadence(page.data), WAITING_INTERVAL_MS) : WAITING_INTERVAL_MS);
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
    setShowRecent(false);
    setSeen(new Map(seenRef.current));
    // Closing an older page looks for unread results again with the new acknowledgements.
    if (progress?.cursor || pinned?.cursor) feedRef.current?.wake();
    setPinned(null);
  }

  const recent = progress?.data.affaires.some(({ lines }) => lines.some(line => pastTakeoff(line, seen)));
  const affaires = unreadAffaires(progress?.data, seen, showRecent);
  const hasUnread = affaires.some(({ lines }) => lines.some(({ completionKeys }) => completionKeys.some(key => !seen.has(key))));
  const isReading = jobs.some(job => job.state === "running") ||
    (feed.head?.data.affaires.some(({ lines }) => lines.some(isActiveAnalysis)) ?? false);
  // Tab-local refreshes are independent of paginated server notifications.
  for (const job of jobs) {
    const line: AnalysisProgressLine = {
      id: "local-refresh", kind: "dossier", href: affaireSectionHref(job.project, "dossier"),
      state: job.state === "running" ? "reading" : job.state === "failed" ? "waiting" : "finished",
      status: job.state === "running" ? "Actualisation des pièces" :
        job.state === "failed" ? "Actualisation interrompue" : "Analyse des pièces terminée",
      detail: job.state === "failed" ? "Reprendre depuis le dossier" : refreshProgress(job),
      updatedAt: job.updatedAt, completionKeys: [],
    };
    const group = affaires.find(entry => entry.id === job.project);
    if (group) group.lines.unshift(line);
    else affaires.unshift({ id: job.project, name: job.name, lines: [line] });
  }

  return <>
    {active && feed.head && <RefreshNotifications data={feed.head.data} />}
    <AnalysisProgressPopover
      viewerKey={tenantId + ":" + userId}
      questions={feed.head?.data.questions}
      controls={feed.head?.data.controls}
      moreControls={feed.head?.data.moreControls}
      side={side}
      affaires={affaires}
      recent={recent ? { shown: showRecent, toggle: () => setShowRecent(value => !value) } : undefined}
      hasUnread={hasUnread}
      active={active}
      isReading={isReading}
      open={open}
      unavailable={!progress}
      pageCursor={progress?.cursor ?? null}
      nextCursor={progress?.data.nextCursor ?? null}
      onPageChange={(cursor) => setPinned({ cursor, page: progress })}
      onOpenChange={changeOpen}
      onSeen={acknowledge}
    />
  </>;
}
