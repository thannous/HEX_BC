// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { markRouterEntry, writeRouterHistory } from "./router-history";

const TREE = "__PRIVATE_NEXTJS_INTERNALS_TREE";
type RouterState = { __NA?: boolean; [TREE]?: unknown } | null;

const HUB = "/dashboard/affaires/0b9f3c2e";
const hubTree = { tree: ["", { children: ["dashboard", { children: ["affaires"] }] }], renderedSearch: "?view=dossier" };
const purchasesTree = { tree: ["", { children: ["dashboard", { children: ["demandes-materiel"] }] }], renderedSearch: "" };

// What Next.js 16 does to the page's history writes (`copyNextJsInternalHistoryState` in
// next/dist/client/components/app-router.js): a state without the router's marker gets the marker and the tree of the
// current entry, when it has them; a state with the marker goes through untouched.
function installRouterPatch() {
  const push = window.history.pushState.bind(window.history);
  const replace = window.history.replaceState.bind(window.history);
  const copy = (data: RouterState) => {
    if (data?.__NA) return data;
    const current = window.history.state as RouterState;
    const copied: Record<string, unknown> = { ...(data ?? {}) };
    if (current?.__NA) copied.__NA = current.__NA;
    if (current?.[TREE]) copied[TREE] = current[TREE];
    return copied;
  };
  window.history.pushState = (data: RouterState, unused: string, url?: string | URL | null) => push(copy(data), unused, url);
  window.history.replaceState = (data: RouterState, unused: string, url?: string | URL | null) => replace(copy(data), unused, url);
  return () => {
    window.history.pushState = push;
    window.history.replaceState = replace;
  };
}

// The router's own write of the page it shows (its HistoryUpdater), after a navigation to `path`.
function routerShows(path: string, tree: unknown, mode: "push" | "replace") {
  const state = { __NA: true, [TREE]: tree };
  if (mode === "push") window.history.pushState(state, "", path);
  else window.history.replaceState(state, "", path);
}

/**
 * What the router does when the browser comes back to an entry while `shown` is on screen (`handlePopState` and the
 * restore reducer): an entry without its marker reloads the document, a null one is left to the page (what is on
 * screen stays), a marked one renders its tree, or the tree on screen when it has none.
 */
function traverse(go: number, shown: unknown) {
  return new Promise<{ reloads: true } | { renders: unknown }>((resolve) => {
    window.addEventListener("popstate", (event) => {
      const state = event.state as RouterState;
      if (state === null) resolve({ renders: shown });
      else if (state.__NA !== true) resolve({ reloads: true });
      else resolve({ renders: state[TREE] ?? shown });
    }, { once: true });
    window.history.go(go);
  });
}

async function nativeHashNavigation(hash: string) {
  // The browser gives the entry no state and the router does not hear of it.
  const settled = new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true }));
  window.location.hash = hash;
  await settled;
}

describe("the affaire hub's history writes", () => {
  let uninstall: () => void;
  beforeEach(() => {
    uninstall = installRouterPatch();
    routerShows(`${HUB}?view=dossier`, hubTree, "replace");
    markRouterEntry();
  });
  afterEach(() => uninstall());

  it("bring the hub back without a reload after a hash navigation the router never wrote", async () => {
    await nativeHashNavigation("brief");
    writeRouterHistory("push", `${HUB}?view=dossier`);
    // The next section, switched before the router caught up with the previous one.
    writeRouterHistory("push", `${HUB}?view=submission`);

    expect(await traverse(-1, hubTree)).toEqual({ renders: hubTree });
    expect(window.location.search).toBe("?view=dossier");
    expect(await traverse(-1, hubTree)).toEqual({ renders: hubTree });
    expect(window.location.hash).toBe("#brief");
  });

  it("bring the hub back from another page, down to the hash navigation's entry", async () => {
    await nativeHashNavigation("brief");
    writeRouterHistory("push", `${HUB}?view=estimate`);
    routerShows(`${HUB}/demandes-materiel`, purchasesTree, "push");

    expect(await traverse(-2, purchasesTree)).toEqual({ renders: hubTree });
    expect(window.location.pathname).toBe(HUB);
    expect(window.location.hash).toBe("#brief");
    expect(await traverse(1, hubTree)).toEqual({ renders: hubTree });
    expect(window.location.search).toBe("?view=estimate");
  });

  it("bring the hub back from another page after an anchor the page completed on its hashchange", async () => {
    await nativeHashNavigation("register");
    markRouterEntry();
    routerShows(`${HUB}/demandes-materiel`, purchasesTree, "push");

    expect(await traverse(-1, purchasesTree)).toEqual({ renders: hubTree });
    expect(window.location.hash).toBe("#register");
  });

  it("keep the route tree the router wrote, in the entry and in the one written from it", async () => {
    writeRouterHistory("push", `${HUB}?view=submission`);
    routerShows(`${HUB}/demandes-materiel`, purchasesTree, "push");
    expect(await traverse(-1, purchasesTree)).toEqual({ renders: hubTree });
    expect(await traverse(-1, hubTree)).toEqual({ renders: hubTree });
  });

  it("never give an entry of a page another page's tree", async () => {
    // An entry of another page the router has not written yet, set without its patch.
    History.prototype.replaceState.call(window.history, null, "", "/dashboard/autre-page");
    writeRouterHistory("push", "/dashboard/autre-page?onglet=2");
    routerShows(`${HUB}/demandes-materiel`, purchasesTree, "push");

    expect(await traverse(-1, purchasesTree)).toEqual({ reloads: true });
  });

  it("replace the address in place without adding an entry", async () => {
    await nativeHashNavigation("intake");
    const length = window.history.length;
    writeRouterHistory("replace", `${HUB}?view=dossier#brief`);
    expect(window.history.length).toBe(length);
    expect(window.location.hash).toBe("#brief");
    routerShows(`${HUB}/demandes-materiel`, purchasesTree, "push");
    expect(await traverse(-1, purchasesTree)).toEqual({ renders: hubTree });
  });
});
