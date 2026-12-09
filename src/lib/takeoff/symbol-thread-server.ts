import "server-only";

import { randomUUID } from "node:crypto";
import { Worker } from "node:worker_threads";

import { ApiError } from "@/lib/http/api-error";

import type { SearchPageResult } from "./count-marks-symbol-reader-server";
import { toInstant, type ParentMessage, type ThreadMessage, type ThreadPort } from "./symbol-thread-protocol";
import type { KeyedBytes, SymbolThreadArguments, SymbolThreadOperation, SymbolThreadResults } from "./symbol-thread-work";
import type { Box } from "./vectors/geometry";

/**
 * The symbol searches' threads, from the server's process (symbol-thread-work.ts says what they compute). A search across
 * sheets takes a thread of its own for its whole length: at most MAX_SYMBOL_SEARCHES at once in a process, beyond which
 * the search is refused at once, to be tried again in a few seconds (`symbolSearchBusy`). « Symboles identiques » has one
 * thread, which keeps its pages; its taps are ordered and bounded by identical-symbols-server.ts. A thread whose aborted
 * call does not answer within its grace is held by a step it cannot interrupt: it is stopped, and the next call starts another.
 *
 * A thread starts with its first call and stops after a while without one (its memory then returns to the system). One
 * that stops while calls wait (its memory exhausted, an error) fails them; the next call starts another. It gets no
 * secret: its environment holds only PATH and NODE_ENV, as the page readers' processes it starts.
 */

export const MAX_SYMBOL_SEARCHES = 2;
const SEARCH_IDLE_MS = 60_000;
/**
 * A search's call that still runs this long after its abort (the member left, or its deadline): reading a plan's structure
 * cannot be interrupted, so the search's thread is stopped, and the slot is free for the next search, which starts another.
 */
export const SEARCH_ABORT_GRACE_MS = 500;
/** « Symboles identiques » keeps its pages while its thread lives: as long as a failure is remembered (identical-symbols-pages.ts). */
const IDENTICAL_IDLE_MS = 5 * 60_000;
/**
 * « Symboles identiques »' grace: a page's index is built without a look at the abort (0.3 s measured, about twice under
 * load, identical-symbols-pages.ts), a plan's structure read in one block. Past it the thread is stopped, its pages with it.
 */
export const IDENTICAL_ABORT_GRACE_MS = 3_000;
const BUSY = "Le serveur termine une autre recherche de symboles. Relancez la recherche dans quelques secondes.";

/** A call failed because its thread was stopped (held past its grace): tried again, it runs in another thread. */
export class SymbolThreadStopped extends Error {
  constructor() {
    super("Le fil de calcul des symboles a été arrêté.");
  }
}

type Callbacks = Partial<Record<string, () => Promise<unknown>>>;
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; callbacks: Callbacks; unlisten: () => void };
export type ThreadHandle = ThreadPort & { terminate(): void; onExit(listener: (error: Error) => void): void };

function workerThread(): ThreadHandle {
  // Turbopack compiles the entry and its imports as a chunk of their own, traced with the route (Next 16.5).
  const worker = new Worker(new URL("./symbol-thread.ts", import.meta.url), {
    env: { PATH: process.env.PATH ?? "", NODE_ENV: process.env.NODE_ENV ?? "development" },
  });
  // A thread that waits for nothing never keeps the process alive.
  worker.unref();
  return {
    postMessage: (value) => worker.postMessage(value),
    on: (event, listener) => worker.on(event, listener),
    terminate: () => void worker.terminate(),
    onExit: (listener) => {
      worker.once("error", (error: Error) => listener(error));
      worker.once("exit", (code) => listener(new Error(`Le fil de calcul des symboles s’est arrêté (${code}).`)));
    },
  };
}

let makeThread: () => ThreadHandle = workerThread;
const threads = new Set<SymbolThread>();

/** For tests: the threads started from now on (null: worker threads again); the ones running are stopped. */
export function setSymbolThreadFactory(factory: (() => ThreadHandle) | null) {
  makeThread = factory ?? workerThread;
  for (const thread of threads) thread.terminate();
}

export class SymbolThread {
  private port: ThreadHandle | null = null;
  private readonly pending = new Map<number, Pending>();
  private calls = 0;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private started = 0;

  /**
   * `abortGraceMs`: a call still running this long after its abort stops the thread (its calls fail with
   * SymbolThreadStopped; the next one starts another).
   */
  constructor(private readonly idleMs: number, private readonly options: { abortGraceMs?: number } = {}) {
    threads.add(this);
  }

  /** Which run of the thread is current: a reader opened in an earlier run is gone with it. */
  get run() {
    return this.port ? this.started : null;
  }

