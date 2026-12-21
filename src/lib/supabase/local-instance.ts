import "server-only";

import { createHash } from "node:crypto";
import { isLocalRuntime } from "@/lib/local-runtime";

// Only the application server supplies this routing hint. A request Host header, the
// PID and the build revision can all change without changing the owner of the queue.
export function localInstanceHeaders(): Record<string, string> {
  if (!isLocalRuntime()) return {};
  const port = process.env.PORT || "3000";
  const instance = createHash("sha256").update(JSON.stringify([process.cwd(), port])).digest("hex");
  return { "x-mergeone-instance": instance };
}
