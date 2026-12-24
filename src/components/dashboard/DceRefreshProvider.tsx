"use client";

import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from "react";
import { CONNECTION_LOST_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";

type Refresh = {
  project: string;
  name: string;
  value: number;
  total: number;
  updatedAt: string;
  state: "running" | "done" | "failed";
  error?: string;
};
type Work = (signal: AbortSignal, report: (value: number) => void) => Promise<void>;
const empty: readonly Refresh[] = [];

// Lifetime of the authenticated dashboard, not of an affaire tab. The tracker
// never retains originals, document names, choices, or analysis responses.
function createTracker(scope: string | null = null) {
  let jobs = empty;
  const completed = new Map<string, number>();
  const listeners = new Set<() => void>();
  const pending = new Map<string, AbortController>();
  const publish = (next: readonly Refresh[]) => {
    jobs = next;
    for (const listener of listeners) listener();
  };
  return {
    scope,
    version: (project: string) => completed.get(project) ?? 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    snapshot: () => jobs,
    get: (project: string) => jobs.find(job => job.project === project),
    async start(project: string, name: string, total: number, work: Work) {
      if (pending.has(project)) return;
      const request = new AbortController();
      pending.set(project, request);
      let job: Refresh = { project, name, total, value: 0, state: "running", updatedAt: new Date().toISOString() };
      const update = (patch: Partial<Refresh>) => {
        if (request.signal.aborted) return;
        job = { ...job, ...patch, updatedAt: new Date().toISOString() };
        publish([job, ...jobs.filter(entry => entry.project !== project)]);
      };
      update({});
      try {
        await work(request.signal, value => update({ value }));
        if (request.signal.aborted) return;
        completed.set(project, (completed.get(project) ?? 0) + 1);
        update({ state: "done", value: total });
      } catch (reason) {
        update({ state: "failed", error: userErrorMessage(reason, CONNECTION_LOST_MESSAGE) });
      } finally {
        if (pending.get(project) === request) pending.delete(project);
      }
    },
    dismiss(project: string) {
      if (!pending.has(project)) publish(jobs.filter(job => job.project !== project));
    },
    dispose() {
      for (const request of pending.values()) request.abort();
      pending.clear();
      completed.clear();
      jobs = empty;
    },
  };
}

const TrackerContext = createContext<ReturnType<typeof createTracker> | null>(null);

export function DceRefreshProvider({ scope, children }: { scope: string | null; children: ReactNode }) {
  const tracker = useMemo(() => createTracker(scope), [scope]);
  useEffect(() => () => tracker.dispose(), [tracker]);
  return <TrackerContext.Provider value={tracker}>{children}</TrackerContext.Provider>;
}

export function useDceTracker() {
  const provided = useContext(TrackerContext);
  const local = useMemo(() => provided ?? createTracker(), [provided]);
  useEffect(() => {
    if (!provided) return () => local.dispose();
  }, [provided, local]);
  return local;
}

export function useDceRefreshes() {
  const tracker = useDceTracker();
  return useSyncExternalStore(tracker.subscribe, tracker.snapshot, () => empty);
}

export function refreshProgress(job: Refresh) {
  return Math.floor(100 * job.value / job.total) + " % · " + job.value + " / " + job.total + " pièces";
}
