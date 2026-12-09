import { parentPort } from "node:worker_threads";

import { serveSymbolWork } from "./symbol-thread-work";

// The symbol thread's entry (symbol-thread-server.ts starts it): Turbopack compiles it and what it imports as a chunk of
// its own, traced with the routes that start it.
if (parentPort) serveSymbolWork(parentPort);
