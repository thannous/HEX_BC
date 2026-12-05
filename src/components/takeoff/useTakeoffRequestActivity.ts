"use client";

import { useCallback, useMemo, useRef } from "react";
import useSWR from "swr";

import {
  takeoffReadRetry, useFollowTakeoffActivity, useTakeoffActivityFeed, viewerOfKey,
} from "@/components/takeoff/useTakeoffActivityFeed";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { takeoffRequestRefreshInterval } from "@/lib/takeoff/request-activity";
import { fetchTakeoffRequestActivity } from "@/lib/takeoff/request-activity-client";
import type {
  TakeoffRequestActivity,
  TakeoffRequestActivityResponse,
  TakeoffRequestActivityView,
} from "@/lib/takeoff/request-activity-contracts";

/**
 * The cache key of the affaire's request activity: the member and their tenant come first, so that a change of member
 * never serves another member's answer, then the affaire, the view, its target (a request or an analysis) and its page.
 */
export type TakeoffRequestActivityKey = readonly [
  scope: "takeoff-request-activity", viewerKey: string, projectId: string, view: TakeoffRequestActivityView, target: string, offset: number, includeStandaloneHistory: boolean, standaloneOffset: number,
];

export const isTakeoffRequestActivityKey = (key: unknown) => Array.isArray(key) && key[0] === "takeoff-request-activity";

/** A refusal of access (no session, no right, no affaire): what was shown is withdrawn and nothing is read again. */
export function isTakeoffReadRefusal(error: unknown) {
  return isTakeoffApiError(error) && (error.status === 401 || error.status === 403 || error.status === 404);
}

/**
 * Which view each answer answers: SWR keeps the previous view's answer while the next has none (keepPreviousData), and
 * keeps returning it when the next one's read fails. The page tells the two apart by the answer's own view.
 */
const answeredViews = new WeakMap<object, string>();

type Memo = {
  dossierPosition: string | null; dossierChanged: TakeoffRequestActivity["dossierChanged"];
  actionKey: string | null; actionReadAt: string | null; action: TakeoffRequestActivity["action"];
};

/**
 * The affaire's request activity, read once and then again only when the affaire's takeoff marker moved, whatever the view
 * (useTakeoffActivityFeed: one check per browser, at the pace the server answers, never once all is final nor in a hidden
 * tab): the history too, which shows what the light read's signature does not carry (an analysis reported to the
 * estimate). A read that failed (the network, the server, a timeout) is tried again after 30, 60 then 110 s, the page
 * showing the last known state meanwhile; a refusal withdraws what was shown and stops. A return to the tab after
 * 5 minutes and the reconnection read it at once. `poll`: the view announces how fresh it is (its freshness line). The dossier's difference and the gesture before an admission are
 * not computed again when they did not move (the page sends what it last read). `ownRequestOnly`: the review of a plan
 * follows its own request, not the rest of the affaire (only for the freshness it announces).
 */
