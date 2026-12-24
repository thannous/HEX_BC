import { ApiError } from "@/lib/http/api-error";
import { isDatabaseError, keepAlive } from "@/lib/observability/error-reporter";
import { isDeliberateStop } from "@/lib/observability/database-failures";
import { reportRepeatedError } from "@/lib/observability/repeated-reports";

/**
 * An error a route or an action answers itself without having foreseen it (a TypeError): nothing reaches Next, so it is
 * reported here. What is not reported stays in the server's log:
 * - an ApiError is an answer somebody wrote, even when it crosses a route that knows other ones;
 * - an error of the database was judged by its client (`reportingFetch`): a failure has its report, a refusal needs none;
 * - the person left, or Next stopped the rendering.
 */
export function reportUnexpectedError(error: unknown, where: string): void {
  const cause = error instanceof Error ? error.cause : undefined;
  if (error instanceof ApiError || isDatabaseError(error) || isDatabaseError(cause) || isDeliberateStop(error)) {
    console.error(where, error);
    return;
  }
  const { name, message, stack } = error instanceof Error ? error : { name: "", message: String(error), stack: "" };
  const thrownAt = stack?.split("\n").find((line) => /^\s+at /.test(line)) ?? "";
  keepAlive(reportRepeatedError(`${name} ${thrownAt} ${message}`, { error, source: "unexpected", context: { where } }));
}
