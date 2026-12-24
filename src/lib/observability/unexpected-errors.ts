import { ApiError } from "@/lib/http/api-error";
import { isDeliberateStop } from "@/lib/observability/database-failures";
import { detailsForLog, errorChain, safeCause } from "@/lib/observability/error-details";
import { isDatabaseError, keepAlive, normalizeReportedError } from "@/lib/observability/error-reporter";
import { reportRepeatedError } from "@/lib/observability/repeated-reports";

/**
 * An error a route or an action answers itself without having foreseen it (a TypeError): nothing reaches Next, so it is
 * reported here. The server's log always has its full detail. What is not reported:
 * - an ApiError is an answer somebody wrote, even when it crosses a route that knows other ones;
 * - an error of the database was judged by its client (`reportingFetch`): a failure has its report, a refusal needs none;
 * - the person left, or Next stopped the rendering.
 */
export function reportUnexpectedError(error: unknown, where: string): void {
  console.error(where, ...detailsForLog(error));
  if (error instanceof ApiError || errorChain(error).some(isDatabaseError) || isDeliberateStop(error)) return;
  const { name, message, stack } = normalizeReportedError(error);
  // The same message from another caller, or for another reason, is another failure.
  const key = [name, safeCause(error), where, ...applicationFrames(stack), message].join(" ");
  keepAlive(reportRepeatedError(key, { error, source: "unexpected", context: { where } }));
}

/**
 * Where the application was, « file:line:column » from the innermost call. All its frames, not the first alone: a
 * production bundle may put a library in the same file as our code, and its frame would come first for every caller.
 */
function applicationFrames(stack = ""): string[] {
  return stack.split("\n").filter((line) => /^\s+at /.test(line) && !/node_modules|node:|<anonymous>/.test(line))
    .map((line) => /([^/\\\s(]+:\d+:\d+)\)?$/.exec(line)?.[1] ?? "");
}
