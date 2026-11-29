"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * The preview requests of the workbook import (lot 5): the office goes on correcting while the server compares the
 * sheet with the catalogue. Each change asks for a preview of its revision; the changes that follow one another
 * within `PREVIEW_COALESCE_MS` are sent together, as one request of the last revision. At most one request is in
 * flight: a newer ask aborts it. Only the answer of the latest ask is given back; an older one never reaches the
 * screen, even when it arrives last.
 */

/**
 * How long a change waits for the next one before its preview is asked for. A click on « Écarter cette ligne » or a
 * family chosen after another comes within it; a cell typed after another does not, and is sent alone. Small
 * beside the time of a preview of a large sheet (the catalogue read, the reader, the table drawn again).
 */
export const PREVIEW_COALESCE_MS = 300;

export type PreviewAsk<T> = (signal: AbortSignal) => Promise<T>;

export type PreviewQueue<T> = {
  /** Asks for the preview of `revision`; `immediate` sends it at once (a file read, a tab changed, a refresh). */
  request: (revision: number, ask: PreviewAsk<T>, options?: { immediate?: boolean }) => void;
  /** Forgets the ask waiting or in flight: nothing it answers is given back. */
  cancel: () => void;
  /** A preview is asked for and not answered yet: what the screen shows is not that of the latest change. */
  isPending: () => boolean;
};

export function createPreviewQueue<T>({ delayMs = PREVIEW_COALESCE_MS, onAnswer, onError, onPendingChange }: {
  delayMs?: number;
  /** The answer of the latest ask, with the revision it was asked for. */
  onAnswer: (answer: T, revision: number) => void;
  /** The latest ask failed otherwise than by its abort. */
  onError?: (error: unknown, revision: number) => void;
  onPendingChange?: (pending: boolean) => void;
}): PreviewQueue<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inFlight: AbortController | null = null;
  let latest = 0;
  let pending = false;

  function setPending(next: boolean) {
    if (pending === next) return;
    pending = next;
    onPendingChange?.(next);
  }

  function stop() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    inFlight?.abort();
    inFlight = null;
  }

  function start(ticket: number, revision: number, ask: PreviewAsk<T>) {
    timer = null;
    const controller = new AbortController();
    inFlight = controller;
    const settle = (deliver: () => void) => {
      // An older ask, or one aborted since: its answer says nothing of the sheet as it is now.
      if (ticket !== latest || controller.signal.aborted) return;
      inFlight = null;
      setPending(false);
      deliver();
    };
    let asked: Promise<T>;
    try {
      asked = ask(controller.signal);
    } catch (error) {
      asked = Promise.reject(error);
    }
    asked.then(
      (answer) => settle(() => onAnswer(answer, revision)),
      (error: unknown) => settle(() => onError?.(error, revision)),
    );
  }

  return {
    request(revision, ask, { immediate = false } = {}) {
      stop();
      latest += 1;
      const ticket = latest;
      setPending(true);
      if (immediate || delayMs <= 0) start(ticket, revision, ask);
      else timer = setTimeout(() => start(ticket, revision, ask), delayMs);
    },
    cancel() {
      stop();
      latest += 1;
      setPending(false);
    },
    isPending: () => pending,
  };
}

/**
 * The queue for a component: `pending` to render, the handlers read at answer time, cancelled on unmount. A request
 * that fails otherwise than by its abort ends the wait too, through `onError`.
 */
export function usePreviewQueue<T>(
  onAnswer: (answer: T, revision: number) => void,
  { delayMs = PREVIEW_COALESCE_MS, onError }: { delayMs?: number; onError: (error: unknown, revision: number) => void },
) {
  const [pending, setPending] = useState(false);
  const handlers = useRef({ onAnswer, onError });
  useLayoutEffect(() => {
    handlers.current = { onAnswer, onError };
  });
  const [queue] = useState(() => createPreviewQueue<T>({
    delayMs,
    onAnswer: (answer, revision) => handlers.current.onAnswer(answer, revision),
    onError: (error, revision) => handlers.current.onError(error, revision),
    onPendingChange: setPending,
  }));
  useEffect(() => () => queue.cancel(), [queue]);
  return { pending, request: queue.request, cancel: queue.cancel, isPending: queue.isPending };
}
