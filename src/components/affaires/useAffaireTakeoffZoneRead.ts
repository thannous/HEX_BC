"use client";

import { useCallback, useMemo } from "react";
import useSWR from "swr";

import { readAffaireTakeoffZoneAction } from "@/app/dashboard/affaires/_actions/takeoff";
import { takeoffReadRetry, useFollowTakeoffActivity, useTakeoffActivityFeed } from "@/components/takeoff/useTakeoffActivityFeed";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { unwrapTakeoffActionResult } from "@/lib/takeoff/action-result";
import type { AffaireTakeoffZoneData } from "@/lib/takeoff/affaire-takeoff-zone";

async function readZone(projectId: string) {
  return unwrapTakeoffActionResult(await readAffaireTakeoffZoneAction({ projectId }));
}

/**
 * The affaire's takeoff zone as this member reads it live: the server's answer first, read again when the affaire's
 * takeoff marker moved (the tab's one feed per member and affaire, checked at the pace the server answers: 8, 15 or 30 s,
 * never when nothing runs), never on a timer of its own. Every screen of the affaire that shows the zone (the zone
 * itself, the overview's steps) reads this one key: one read per move of the marker, whatever the number of screens.
 * `hold`: the screen is not on view (or its member is choosing in the options): it reads nothing, and once when it no
 * longer holds if the marker moved meanwhile. `enabled: false`: the screen shows the server's answer alone.
 */
export function useAffaireTakeoffZoneRead(input: {
  projectId: string;
  initialData: AffaireTakeoffZoneData | null;
  enabled?: boolean;
  hold?: boolean;
}) {
  const { projectId } = input;
  const enabled = input.enabled !== false;
  // The member of the page, in its active tenant: the zone's cache is theirs, and only what the server read for them is
  // shown (a session changed without a reload never shows another member's zone).
  const user = useOptionalUserContext();
  const viewerTenantId = user?.tenantId ?? input.initialData?.viewer.tenantId ?? null;
  const viewerUserId = user?.profile?.id ?? input.initialData?.viewer.userId ?? null;
  const ownData = useCallback((zoneData: AffaireTakeoffZoneData | null | undefined) => (zoneData
    && zoneData.viewer.tenantId === viewerTenantId && zoneData.viewer.userId === viewerUserId ? zoneData : null),
  [viewerTenantId, viewerUserId]);
  const initialData = useMemo(() => ownData(input.initialData), [ownData, input.initialData]);
  const key = enabled ? ["affaire-takeoff-zone", viewerTenantId, viewerUserId, projectId] : null;
  const { data, error, mutate, isValidating } = useSWR(key, () => readZone(projectId), {
    fallbackData: initialData ?? undefined,
    // The server read failed: try again once the zone is shown.
    revalidateOnMount: initialData === null,
    revalidateOnFocus: false,
    keepPreviousData: true,
    ...takeoffReadRetry,
  });
  const activity = useTakeoffActivityFeed({ tenantId: viewerTenantId, userId: viewerUserId, projectId, enabled });
  const reread = useCallback(() => { void mutate(); }, [mutate]);
  // A failed read is tried again by its own retry, not at each check meanwhile.
  useFollowTakeoffActivity({ state: activity, marker: ownData(data)?.activityMarker ?? (data ? null : undefined), refresh: reread,
    busy: isValidating, failed: error !== undefined, hold: input.hold, enabled, readKey: key ? JSON.stringify(key) : undefined });
  // An answer read for another member (or kept from another key) is never shown: the zone then says it cannot read it.
  const shown = useMemo(() => (data === undefined ? (error ? null : initialData) : ownData(data)),
    [data, error, initialData, ownData]);
  // A plain revalidation may resolve with cached data on failure. Opening the retry
  // selection requires a successful read in this viewer's scope.
  const refreshForOptions = async () => ownData(await mutate(() => readZone(projectId), { revalidate: false }));
  return { shown, error, mutate, isValidating, refreshForOptions };
}
