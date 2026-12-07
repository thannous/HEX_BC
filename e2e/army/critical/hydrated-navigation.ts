import { test, type Browser } from "@e2e-dev/web";
import type { App } from "e2e";

/**
 * The Army harness's navigations wait for hydration (docs/testing/tester-army-ci.md, « Hydratation après une
 * navigation »). A document load shows the server HTML before React handles it, and `next dev` hydrates only after
 * the `load` event a navigation returns on: a tap, a fill, a `selectOption` or a `setInputFiles` made meanwhile is
 * lost (V3X05, INT01, TKR03 and the pilotage drawer's journeys in December 2026). Every test of `hydratingTest`, and
 * of `armyTest` and `nativeTest` built on it, gets an `app` and a `browser` whose full-page navigations (`app.open`,
 * `app.back`, `app.restart`, `browser.goto`, `reload`, `back`, `forward`, `waitForPopup`) return once the page is
 * hydrated. A click on an in-app link is a client-side navigation: nothing is hydrated again, nothing waits.
 *
 * The page is hydrated when React has hydrated the document's root, no streamed segment waits hidden for a pending
 * boundary (an orphan segment of a not-found, redirected or failed subtree is never revealed) and every
 * control the server rendered (present when the HTML finished parsing, recorded by an init script) carries React's
 * props, except static HTML React inserted (`dangerouslySetInnerHTML`). A control a library adds later (pdf.js,
 * an editor) is not the server's and is not waited for. Not waited for either: a document of another host, a
 * non-HTML document (PDF, JSON, image) and a page without Next.js's data. A Next.js page still not hydrated after
 * 30 s fails the step with its URL and what it still lacks.
 *
 * `withoutHydrationWait(app)` and `withoutHydrationWait(browser)` navigate without the wait, for a journey that
 * acts before hydration on purpose.
 */

const HYDRATION_TIMEOUT_MS = 30_000;
/** One page evaluation polls at most this long, under the 30 s action timeout of `browser.evaluate`. */
const EVALUATION_BUDGET_MS = 10_000;
const RECORDED = "__armyServerControls";

type Navigating = Record<string, (...args: never[]) => Promise<unknown>>;
const originals = new WeakMap<object, Navigating>();
const recorders = new WeakSet<Browser>();

/** Runs before the page's own scripts in every document: keeps the controls present when the HTML is parsed. */
function recordServerControls(key: string) {
  const controls = "a[href], button, input:not([type='hidden']), select, textarea, summary, [tabindex], [contenteditable]";
  document.addEventListener("DOMContentLoaded", () => {
    Object.defineProperty(window, key, { configurable: true, value: Array.from(document.querySelectorAll(controls)) });
  }, { once: true });
}

type HydrationState = {
  url: string;
  status: "hydrated" | "skipped" | "pending";
  reason?: string;
  rootHydrated?: boolean;
  pendingBoundaries?: number;
  hiddenSegments?: number;
  serverOnlyControls?: number;
  examples?: string[];
};

