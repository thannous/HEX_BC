// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeRouterHistory } from "./router-history";

type RouterState = { __NA?: boolean; __PRIVATE_NEXTJS_INTERNALS_TREE?: unknown } | null;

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
    if (current?.__PRIVATE_NEXTJS_INTERNALS_TREE) copied.__PRIVATE_NEXTJS_INTERNALS_TREE = current.__PRIVATE_NEXTJS_INTERNALS_TREE;
    return copied;
  };
  window.history.pushState = (data: RouterState, unused: string, url?: string | URL | null) => push(copy(data), unused, url);
  window.history.replaceState = (data: RouterState, unused: string, url?: string | URL | null) => replace(copy(data), unused, url);
  return () => {
    window.history.pushState = push;
    window.history.replaceState = replace;
  };
}

// Back as the router meets it: the entry's state, which it restores when it carries the marker and reloads the
// document for otherwise (`handlePopState`). A null state is left to the page.
function back() {
  return new Promise<RouterState>((resolve) => {
    window.addEventListener("popstate", (event) => resolve(event.state as RouterState), { once: true });
    window.history.back();
  });
}

const reloadsOnBack = (state: RouterState) => state !== null && state.__NA !== true;

describe("the affaire hub's history writes", () => {
  let uninstall: () => void;
  beforeEach(() => {
    window.history.replaceState(null, "", "/dashboard/affaires/0b9f3c2e?view=dossier");
    uninstall = installRouterPatch();
  });
  afterEach(() => uninstall());

  it("leave no entry that Back reloads after a hash navigation the router never wrote", async () => {
    // The entry a native hash link leaves: the browser gives it no state, the router does not hear of it.
    const settled = new Promise((resolve) => window.addEventListener("hashchange", resolve, { once: true }));
    window.location.hash = "brief";
    await settled;
    writeRouterHistory("push", "/dashboard/affaires/0b9f3c2e?view=dossier");
    // The next section, switched before the router caught up with the previous one.
    writeRouterHistory("push", "/dashboard/affaires/0b9f3c2e?view=submission");

    const dossier = await back();
    expect(window.location.search).toBe("?view=dossier");
    expect(reloadsOnBack(dossier)).toBe(false);
    const brief = await back();
    expect(window.location.hash).toBe("#brief");
    expect(reloadsOnBack(brief)).toBe(false);
  });

  it("keep the route tree the router wrote, in the entry and in the one written from it", async () => {
    const tree = { tree: ["", {}], renderedSearch: "?view=dossier" };
    window.history.replaceState({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: tree }, "", window.location.href);
    writeRouterHistory("push", "/dashboard/affaires/0b9f3c2e?view=submission");
    expect(window.history.state).toEqual({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: tree });

    expect(await back()).toEqual({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: tree });
  });

  it("replace the address in place without adding an entry", () => {
    const length = window.history.length;
    writeRouterHistory("replace", "/dashboard/affaires/0b9f3c2e?view=dossier#brief");
    expect(window.history.length).toBe(length);
    expect(window.location.hash).toBe("#brief");
    expect(reloadsOnBack(window.history.state as RouterState)).toBe(false);
  });
});
