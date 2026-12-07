"use client";

import { useCallback, useRef, type Dispatch, type RefObject, type SetStateAction } from "react";

import type { Loaded } from "@/components/takeoff/count-marks/countMarksReads";
import type { Completion, CompletionTarget } from "@/components/takeoff/item-detail/useCompletions";
import type { CountMarksReader } from "@/lib/takeoff/count-marks-client";

import { removedOf, type Removed } from "./countMarksContext";

/** The removed marks of the page, read on demand by lots at the page's revision; never drawn on the plan. */
export function useCountMarksRemoved({ answerId, inScope, page, removed, reader, screen, start, refusedBy, readAgain,
  setRemoved, setWantRemoved, setNotice, wantRemovedRef, loadedRef }: {
  answerId: string | null;
  inScope: boolean;
  page: number;
  removed: Removed | null;
  reader: CountMarksReader;
  screen: string;
  start: (target: CompletionTarget) => Completion;
  refusedBy: (error: unknown, done: Completion) => boolean;
  readAgain: () => void;
  setRemoved: Dispatch<SetStateAction<Removed | null>>;
  setWantRemoved: (want: boolean) => void;
  setNotice: (notice: string) => void;
  /** Whether the removed marks are shown, as last asked. */
  wantRemovedRef: RefObject<boolean>;
  /** The page's lots as last read. */
  loadedRef: RefObject<Loaded | null>;
}) {
  const showRemoved = useCallback((show: boolean) => {
    setWantRemoved(show);
    wantRemovedRef.current = show;
    if (!show || !answerId || !inScope) {
      setRemoved(null);
      return;
    }
    const done = start({ screen, item: answerId, reading: String(page) });
    reader.readPage({ answerId, page, states: ["removed"] }).then((read) => {
      if (!done.current() || !wantRemovedRef.current) return;
      // Read at another revision than the page shown: both are read again, at one.
      if (read.revision !== loadedRef.current?.view.revision) {
        readAgain();
        return;
      }
      setRemoved(removedOf(read));
    }).catch((error: unknown) => {
      if (refusedBy(error, done) || !done.current()) return;
      setNotice("Les repères retirés n’ont pas pu être lus.");
    });
  }, [answerId, inScope, loadedRef, page, readAgain, reader, refusedBy, screen, setNotice, setRemoved, setWantRemoved, start,
    wantRemovedRef]);

  /** The next lot of the removed marks, after the last one read, to the last cursor; one read per cursor. */
  const removedCursor = useRef<string | null>(null);
  const loadMoreRemoved = useCallback(() => {
    const cursor = removed?.nextAfter;
    if (!cursor || !answerId || removedCursor.current === cursor) return;
    removedCursor.current = cursor;
    const done = start({ screen, item: answerId, reading: String(page) });
    reader.readPage({ answerId, page, states: ["removed"], after: cursor }).then((read) => {
      if (!done.current()) return;
      if (read.revision !== loadedRef.current?.view.revision) {
        readAgain();
        return;
      }
      setRemoved((value) => (value && value.nextAfter === cursor ? { marks: [...value.marks, ...read.marks], total: read.total,
        nextAfter: read.nextAfter, revision: read.revision } : value));
    }).catch((error: unknown) => {
      if (refusedBy(error, done) || !done.current()) return;
      setNotice("La suite des repères retirés n’a pas pu être lue.");
    }).finally(() => {
      if (removedCursor.current === cursor) removedCursor.current = null;
    });
  }, [answerId, loadedRef, page, readAgain, reader, refusedBy, removed?.nextAfter, screen, setNotice, setRemoved, start]);
  return { showRemoved, loadMoreRemoved };
}
