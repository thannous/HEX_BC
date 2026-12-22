import "server-only";

import { Worker } from "node:worker_threads";

import { EstimatePdfRefusal } from "./commercial-pdf-refusal";
import type { CommercialPdfAnswer, CommercialPdfInput, CommercialPdfRequest } from "./commercial-pdf-work";

/**
 * The commercial PDF's thread. react-pdf lays out an offer in one block (about 3 s for 2,000 lines): on the server's own
 * thread, every other request of the process waited for it. One thread per process serves the offers in turn. It starts
 * with the first one, or earlier with `prepareCommercialPdfThread`, and stops after a while without any: its memory then
 * returns to the system. One that stops while offers wait (its memory exhausted, an error, a layout that never ends) fails
 * them, and the next offer starts another. It gets no secret: its environment holds only PATH and NODE_ENV.
 */
const IDLE_MS = 60_000;
/** The longest wait for the next answer while offers wait: far beyond the slowest layout, it only ends one that hangs. */
const LAYOUT_MS = 120_000;

export type CommercialPdfThread = {
  postMessage(request: CommercialPdfRequest): void;
  onAnswer(listener: (answer: CommercialPdfAnswer) => void): void;
  onExit(listener: (error: Error) => void): void;
  /** Whether the process stays alive for this thread: while offers wait, not between them. */
  holdProcess(held: boolean): void;
  terminate(): void;
};

export function commercialPdfThreadOf(worker: Worker): CommercialPdfThread {
  return {
    postMessage: (request) => worker.postMessage(request),
    onAnswer: (listener) => worker.on("message", listener),
    onExit: (listener) => {
      worker.once("error", listener);
      worker.once("exit", (code) => listener(new Error(`Le fil de mise en page du PDF s’est arrêté (${code}).`)));
    },
    holdProcess: (held) => held ? worker.ref() : worker.unref(),
    terminate: () => void worker.terminate(),
  };
}

function workerThread() {
  return commercialPdfThreadOf(new Worker(new URL("./commercial-pdf-thread.ts", import.meta.url), {
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
  }));
}

type Waiting = { resolve: (pdf: Buffer) => void; reject: (error: Error) => void };

let makeThread: () => CommercialPdfThread = workerThread;
let thread: CommercialPdfThread | null = null;
let deadline: ReturnType<typeof setTimeout> | undefined;
let requests = 0;
const waiting = new Map<number, Waiting>();

/** For tests: the thread started from now on (null: a worker thread again); the one running is stopped. */
export function setCommercialPdfThreadFactory(factory: (() => CommercialPdfThread) | null) {
  makeThread = factory ?? workerThread;
  stop(new Error("Le fil de mise en page du PDF a été remplacé."));
}

function stop(error: Error) {
  clearTimeout(deadline);
  const stopped = thread;
  thread = null;
  const failed = [...waiting.values()];
  waiting.clear();
  for (const { reject } of failed) reject(error);
  stopped?.terminate();
}

/** The thread's next deadline: the next answer while offers wait, otherwise the end of its idle time. */
function watch(opened: CommercialPdfThread) {
  const busy = waiting.size > 0;
  opened.holdProcess(busy);
  clearTimeout(deadline);
  deadline = setTimeout(() => stop(new Error(busy
    ? "La mise en page du PDF n’a pas abouti dans le temps prévu."
    : "Le fil de mise en page du PDF est resté sans travail.")), busy ? LAYOUT_MS : IDLE_MS);
  deadline.unref();
}

function open() {
  if (thread) return thread;
  const opened = makeThread();
  thread = opened;
  opened.onAnswer((answer) => {
    const offer = waiting.get(answer.id);
    if (thread !== opened || !offer) return;
    waiting.delete(answer.id);
    if (answer.ok) offer.resolve(Buffer.from(answer.bytes.buffer));
    else offer.reject(answer.refused ? new EstimatePdfRefusal(answer.message) : new Error(answer.message));
    watch(opened);
  });
  opened.onExit((error) => {
    if (thread === opened) stop(error);
  });
  watch(opened);
  return opened;
}

/** Starts the thread ahead of its offer, while the database works: react-pdf takes a good part of a second to load. */
export function prepareCommercialPdfThread() {
  try {
    const opened = open();
    if (!waiting.size) watch(opened);
  } catch {
    // The offer starts its thread itself, and reports why it cannot.
  }
}

/** The offer's PDF. Rejects with EstimatePdfRefusal when its content does not fit its pages. */
export async function renderCommercialPdf(input: CommercialPdfInput): Promise<Buffer> {
  const opened = open();
  const id = ++requests;
  opened.postMessage({ id, input });
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    // One more offer does not extend the time of those already waiting.
    if (waiting.size === 1) watch(opened);
  });
}
