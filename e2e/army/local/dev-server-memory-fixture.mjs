// Loaded with --import by every Node process of a journey's development server (issue #742). Only the server itself,
// Next's start-server child, samples its memory: every 2 s one JSON line of MiB to ARMY_DEV_SERVER_MEMORY_LOG,
// split into the V8 heap, the memory V8 tracks outside it (Buffers and other ArrayBuffers) and the rest of the
// resident set (native code, allocator, compiler). Numbers only.
import { appendFileSync } from "node:fs";

const log = process.env.ARMY_DEV_SERVER_MEMORY_LOG;
if (log && process.argv[1]?.endsWith("start-server.js")) {
  const mib = (bytes) => Math.round(bytes / 1048576);
  const timer = setInterval(() => {
    const { rss, heapTotal, heapUsed, external, arrayBuffers } = process.memoryUsage();
    try {
      appendFileSync(log, `${JSON.stringify({ at: Date.now(), rss: mib(rss), heapTotal: mib(heapTotal), heapUsed: mib(heapUsed),
        external: mib(external), arrayBuffers: mib(arrayBuffers) })}\n`);
    } catch {
      clearInterval(timer);
    }
  }, 2000);
  timer.unref();
}