export function useTakeoffRequestActivity(input: {
  viewerKey: string;
  projectId: string;
  view: TakeoffRequestActivityView;
  target?: string | null;
  offset?: number;
  poll: boolean;
  enabled?: boolean;
  ownRequestOnly?: boolean;
  includeStandaloneHistory?: boolean;
  standaloneOffset?: number;
}) {
  const memos = useRef(new Map<string, Memo>());
  const fetchActivity = useCallback(async (key: TakeoffRequestActivityKey) => {
    const [, , projectId, view, target, offset, includeStandaloneHistory, standaloneOffset] = key;
    const memoKey = key.join("|");
    const last = memos.current.get(memoKey);
    const answer: TakeoffRequestActivityResponse = await fetchTakeoffRequestActivity(projectId, {
      view, ...(includeStandaloneHistory ? { includeStandaloneHistory, standaloneOffset } : {}), requestId: view === "request" ? target : null, jobId: view === "job" ? target : null, offset,
      dossierSeen: last?.dossierPosition ?? null, actionSeen: last?.actionKey ?? null, actionSeenAt: last?.actionReadAt ?? null,
    });
    const current = answer.current;
    // What the server did not compute again is the last answer's.
    const dossierChanged = answer.reused.dossier ? last?.dossierChanged ?? null : current?.dossierChanged ?? null;
    const action = answer.reused.action ? last?.action ?? null : current?.action ?? null;
    memos.current.set(memoKey, {
      dossierPosition: answer.reused.dossierPosition, dossierChanged,
      actionKey: answer.reused.actionKey, actionReadAt: answer.reused.action ? last?.actionReadAt ?? null : answer.observedAt, action,
    });
    // One object per read, stamped with the view it answers.
    const read = current ? { ...answer, current: { ...current, dossierChanged, action } } : { ...answer };
    answeredViews.set(read, memoKey);
    return read;
  }, []);
  const key: TakeoffRequestActivityKey | null = input.enabled === false ? null
    : ["takeoff-request-activity", input.viewerKey, input.projectId, input.view, input.target ?? "", input.offset ?? 0, input.includeStandaloneHistory === true, input.standaloneOffset ?? 0];
  const result = useSWR(key, fetchActivity, {
    revalidateOnFocus: false,
    revalidateOnReconnect: true,
    // The previous view's answer stays while the next one loads (another page of history, the latest execution after a
    // linked one), as `kept`, never as this view's `data`: the page keeps it in place, marked busy, and never takes it
    // for this view's answer. The page remounts for another member.
    keepPreviousData: true,
    // A failed read is tried again after 30, 60 then 110 s, or once the tab is shown; a refusal withdraws what was shown
    // and stops.
    ...takeoffReadRetry,
  });
  const refused = isTakeoffReadRefusal(result.error);
  // An answer not stamped (a test's) is this view's.
  const answeredView = result.data === undefined ? undefined : answeredViews.get(result.data);
  const own = result.data !== undefined && (answeredView === undefined || answeredView === key?.join("|"));
  const data = refused || !own ? undefined : result.data;
  /** The previous view's answer while this view's is awaited; none once this view's read failed or was refused. */
  const kept = refused || own || result.error !== undefined ? undefined : result.data;
  const follows = key !== null && !refused;
  const activity = useTakeoffActivityFeed({ ...viewerOfKey(input.viewerKey), projectId: input.projectId, enabled: follows });
  const { mutate } = result;
  // A read the marker (or a delay's end) asks for reads the gesture again: the marker moves when the database's clock
  // changes the gesture, and the server would otherwise keep the one it read less than 30 s before under the new marker.
  const reread = useCallback(() => {
    for (const [memoKey, memo] of memos.current) memos.current.set(memoKey, { ...memo, actionKey: null });
    void mutate();
  }, [mutate]);
  // A retry's delay ends by the clock alone: the answer is read again when the server said it would change.
  const current = data?.current;
  const history = data?.history;
  const waits = useMemo(() => [current, ...history ?? []].flatMap((request) => request?.jobs ?? []), [current, history]);
  // A failed read is tried again by its own retry, not at each check meanwhile.
  useFollowTakeoffActivity({ state: activity, marker: data ? data.activityMarker ?? null : undefined, refresh: reread,
    busy: result.isValidating, enabled: follows, failed: result.error !== undefined, waits,
    // Several screens may read one view (a plan's review: its plans' navigation and the send of its lines): once per event.
    readKey: key ? JSON.stringify(key) : undefined });
  // How often the page says it reads (its freshness line); the reads themselves follow the marker.
  const refreshMs = input.poll && follows ? takeoffRequestRefreshInterval(data, Boolean(result.error), { ownRequestOnly: input.ownRequestOnly }) : 0;
  // The last instant the marker vouched for this answer (a later failed check keeps it): the state shown is that recent.
  const checkedAt = input.poll && follows && activity?.checkedAt && activity.marker === data?.activityMarker
    ? new Date(activity.checkedAt).toISOString() : null;
  return { ...result, data, kept, refused, refreshMs, checkedAt };
}