  /**
   * One operation in the thread. `signal` aborts it there (its matchers stop, its page reads are killed); `callbacks`
   * answer what it asks back, such as the plan's bytes. Rejects if the thread stops before it answers.
   */
  call<Op extends SymbolThreadOperation>(op: Op, args: SymbolThreadArguments[Op],
    options: { signal?: AbortSignal; callbacks?: Callbacks } = {}): Promise<SymbolThreadResults[Op]> {
    const port = this.open();
    const id = ++this.calls;
    const abort = new Int32Array(new SharedArrayBuffer(4));
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    return new Promise((resolve, reject) => {
      const { signal } = options;
      const stopLater = () => {
        const grace = this.options.abortGraceMs;
        if (grace === undefined) return;
        setTimeout(() => {
          if (this.port === port && this.pending.has(id)) this.terminate();
        }, grace).unref?.();
      };
      const onAbort = () => {
        Atomics.store(abort, 0, 1);
        if (this.port === port) port.postMessage({ kind: "abort", id } satisfies ParentMessage);
        stopLater();
      };
      if (signal?.aborted) {
        Atomics.store(abort, 0, 1);
        stopLater();
      } else signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, callbacks: options.callbacks ?? {},
        unlisten: () => signal?.removeEventListener("abort", onAbort) });
      port.postMessage({ kind: "call", id, op, args, abort } satisfies ParentMessage);
    });
  }

  /** Stops the thread now: the calls waiting fail; the next call starts another thread. */
  terminate() {
    const port = this.port;
    this.port = null;
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.fail(new SymbolThreadStopped());
    port?.terminate();
  }

  private open() {
    if (this.port) return this.port;
    const port = makeThread();
    this.started++;
    port.on("message", (message) => this.receive(port, message as ThreadMessage));
    port.onExit((error) => {
      if (this.port !== port) return;
      this.port = null;
      this.fail(error);
    });
    this.port = port;
    return port;
  }

  private fail(error: Error) {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const call of pending) {
      call.unlisten();
      call.reject(error);
    }
  }

  private receive(port: ThreadHandle, message: ThreadMessage) {
    if (this.port !== port) return;
    const call = this.pending.get(message.id);
    if (!call) return;
    if (message.kind === "callback") {
      const callback = call.callbacks[message.name];
      void (callback ? callback() : Promise.reject(new Error(`Rappel inconnu : ${message.name}.`))).then(
        (value) => port.postMessage({ kind: "reply", cb: message.cb, ok: true, value } satisfies ParentMessage),
        (error: unknown) => port.postMessage({ kind: "reply", cb: message.cb, ok: false,
          error: error instanceof Error ? error.message : String(error) } satisfies ParentMessage));
      return;
    }
    this.pending.delete(message.id);
    call.unlisten();
    if (message.ok) call.resolve(message.value);
    else call.reject(new Error(message.error));
    if (!this.pending.size) {
      this.idle = setTimeout(() => { if (!this.pending.size) this.terminate(); }, this.idleMs);
      this.idle.unref?.();
    }
  }
}

/** The refusal of a search beyond MAX_SYMBOL_SEARCHES: it may pass in a few seconds. */
export function symbolSearchBusy() {
  return new ApiError({ status: 503, code: "SYMBOL_SEARCH_BUSY", message: BUSY });
}

const searchSlots: Array<{ thread: SymbolThread; taken: boolean }> = [];

/** A thread for one search across sheets, or null when MAX_SYMBOL_SEARCHES already run in this process. */
export function takeSymbolSearchThread() {
  let slot = searchSlots.find(({ taken }) => !taken);
  if (!slot && searchSlots.length < MAX_SYMBOL_SEARCHES) {
    slot = { thread: new SymbolThread(SEARCH_IDLE_MS, { abortGraceMs: SEARCH_ABORT_GRACE_MS }), taken: false };
    searchSlots.push(slot);
  }
  if (!slot) return null;
  const taken = slot;
  taken.taken = true;
  let released = false;
  return {
    thread: taken.thread,
    release() {
      if (released) return;
      released = true;
      taken.taken = false;
    },
  };
}

export const identicalSymbolsThread = new SymbolThread(IDENTICAL_IDLE_MS, { abortGraceMs: IDENTICAL_ABORT_GRACE_MS });

/**
 * The search across sheets' reader of one example, in `thread` (count-marks-symbol-reader-server.ts's makeSymbolReader):
 * null when the example is no symbol it can read. Close it when the search ends, before its thread is another search's:
 * the thread then lets go of the example's bytes. A reader whose thread stopped since is gone with it.
 */
export async function openSymbolReader(thread: SymbolThread, source: SymbolThreadArguments["reader.open"]["source"], example: Box,
  deadline: number, signal?: AbortSignal) {
  const session = randomUUID();
  if (!await thread.call("reader.open", { session, source, example, deadline: toInstant(deadline) }, { signal })) return null;
  const run = thread.run;
  return {
    search: (target: SymbolThreadArguments["reader.search"]["target"], exclusions: Box[]): Promise<SearchPageResult> =>
      thread.call("reader.search", { session, target, exclusions }, { signal }),
    close: () => thread.run !== null && thread.run === run
      ? thread.call("reader.close", { session }).then(() => undefined, () => undefined) : Promise.resolve(),
  };
}

export type { KeyedBytes };
