"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import useSWR, { unstable_serialize, useSWRConfig } from "swr";

import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { fetchObjectBook, fetchObjectBookPictures, saveObjectBook } from "@/lib/takeoff/object-reading/client";
import { exampleKey, objectBookSchema, type ObjectBook, type ObjectReadingRefusal } from "@/lib/takeoff/object-reading/contracts";
import { isSameBook, withAdditions } from "@/lib/takeoff/object-reading/screen";

export type ObjectKindDraft = ObjectBook["kinds"][number];
export type ObjectExample = ObjectKindDraft["examples"][number];

const STALE: ObjectReadingRefusal = "TAKEOFF_OBJECTS_BOOK_STALE";
/** What is changed and not stored yet, by affaire: the screen left and opened again still has it. */
const unsaved = new Map<string, {
  /** The book as it was last known to be stored, and as it is shown. */
  stored: ObjectBook; latest: ObjectBook;
  /** What was sent without an answer: one of them may well be stored. */
  unanswered: readonly ObjectBook[];
}>();

/**
 * The book of the affaire, kept as it is changed: shown at once, then sent one version at a time, each over the revision
 * the last one gave. What changes while one is on its way leaves together in the next. `told.saved`: a version is stored;
 * `told.failed`: a change is not, and the panel says why.
 */
export function useObjectBook(projectId: string, told: { saved: () => void; failed: () => void }) {
  const key = ["object-book", projectId] as const, { cache } = useSWRConfig();
  const { data, error, mutate } = useSWR<ObjectBook, unknown>(key, () => fetchObjectBook(projectId), { revalidateOnFocus: false });
  const [edited, setEdited] = useState<ObjectBook | null>(() => unsaved.get(projectId)?.latest ?? null);
  const [failure, setFailure] = useState<unknown>(null);
  /** What the last change asked too much of: its sentence. The book stays as it was. */
  const [refused, setRefused] = useState<string | null>(null);
  const sending = useRef<Promise<void> | null>(null), tell = useRef(told);
  useEffect(() => { tell.current = told; });
  const book = edited ?? data ?? null, name = unstable_serialize(key);
  // The book of this very moment: what is drawn may be one answer late.
  const present = useCallback(() => {
    const stored = cache.get(name)?.data as ObjectBook | undefined;
    return unsaved.get(projectId) ?? (stored ? { stored, latest: stored, unanswered: [] } : null);
  }, [cache, name, projectId]);

  const send = useCallback(() => {
    sending.current ??= (async () => {
      setFailure(null);
      try {
        for (let own = unsaved.get(projectId); own; own = unsaved.get(projectId)) {
          const leaving = own.latest;
          let stored: ObjectBook, found = false;
          try {
            stored = await saveObjectBook(projectId, leaving);
          } catch (refusal) {
            if (!isTakeoffApiError(refusal) || refusal.code !== STALE) {
              const now = unsaved.get(projectId) ?? own;
              unsaved.set(projectId, { ...now, unanswered: [...now.unanswered, leaving] });
              throw refusal;
            }
            // Changed by this very screen, whose answer was lost: it goes on from there. Else by somebody else.
            stored = await fetchObjectBook(projectId);
            found = [leaving, ...own.unanswered].some((sent) => isSameBook(sent, stored));
            if (!found) throw refusal;
          }
          const latest = unsaved.get(projectId)?.latest ?? leaving, ended = found ? isSameBook(latest, stored) : latest === leaving;
          if (ended) unsaved.delete(projectId);
          else unsaved.set(projectId, { stored, latest: { ...latest, revision: stored.revision }, unanswered: [] });
          await mutate(stored, { revalidate: false });
          setEdited(unsaved.get(projectId)?.latest ?? null);
          tell.current.saved();
        }
      } catch (refusal) {
        setFailure(refusal);
        tell.current.failed();
        throw refusal;
      }
    })().finally(() => { sending.current = null; });
    return sending.current;
  }, [mutate, projectId]);
  /** Its failure is shown, with « Réessayer ». */
  const retry = useCallback(() => void send().catch(() => undefined), [send]);
  useEffect(() => { if (unsaved.has(projectId)) retry(); }, [projectId, retry]);

  const change = useCallback((next: (book: ObjectBook) => ObjectBook) => {
    const now = present();
    if (!now) return;
    const checked = objectBookSchema.safeParse(next(now.latest));
    setRefused(checked.success ? null : checked.error.issues[0].message);
    if (!checked.success) return tell.current.failed();
    unsaved.set(projectId, { ...now, latest: checked.data });
    setEdited(checked.data);
    retry();
  }, [present, projectId, retry]);

  /** Once every change is saved, the usual kinds as they are shown included: the revision that has them all. */
  const settle = useCallback(async () => {
    const now = present();
    if (!now) throw new Error("Le carnet n’est pas encore ouvert.");
    if (now.latest.revision === 0) unsaved.set(projectId, now);
    await send();
    return present()!.latest.revision;
  }, [present, projectId, send]);

  /** The book as somebody else left it, with what was added here since: the rest of what could not be saved is left out. */
  const reload = useCallback(async () => {
    const own = unsaved.get(projectId);
    try {
      const stored = await fetchObjectBook(projectId);
      unsaved.delete(projectId);
      setFailure(null);
      setRefused(null);
      await mutate(stored, { revalidate: false });
      setEdited(null);
      const again = own ? withAdditions(stored, own.stored, own.latest) : stored;
      if (!isSameBook(again, stored)) change(() => again);
    } catch (refusal) {
      setFailure(refusal);
    }
  }, [change, mutate, projectId]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      // What is being typed is kept first, as when its field is left.
      if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
      if (unsaved.has(projectId)) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [projectId]);

  return { book, unread: book === null ? error ?? null : null, failure, refused, /** Changes on their way, or that could not leave. */ unsaved: edited !== null, change, settle, reload, retry };
}

/**
 * The picture of each framed example: the one cut from the plan on screen as it was framed, else the one the server
 * draws, asked once. `undefined` while it is drawn; null when it cannot be.
 */
export function useExamplePictures(projectId: string, book: ObjectBook | null) {
  const [cut, setCut] = useState<ReadonlyMap<string, string>>(() => new Map());
  const missing = Boolean(book?.revision && book.kinds.some(({ examples }) => examples.some((example) => !cut.has(exampleKey(example)))));
  const { data, error, isValidating, mutate } = useSWR(missing ? ["object-book-pictures", projectId] : null, () => fetchObjectBookPictures(projectId),
    { revalidateOnFocus: false, revalidateOnReconnect: false, shouldRetryOnError: false });
  const of = (example: ObjectExample) => {
    const key = exampleKey(example), drawn = data?.[key];
    return cut.get(key) ?? (typeof drawn === "string" ? `data:image/png;base64,${drawn}` : isValidating || !(data || error) ? undefined : null);
  };
  return { of, redraw: () => void mutate(), keep: (example: ObjectExample, picture: string) => setCut((known) => new Map(known).set(exampleKey(example), picture)) };
}
