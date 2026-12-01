import "server-only";

import os from "node:os";
import path from "node:path";

import { entry, isLocalDevStackHost, localDevStackDirectory, readDevLogins, readOwner } from "@/test/local-dev-supabase-owner";

const loopbackHost = /^(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}$/i;

export function localAccountsEnabled() {
  return process.env.NODE_ENV === "development" &&
    process.env.MERGEONE_DEV_SUPABASE_TARGET === "local" &&
    process.env.MERGEONE_DEV_QUICK_LOGIN === "1";
}

export function localLoginHost(request: Pick<Headers, "get">) {
  const host = request.get("host");
  const forwardedHost = request.get("x-forwarded-host");
  return host && loopbackHost.test(host) && (!forwardedHost || forwardedHost === host) ? host : null;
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
