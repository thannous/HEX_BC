import "server-only";

import type { IdenticalSymbolsRequest } from "./identical-symbols-contracts";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { makeSymbolReader, type SearchPageResult, type SymbolPageSource, type SymbolReadStop } from "./count-marks-symbol-reader-server";
import { identicalSymbolPages } from "./identical-symbols-pages";
import { fromInstant, type ParentMessage, type ThreadCall, type ThreadPort } from "./symbol-thread-protocol";
import { boundedVectorDocument } from "./vectors/bounded-document";
import type { Box } from "./vectors/geometry";

/**
 * What the symbol thread computes (symbol-thread.ts runs it in a worker thread; the tests, in their own process): the
 * pages' frames, the search across sheets' reader (count-marks-symbol-reader-server.ts) and « Symboles identiques »
 * (identical-symbols-pages.ts). Reading a PDF's structure, decoding a page's picture and matching a symbol hold the thread
 * for up to seconds; here, the server's process keeps answering its other requests meanwhile.
 *
 * A call's abort reaches its work twice: a flag in shared memory, read inside the matchers' loops, and a message that
 * stops the page's extraction or render under way.
 */

type Stop = SymbolReadStop & { ask: (name: string) => Promise<unknown> };
type Reader = NonNullable<Awaited<ReturnType<typeof makeSymbolReader>>>;
type Frame = Omit<SymbolPageSource, "bytes">;
/** A plan's bytes and a key naming them in a search: the same key is the same bytes, handed once to the reader. */
export type KeyedBytes = { bytes: Uint8Array; key: string };

export type SymbolThreadArguments = {
  frames: { bytes: Uint8Array; pages: number[]; omitUnreadable?: boolean };
  "reader.open": { session: string; source: KeyedBytes & Frame & { multiplePages?: boolean }; example: Box; deadline: number };
  "reader.search": { session: string; target: KeyedBytes & Frame & { answerId: string; itemId: string; fileId: string; revision: string };
    exclusions: Box[] };
  "reader.close": { session: string };
  "identical.find": { key: string; request: IdenticalSymbolsRequest; page: number; deadline: number };
};
export type SymbolThreadResults = {
  frames: Awaited<ReturnType<typeof countMarkPageFrames>>;
  "reader.open": boolean;
  "reader.search": SearchPageResult;
  "reader.close": null;
  "identical.find": Awaited<ReturnType<ReturnType<typeof identicalSymbolPages>["find"]>>;
};
export type SymbolThreadOperation = keyof SymbolThreadArguments;

function symbolOperations() {
  // A reader keeps the example's bytes only, by their key: every other plan's bytes are the shared buffer its call brings,
  // let go once its page is read (twelve plans of 50 MiB were kept until the search ended).
  type Session = { search: Reader; key: string; bytes: Uint8Array; document?: ReturnType<typeof boundedVectorDocument> };
  const readers = new Map<string, Session>();
  const identical = identicalSymbolPages();
  const operations: { [Op in SymbolThreadOperation]: (args: SymbolThreadArguments[Op], stop: Stop) => Promise<SymbolThreadResults[Op]> } = {
    frames: ({ bytes, pages, omitUnreadable }) => countMarkPageFrames(bytes, pages, { omitUnreadable }),
    async "reader.open"({ session, source, example, deadline }, stop) {
      const { bytes, key, page, geometry } = source;
      const document = source.multiplePages ? boundedVectorDocument(bytes, 4) : undefined;
      let kept = false;
      try {
        const search = await makeSymbolReader({ bytes, page, geometry }, example, fromInstant(deadline), stop, document?.extract);
        if (!search || stop.aborted()) return false;
        readers.set(session, { search, key, bytes, document });
        kept = true;
        return true;
      } finally {
        if (!kept) await document?.close();
      }
    },
    async "reader.search"({ session, target, exclusions }, stop) {
      const reader = readers.get(session);
      if (!reader) throw new Error("Recherche de symboles inconnue du fil de calcul.");
      // The reader knows a page of the example's own bytes by their identity: the example's key is its one array.
      const { key, ...page } = target;
      return reader.search({ ...page, bytes: key === reader.key ? reader.bytes : target.bytes }, exclusions, stop);
    },
    async "reader.close"({ session }) {
      const reader = readers.get(session);
      readers.delete(session);
      await reader?.document?.close();
      return null;
    },
    "identical.find": ({ key, request, page, deadline }, { signal, ask }) =>
      identical.find(key, request, page, fromInstant(deadline), signal, async () => (await ask("bytes")) as Uint8Array | null),
  };
  return operations;
}

/** Serves the calls arriving on `port` until the thread ends; one state (readers, pages kept) per port. */
export function serveSymbolWork(port: ThreadPort) {
  const operations = symbolOperations();
  const running = new Map<number, AbortController>();
  const asked = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  let asks = 0;

  async function run({ id, op, args, abort }: ThreadCall) {
    const controller = new AbortController();
    running.set(id, controller);
    const aborted = () => {
      if (!controller.signal.aborted && Atomics.load(abort, 0) === 1) controller.abort();
      return controller.signal.aborted;
    };
    aborted();
    const ask = (name: string) => new Promise<unknown>((resolve, reject) => {
      const cb = ++asks;
      asked.set(cb, { resolve, reject });
      port.postMessage({ kind: "callback", id, cb, name });
    });
    try {
      if (!Object.hasOwn(operations, op)) throw new Error(`Opération inconnue du fil de calcul : ${op}.`);
      const operation = operations[op as SymbolThreadOperation] as (args: unknown, stop: Stop) => Promise<unknown>;
      const value = await operation(args, { signal: controller.signal, aborted, ask });
      port.postMessage({ kind: "result", id, ok: true, value });
    } catch (error) {
      port.postMessage({ kind: "result", id, ok: false, error: error instanceof Error ? error.message : String(error) });
    } finally {
      running.delete(id);
    }
  }

  port.on("message", (value) => {
    const message = value as ParentMessage;
    if (message.kind === "call") void run(message);
    else if (message.kind === "abort") running.get(message.id)?.abort();
    else if (message.kind === "reply") {
      const pending = asked.get(message.cb);
      asked.delete(message.cb);
      if (message.ok) pending?.resolve(message.value);
      else pending?.reject(new Error(message.error));
    }
  });
}
