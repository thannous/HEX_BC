"use client";

import { useState } from "react";
import useSWR, { unstable_serialize, useSWRConfig } from "swr";

import { commandObjectReading, fetchSheetReading } from "@/lib/takeoff/object-reading/client";
import type { ObjectReadingCommand, ObjectReadingStatus } from "@/lib/takeoff/object-reading/contracts";

/** How often a reading under way is asked for: some zones end every few seconds. */
const FOLLOW_MS = 2_500;
/** A stopped reading still receives the zones that were on their way, for some minutes; after that they do not come. */
const ARRIVING_MS = 10_000, ARRIVING_FOR_MS = 5 * 60_000;
/** What was found reaches the postes just after the reading ends. */
const PROPOSING_FOR_MS = 30_000;

/** When a reading is asked for again: 0, only once the page is looked at. */
function followEvery(reading: ObjectReadingStatus | null | undefined) {
  if (reading?.state === "reading") return FOLLOW_MS;
  if (reading?.state !== "done" && reading?.state !== "stopped") return 0;
  const endedFor = Date.now() - Date.parse(reading.finishedAt ?? reading.createdAt);
  if (endedFor < PROPOSING_FOR_MS && reading.kinds.some(({ toPropose, held }) => toPropose > 0 && held === null)) return FOLLOW_MS;
  return reading.state === "stopped" && reading.heldNanoUsd > 0 && endedFor < ARRIVING_FOR_MS ? ARRIVING_MS : 0;
}

export type ObjectReadingState = ReturnType<typeof useObjectReading>;
/** The last command of a page that is on its way, or that was refused; `first`: what is done before it leaves. */
type Gesture = { on: string; what: ObjectReadingCommand; first?: () => Promise<unknown>; refusal: unknown };

/**
 * The reading of a sheet, followed while it runs and asked again each time the page is looked at: it goes on when the
 * page is closed, and a zone given up as lost may still arrive. An answer belongs to the page it was asked from, whichever
 * is on screen when it comes.
 */
export function useObjectReading(projectId: string, sha256: string, page: number) {
  const key = ["object-reading", projectId, sha256, page] as const, on = unstable_serialize(key);
  const { cache, mutate } = useSWRConfig();
  const { data, error } = useSWR<ObjectReadingStatus | null, unknown>(key, () => fetchSheetReading(projectId, { sha256, page }), {
    revalidateOnFocus: true,
    // Written here, anew at each render: the library starts its timer again only for another function.
    refreshInterval: (latest) => followEvery(latest),
    // A cut never freezes a reading that goes on: it is asked for as often as it is followed, any other ever less.
    onErrorRetry: (_failure, _key, _config, revalidate, again) => {
      const known = cache.get(on)?.data as ObjectReadingStatus | null | undefined;
      window.setTimeout(() => void revalidate(again), known?.state === "reading" ? FOLLOW_MS : FOLLOW_MS * 2 ** Math.min(again.retryCount, 8));
    },
  });
  const [last, setLast] = useState<Gesture | null>(null);
  const here = last?.on === on ? last : null, sent = here !== null && here.refusal === null ? here.what.action : null;

  /** Without a status the reading is asked for again, over the one shown; what is known in the end. */
  async function follow(status?: ObjectReadingStatus) {
    setLast((now) => (now?.refusal ? null : now));
    return (status ? await mutate(key, status, { revalidate: false }) : await mutate(key)) as ObjectReadingStatus | null | undefined;
  }

  /** Whether it was done; its refusal is kept, or that of what goes `first`. */
  async function command(what: ObjectReadingCommand, first?: Gesture["first"]) {
    if (!data || sent) return false;
    const gesture: Gesture = { on, what, first, refusal: null };
    setLast(gesture);
    try {
      await first?.();
      await mutate(key, await commandObjectReading(projectId, data.id, what), { revalidate: false });
      setLast((now) => (now === gesture ? null : now));
      return true;
    } catch (refusal) {
      setLast((now) => (now === gesture ? { ...gesture, refusal } : now));
      void mutate(key);
      return false;
    }
  }

  return { reading: data ?? null, opening: data === undefined && !error, sent, command, follow,
    /** What was refused, and the command it was; else why the reading cannot be asked for. */
    refusal: here?.refusal ?? (data === undefined || data?.state === "reading" ? error : null) ?? null, refused: here?.refusal ? here.what : null,
    retry: () => (here?.refusal ? command(here.what, here.first) : follow()) };
}
