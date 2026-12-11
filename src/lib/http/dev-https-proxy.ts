import "server-only";

import { isLocalRuntime } from "@/lib/local-runtime";

/**
 * The declared HTTPS proxy origin a request to MergeOne local arrived for, or null.
 * Behind the proxy of docs/testing/development-https.md, Next sees the device's
 * name in both Host and X-Forwarded-Host and X-Forwarded-Proto https. These
 * headers prove nothing on their own: Next fills them only when they are
 * absent, so a request sent straight to Next with all of them forged matches.
 * What holds is that a proxied launch keeps Next on loopback (the launcher
 * refuses another hostname), and that for a browser the caller's exact Origin
 * comparison is the proof: a browser sends `Origin: https://<name>` only from a
 * page it loaded over HTTPS. Only MergeOne local (isLocalRuntime) started by a
 * launcher that validated the local stack (MERGEONE_DEV_SUPABASE_TARGET=local)
 * has declared origins. The candidate is always an https origin built from
 * Host: an entry of another shape never matches.
 */
export function declaredProxyOrigin(request: Pick<Headers, "get">, declared: readonly string[]) {
  if (!isLocalRuntime() || process.env.MERGEONE_DEV_SUPABASE_TARGET !== "local") return null;
  const host = request.get("host");
  if (!host || request.get("x-forwarded-host") !== host || request.get("x-forwarded-proto") !== "https") return null;
  const origin = `https://${host}`;
  return declared.includes(origin) ? origin : null;
}
