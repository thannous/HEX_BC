"use client";

import { isLoopbackHostname } from "@/lib/ai/access/loopback";
import { getDevHttpsOrigins } from "@/lib/supabase/public-env";

export function currentPageUrl(): URL {
  return new URL(window.location.href);
}

/** Whether the page was opened on the local server’s loopback address. */
export function isLoopbackPage(url: URL = currentPageUrl()) {
  return isLoopbackHostname(url.hostname);
}

/**
 * Whether a key may be typed on this page (it travels to the server): on the
 * loopback address, or on an HTTPS proxy origin the launcher declared, where
 * it crosses the network under TLS. The server boundary applies the same rule.
 */
export function isKeyEntryPage(url: URL = currentPageUrl()) {
  return isLoopbackPage(url) || (url.protocol === "https:" && getDevHttpsOrigins().includes(url.origin));
}
