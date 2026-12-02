import "server-only";

import { headers } from "next/headers";

import { getDevHttpsOrigins } from "@/lib/supabase/public-env";

const signedStoragePath = /^\/storage\/v1\/(?:object\/(?:upload\/)?sign|render\/image\/sign)\//;

/** Present signed links on the browser's HTTPS origin while Storage stays on loopback. */
export async function browserStorageUrl(url: string): Promise<string>;
export async function browserStorageUrl(url: string | null): Promise<string | null>;
export async function browserStorageUrl(url: string | null) {
  if (!url || !getDevHttpsOrigins().length) return url;

  const signedUrl = URL.parse(url);
  if (!signedUrl || signedUrl.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !signedStoragePath.test(signedUrl.pathname)) return url;

  // Background operations can generate signed links outside an HTTP request.
  let request;
  try {
    request = await headers();
  } catch {
    return url;
  }
  const host = request.get("host");
  if (!host || request.get("x-forwarded-host") !== host ||
    request.get("x-forwarded-proto") !== "https") return url;

  const origin = `https://${host}`;
  if (!getDevHttpsOrigins().includes(origin)) return url;
  return `${origin}${signedUrl.pathname}${signedUrl.search}${signedUrl.hash}`;
}
