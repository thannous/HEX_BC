import { parentPort } from "node:worker_threads";

import { serveCommercialPdf } from "./commercial-pdf-work";

// The PDF thread's entry (commercial-pdf-thread-server.ts starts it): Turbopack compiles it and what it imports as a chunk
// of its own, traced with the routes that start it.
if (parentPort) serveCommercialPdf(parentPort);
