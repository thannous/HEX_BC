import type { Browser } from "@e2e-dev/web/engine";

export const ARMY_DEFAULT_AGENT_MODEL = "gpt-6.1-terra";

export async function restrictAnonymousNavigation(browser: Browser, origin: string) {
  let blocked = false;
  await browser.route("**/*", async (route) => {
    const url = new URL(route.request.url);
    const method = route.request.method;
    if (url.hostname === "api.fontshare.com" && url.pathname === "/v2/css" && method === "GET") {
      await route.fulfill({ headers: { "content-type": "text/css" }, body: "" });
      return;
    }
    if (url.origin !== origin || !["GET", "HEAD", "OPTIONS"].includes(method)) {
      blocked = true;
      await route.abort();
      throw new Error("Anonymous pilot blocked an external or non-read HTTP request.");
    }
    await route.continue();
  });
  return () => {
    if (blocked) throw new Error("Anonymous pilot blocked an external or non-read HTTP request.");
  };
}
