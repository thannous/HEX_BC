/**
 * Writes an address a page changes on its own (a section, a document's deep link) into the browser's history so that
 * Next.js's router can bring every entry back with Back and Forward.
 *
 * Next.js patches `history.pushState` and `replaceState`: the call copies the router's marker (`__NA`) and route tree
 * from the current entry, then the router catches up with the new address. An entry the router never wrote carries no
 * marker, so the copy carries none either: a native hash navigation (an `<a href="#…">`, a typed or opened `#…` on the
 * same page) leaves such an entry, and so does every write made from it before the router's catch-up lands, which can
 * wait on a request to the server. Back onto an entry without the marker makes the router reload the document
 * (`handlePopState` in `next/dist/client/components/app-router.js`), and the page loses its focus and what is open.
 *
 * The current entry is completed first (`markRouterEntry`) with the marker and the route tree the router last wrote for
 * this page: Back onto it, or onto an entry written from it, restores this page, even from another page of the
 * application (the router's restore reducer renders the entry's tree, and the tree on screen only when the entry has
 * none). Without a known tree for this page the entry is left as it is.
 */
export function writeRouterHistory(mode: "push" | "replace", url: string | URL) {
  markRouterEntry();
  if (mode === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

/**
 * Completes the current entry when the router has not written it, as an entry of this page; remembers its tree when
 * the router has. A page that writes with `writeRouterHistory` calls it once it is shown (after the router's write),
 * when its address changes, and on its own `hashchange` and `popstate`: an anchor followed to another page then comes
 * back to this page, not to the page on screen.
 */
export function markRouterEntry() {
  const state: unknown = window.history.state;
  if (hasRouterTree(state)) {
    lastRouterEntry = { path: window.location.pathname, tree: state[TREE] };
    return;
  }
  const tree = lastRouterEntry?.path === window.location.pathname ? lastRouterEntry.tree : undefined;
  if (tree === undefined) return;
  // A state that carries the marker goes through Next's patch as it is, without a catch-up of the router.
  window.history.replaceState({ ...(isRecord(state) ? state : {}), __NA: true, [TREE]: tree }, "", window.location.href);
}

const TREE = "__PRIVATE_NEXTJS_INTERNALS_TREE";
let lastRouterEntry: { path: string; tree: unknown } | null = null;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasRouterTree(state: unknown): state is Record<string, unknown> {
  return isRecord(state) && state.__NA === true && state[TREE] != null;
}