/** In the page: polls until the document is hydrated, is not one to wait for, or `budgetMs` has passed. */
async function settleHydration(input: { key: string; budgetMs: number }): Promise<HydrationState> {
  const controls = "a[href], button, input:not([type='hidden']), select, textarea, summary, [tabindex], [contenteditable]";
  const tagged = (node: object, prefix: string) => Object.keys(node).some((name) => name.startsWith(prefix));
  const props = (node: object) => {
    const name = Object.keys(node).find((key) => key.startsWith("__reactProps$"));
    return name ? (node as Record<string, unknown>)[name] as Record<string, unknown> | undefined : undefined;
  };
  // Inside HTML React inserted as a string: React never hydrates it.
  const staticHtml = (control: Element) => {
    for (let parent = control.parentElement; parent; parent = parent.parentElement) {
      const own = props(parent);
      if (own) return own.dangerouslySetInnerHTML != null;
    }
    return false;
  };
  const read = (): HydrationState => {
    const url = `${location.origin}${location.pathname}`;
    if (!["localhost", "127.0.0.1", "[::1]"].includes(location.hostname)) return { url, status: "skipped", reason: `host ${location.hostname}` };
    if (document.contentType !== "text/html") return { url, status: "skipped", reason: `a ${document.contentType} document` };
    const page = window as unknown as Record<string, unknown>;
    const pagesRouter = document.getElementById("__NEXT_DATA__");
    if (!Array.isArray(page.__next_f) && !pagesRouter) return { url, status: "skipped", reason: "not a Next.js page" };
    if (document.readyState === "loading") return { url, status: "pending", reason: "the HTML is still parsing" };
    const root = pagesRouter ? document.getElementById("__next") : document.body;
    const rootHydrated = root !== null && tagged(root, pagesRouter ? "__reactContainer$" : "__reactFiber$");
    // A streamed segment waits hidden until React reveals it into its pending boundary (`<!--$?-->`, `<!--$~-->` once
    // queued for the reveal). With no boundary left pending, a hidden segment is an orphan nothing will reveal: the
    // segment of a subtree that notFound(), a redirect or an error boundary replaced.
    const walker = document.createTreeWalker(document, NodeFilter.SHOW_COMMENT);
    let pendingBoundaries = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const data = (node as Comment).data;
      if ((data === "$?" || data === "$~") && !node.parentElement?.closest("div[hidden][id^='S:']")) pendingBoundaries += 1;
    }
    const hiddenSegments = pendingBoundaries ? document.querySelectorAll("div[hidden][id^='S:']").length : 0;
    const recorded = page[input.key];
    const candidates = Array.isArray(recorded) ? recorded as Element[] : Array.from(document.querySelectorAll(controls));
    const waiting = candidates.filter((control) => control.isConnected && !control.closest("[hidden]") &&
      !tagged(control, "__reactProps$") && !staticHtml(control));
    const state = {
      url, rootHydrated, pendingBoundaries, hiddenSegments, serverOnlyControls: waiting.length,
      examples: waiting.slice(0, 3).map((control) =>
        `${control.tagName.toLowerCase()} ${(control.getAttribute("aria-label") ?? control.textContent ?? "").trim().slice(0, 40)}`),
    };
    return { ...state, status: rootHydrated && hiddenSegments === 0 && waiting.length === 0 ? "hydrated" : "pending" };
  };
  const started = performance.now();
  for (;;) {
    const state = read();
    if (state.status !== "pending" || performance.now() - started >= input.budgetMs) return state;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Waits until the active page is hydrated or is not a page to wait for; `api` names the navigation in the error. */
export async function waitForNavigationHydration(browser: Browser, api: string) {
  const deadline = Date.now() + HYDRATION_TIMEOUT_MS;
  let state: HydrationState | undefined;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      state = await browser.evaluate(settleHydration, { key: RECORDED, budgetMs: Math.min(EVALUATION_BUDGET_MS, deadline - Date.now()) });
      if (state.status !== "pending") return state;
    } catch (error) {
      // A redirect or a reload destroys the evaluated document: read the next one.
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw new Error(`${state?.url ?? "The page"} did not hydrate within ${HYDRATION_TIMEOUT_MS / 1000} s after ${api}: ` +
    `${JSON.stringify(state ?? null)}. A journey that acts before hydration on purpose navigates through withoutHydrationWait().`,
  { cause: lastError });
}

function wrap(target: object, names: readonly string[], prefix: string, before: () => Promise<void>, after: (api: string) => Promise<unknown>) {
  if (originals.has(target)) return;
  const fixture = target as Navigating;
  const kept: Navigating = {};
  for (const name of names) {
    const original = fixture[name];
    if (typeof original !== "function") continue;
    kept[name] = original;
    Object.defineProperty(target, name, {
      configurable: true, enumerable: true,
      value: async (...args: never[]) => {
        await before();
        const result = await original(...args);
        await after(`${prefix}.${name}`);
        return result;
      },
    });
  }
  originals.set(target, kept);
}

/** Records the server's controls in every document of the attempt, once, before its first waited navigation. */
async function recordOnce(browser: Browser) {
  if (recorders.has(browser)) return;
  recorders.add(browser);
  await browser.addInitScript(recordServerControls, RECORDED);
}

function installOnBrowser(browser: Browser) {
  wrap(browser, ["goto", "reload", "back", "forward", "waitForPopup"], "browser", () => recordOnce(browser),
    (api) => waitForNavigationHydration(browser, api));
}

function installOnApp(app: App, browser: Browser) {
  wrap(app, ["open", "back", "restart"], "app", () => recordOnce(browser), (api) => waitForNavigationHydration(browser, api));
}

/**
 * The fixture with its navigations as the SDK gives them, without the hydration wait: for the rare journey that acts
 * before hydration on purpose. The other members are the fixture's own.
 */
export function withoutHydrationWait<T extends object>(fixture: T): T {
  const kept = originals.get(fixture);
  if (!kept) return fixture;
  return Object.create(fixture, Object.fromEntries(Object.entries(kept).map(([name, value]) => [name, { value }]))) as T;
}

/** `test` of `@e2e-dev/web` whose `app` and `browser` wait for hydration after each full-page navigation. */
export const hydratingTest = test.extend({
  browser: async ({ browser }, provide) => {
    installOnBrowser(browser);
    await provide(browser);
  },
  app: async ({ app, browser }, provide) => {
    installOnBrowser(browser);
    installOnApp(app, browser);
    await provide(app);
  },
});
