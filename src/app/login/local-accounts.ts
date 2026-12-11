import "server-only";

import os from "node:os";
import path from "node:path";

import { declaredProxyOrigin } from "@/lib/http/dev-https-proxy";
import { isLocalRuntime } from "@/lib/local-runtime";
import { entry, isLocalDevStackHost, localDevStackDirectory, readDevLogins, readOwner } from "@/test/local-dev-supabase-owner";

const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/i;

/** Proxy origins on which the launcher opted the test-account buttons in. */
function quickLoginProxyOrigins() {
  return (process.env.MERGEONE_DEV_QUICK_LOGIN_ORIGINS ?? "").split(",").filter(Boolean);
}

export function localAccountsEnabled() {
  return isLocalRuntime() &&
    process.env.MERGEONE_DEV_SUPABASE_TARGET === "local" &&
    (process.env.MERGEONE_DEV_QUICK_LOGIN === "1" || quickLoginProxyOrigins().length > 0);
}

/**
 * The origin on which this request may sign in to a test account, or null.
 * Loopback: the browser reached Next directly (Next fills X-Forwarded-Host with
 * Host). Proxied: an opted-in HTTPS proxy forwarded the request for its own
 * name (declaredProxyOrigin). Loopback stays open whether or not a proxy origin is opted in.
 */
export function localLoginOrigin(request: Pick<Headers, "get">) {
  if (!localAccountsEnabled()) return null;
  const host = request.get("host");
  const forwardedHost = request.get("x-forwarded-host");
  const forwardedProto = request.get("x-forwarded-proto");
  if (!host) return null;
  // A loopback Host forwarded over HTTPS comes from a proxy that rewrote Host, not from this machine.
  if (process.env.MERGEONE_DEV_QUICK_LOGIN === "1" && loopbackHost.test(host) &&
    (!forwardedHost || forwardedHost === host) && (!forwardedProto || forwardedProto === "http")) {
    return `http://${host}`;
  }
  return declaredProxyOrigin(request, quickLoginProxyOrigins());
}

export function readLocalAccounts() {
  try {
    const home = os.homedir();
    const active = path.join(localDevStackDirectory(home), "active");
    const owner = readOwner(path.join(active, "owner.json"));
    const backend = URL.parse(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
    if (!owner.registryId || !backend || backend.protocol !== "http:" ||
      !loopbackHost.test(backend.host) || Number(backend.port) !== owner.ports[54321] ||
      !isLocalDevStackHost(path.join(active, owner.projectId), owner.registryId, home) ||
      !entry(path.join(active, "profiles-ready"))?.isFile()) return null;

    const { email, password, profiles } = readDevLogins(path.join(active, "login.json"));
    if (!profiles) return null;
    const { engineer, director, viewer } = profiles;
    return { admin: { email, password }, engineer, director, viewer };
  } catch {
    return null;
  }
}
