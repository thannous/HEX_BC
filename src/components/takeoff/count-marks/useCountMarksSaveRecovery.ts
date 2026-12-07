"use client";

import { useCallback, type RefObject } from "react";

import { readNamedRetained, type Loaded } from "@/components/takeoff/count-marks/countMarksReads";
import { isRightRefusal, type Completion } from "@/components/takeoff/item-detail/useCompletions";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";
import { TAKEOFF_COUNT_MARKS_READ_CHANGING_MESSAGE } from "@/lib/takeoff/count-marks-contracts";
import { rebaseCountMarkDraft } from "@/lib/takeoff/count-marks-view";

import { newKey, type CountMarkNeighbour, type Session, type UpdateCountMarkDraft } from "./countMarksContext";

/**
 * What a refused save reads before the member saves again: the session made again on a later revision (a stale one),
 * and the retained marks a possible duplicate named, each one loaded before the member answers about it.
 */
export function useCountMarksSaveRecovery({ reader, readLots, reload, refusedBy, withdrawForRight, updateDraft, sessionRef,
  loadedRef, setLoaded, setNotice, setRefusedNeighbours }: {
  reader: CountMarksReader;
  readLots: (target: { answerId: string; page: number }, from: Loaded | null) => Promise<Loaded>;
  reload: (options?: { say?: boolean }) => Promise<Loaded | null>;
  refusedBy: (error: unknown, done: Completion) => boolean;
  withdrawForRight: (error: unknown) => void;
  updateDraft: UpdateCountMarkDraft;
  /** The session as last written. */
  sessionRef: RefObject<Session | null>;
  /** The page's lots as last read. */
  loadedRef: RefObject<Loaded | null>;
  setLoaded: (loaded: Loaded) => void;
  setNotice: (notice: string) => void;
  setRefusedNeighbours: (neighbours: Record<string, CountMarkNeighbour>) => void;
}) {
  /** The session made again on what was read since: this answer's revision and the others' as the command needs them. */
  const rebase = useCallback(async (next: Loaded, done: Completion) => {
    const value = sessionRef.current?.draft;
    if (!value || value.answerId !== next.answerId) return;
    const named = [...new Set(value.entries.flatMap((entry) => Object.keys(entry.others)))];
    const revisions: Record<string, number> = {};
    for (const mark of next.marks) for (const other of mark.others) revisions[other.answerId] = other.revision;
    for (const other of named.filter((answer) => revisions[answer] === undefined)) {
      const entry = value.entries.find((candidate) => other in candidate.others);
      try {
        revisions[other] = (await reader.readPage({ answerId: other, page: entry?.page ?? next.page, limit: 1 })).revision;
      } catch (error) {
        // A refusal of the member's right reaches the screen that owns the marks; any other failure leaves that answer
        // unread: the command names it as before and refuses it if it changed.
        if (isRightRefusal(error)) {
          if (done.ownScreen()) withdrawForRight(error);
          return;
        }
      }
    }
    if (!done.current()) return;
    updateDraft((draftValue) => rebaseCountMarkDraft(draftValue, { revision: next.view.revision, others: revisions }, newKey()),
      { bySave: true });
  }, [reader, sessionRef, updateDraft, withdrawForRight]);

  /**
   * The page's next lots until every mark a refusal named is loaded (or the page ends), so that the member sees each one
   * before answering about it.
   */
  const loadNamed = useCallback(async (markIds: readonly string[], done: Completion, of: string, on: number) => {
    try {
      if (of !== loadedRef.current?.answerId || on !== loadedRef.current.page) {
        // The retained marks of another answer (a reattribution's target), or of another page than the one shown: read on
        // the refused gesture's page at one revision, else the member is told the marks are changing.
        const found = await readNamedRetained(reader, { answerId: of, page: on, markIds }, done.current);
        if (found === "gone") return;
        if (found) setRefusedNeighbours(found);
        else setNotice(TAKEOFF_COUNT_MARKS_READ_CHANGING_MESSAGE);
        return;
      }
      let value = loadedRef.current;
      const missing = (loaded: Loaded) => markIds.some((markId) => !loaded.marks.some((mark) => mark.markId === markId));
      while (value && value.nextAfter && missing(value) && done.current()) {
        const previous: Loaded = value;
        const next = await readLots({ answerId: previous.answerId, page: previous.page }, previous);
        if (!done.current()) return;
        if (next.view.revision !== previous.view.revision) {
          // Read at another revision: the screen is read again, its removed marks included.
          await reload({ say: true });
          return;
        }
        loadedRef.current = next;
        setLoaded(next);
        value = next;
      }
    } catch (error) {
      // Another answer's page refused is not this one's: there, only a refusal of the member's right withdraws the marks.
      if (isRightRefusal(error)) {
        if (done.ownScreen()) withdrawForRight(error);
        return;
      }
      if (of === loadedRef.current?.answerId && refusedBy(error, done)) return;
      if (done.current()) setNotice("Les repères nommés par l’enregistrement n’ont pas pu être lus.");
    }
  }, [loadedRef, readLots, reader, refusedBy, reload, setLoaded, setNotice, setRefusedNeighbours, withdrawForRight]);
  return { rebase, loadNamed };
}
