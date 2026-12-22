import { Worker } from "node:worker_threads";

import { setCommercialPdfThreadFactory, type CommercialPdfThread } from "./commercial-pdf-thread-server";
import type { CommercialPdfAnswer, CommercialPdfRequest } from "./commercial-pdf-work";

/**
 * The PDF thread's work run in the test's own process, over the same copied messages: the modules it imports are the
 * test's, its doubles included. They load with the first offer.
 */
export function inProcessPdfThread(): CommercialPdfThread {
  const requests: Array<(request: CommercialPdfRequest) => void> = [];
  const answers: Array<(answer: CommercialPdfAnswer) => void> = [];
  let served: Promise<void> | undefined;
  const serve = () => served ??= import("./commercial-pdf-work").then(({ serveCommercialPdf }) => serveCommercialPdf({
    postMessage: (answer) => { for (const listener of answers) listener(structuredClone(answer)); },
    on: (_event, listener) => requests.push(listener),
  }));
  return {
    postMessage(request) {
      const copy = structuredClone(request);
      void serve().then(() => { for (const listener of requests) listener(copy); });
    },
    onAnswer: (listener) => void answers.push(listener),
    onExit: () => undefined,
    terminate: () => undefined,
  };
}

/** A real worker thread running the TypeScript sources through tsx (Turbopack compiles the entry for the server). */
export function sourceWorkerThread(): CommercialPdfThread & { worker: Worker } {
  const worker = new Worker(new URL("./commercial-pdf-thread.ts", import.meta.url), {
    execArgv: ["--import", "tsx"],
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
  });
  worker.unref();
  return {
    worker,
    postMessage: (request) => worker.postMessage(request),
    onAnswer: (listener) => worker.on("message", listener),
    onExit: (listener) => {
      worker.once("error", listener);
      worker.once("exit", (code) => listener(new Error(`exit ${code}`)));
    },
    terminate: () => void worker.terminate(),
  };
}

/** The PDF of the module under test laid out in this process (false: in worker threads again). */
export function layOutPdfInProcess(enabled = true) {
  setCommercialPdfThreadFactory(enabled ? inProcessPdfThread : null);
}
