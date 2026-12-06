import "server-only";

/**
 * The declared HTTPS proxy origin a development request really arrived for, or
 * null. Behind the proxy of docs/testing/development-https.md, Next sees the
 * device's name in both Host and X-Forwarded-Host and X-Forwarded-Proto https;
 * Next fills these headers only when they are absent, so a request made
 * straight to Next carries X-Forwarded-Proto http. The candidate is always an
 * https origin built from Host: an entry of another shape never matches. The
 * caller still compares the request's Origin header with the result.
 */
export function declaredProxyOrigin(request: Pick<Headers, "get">, declared: readonly string[]) {
  const host = request.get("host");
  if (!host || request.get("x-forwarded-host") !== host || request.get("x-forwarded-proto") !== "https") return null;
  const origin = `https://${host}`;
  return declared.includes(origin) ? origin : null;
}
