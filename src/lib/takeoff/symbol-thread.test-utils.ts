import { Worker } from "node:worker_threads";

import { joinedPorts } from "./symbol-thread-protocol";
import { setSymbolThreadFactory, type ThreadHandle } from "./symbol-thread-server";
import { serveSymbolWork } from "./symbol-thread-work";

/**
 * The symbol thread's work run in the test's own process, over the same messages (each copied, delivered on a later turn):
 * the modules it imports are the test's, its doubles included.
 */
export function inProcessSymbolThread(): ThreadHandle {
  const [parent, thread] = joinedPorts();
  serveSymbolWork(thread);
  return { ...parent, terminate: () => undefined, onExit: () => undefined };
}

/**
 * A real worker thread running the TypeScript sources through tsx, as the tests and benches load them (Turbopack compiles
 * the entry for the server): the work's results and the server process's event loop are measured across a real thread.
 */
export function sourceWorkerThread(): ThreadHandle {
  const worker = new Worker(new URL("./symbol-thread.ts", import.meta.url), {
    execArgv: ["--conditions=react-server", "--import", "tsx"],
    env: { PATH: process.env.PATH ?? "", NODE_ENV: "test" },
  });
  worker.unref();
  return {
    postMessage: (value) => worker.postMessage(value),
    on: (event, listener) => worker.on(event, listener),
    terminate: () => void worker.terminate(),
    onExit: (listener) => {
      worker.once("error", (error: Error) => listener(error));
      worker.once("exit", (code) => listener(new Error(`Le fil de calcul s’est arrêté (${code}).`)));
    },
  };
}

/** The symbol threads of the module under test computed in this process (null: worker threads again). */
export function computeSymbolsInProcess(enabled = true) {
  setSymbolThreadFactory(enabled ? inProcessSymbolThread : null);
}
