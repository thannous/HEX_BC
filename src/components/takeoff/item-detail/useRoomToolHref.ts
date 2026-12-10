"use client";

import { useState } from "react";
import useSWRImmutable from "swr/immutable";

import { fetchRoomToolPages, roomToolOffered } from "@/lib/takeoff/room-tool-offer";

const NO_JOBS: ReadonlySet<string> = new Set();

/**
 * Where « Mesurer une pièce dans l’atelier » leads, or null where it is not offered: the proof shown must be one the
 * workshop can open (`proof`, the caller's), and its sheet must take a room there, which the reading's vector pages say.
 *
 * The vector pages are a whole reading's, and heavy: one read per reader and per job, for the visit. A job is asked
 * for the first time the shortcut could show on it (never for a plan the detail draws without them otherwise); from
 * then on its key is the reader's and the job's alone, apart from what shows the shortcut: an item of the job without
 * an observation on the page, another page or a width that changes never take the key back, nor ask again. Immutable
 * (no read again on a key that comes back, on focus or on reconnection), and a failure is an answer like another (no
 * pages, so no shortcut): never tried again.
 */
export function useRoomToolHref({ job, proof, planFileId, page, reader, href }: {
  /** The current reading's job, for a member who reviews; null otherwise. */
  job: string | null;
  /** The current reading's observations on the page shown, where the workshop can open on this proof; none elsewhere. */
  proof: readonly { vectorItemId?: string | null }[];
  planFileId: string | null | undefined;
  page: number;
  /** Who reads (the viewer, the reader's identity): the pages are read once for each. */
  reader: readonly [string | undefined, number];
  /** The workshop's address on the proof, its room tool asked for; null where it cannot be written. */
  href: (hasVectorReference: boolean) => string | null;
}): string | null {
  const [asked, setAsked] = useState<ReadonlySet<string>>(NO_JOBS);
  if (job && proof.length > 0 && !asked.has(job)) setAsked(new Set([...asked, job]));
  const roomJob = job && (asked.has(job) || proof.length > 0) ? job : null;
  const pages = useSWRImmutable(roomJob ? ["poste-room-tool", ...reader, roomJob] : null,
    () => fetchRoomToolPages(roomJob!).catch(() => null), { shouldRetryOnError: false });
  return proof.length > 0 && roomToolOffered(pages.data ?? undefined, planFileId, page)
    ? href(proof.some(({ vectorItemId }) => vectorItemId)) : null;
}
