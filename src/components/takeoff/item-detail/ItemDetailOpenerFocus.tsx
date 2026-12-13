"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

import { itemTableAddressParams, readItemTableAddress, withItemTableParams } from "@/lib/takeoff/item-table-query";
import { withoutTakeoffItemDetail } from "@/lib/takeoff/review-href";

/**
 * Remember which control opened the reading, for this address, member and affaire. On return, the table can restore
 * that control after its lines load, even if its address still names another line from a previous return.
 */

const PREFIX = "poste";
const key = (projectId: string, viewerKey: string) => `metre-detail-ouvreur:${viewerKey}:${projectId}`;
/** A table's address compared without the detail's parameters and in a stable order. */
const tableKey = (query: string | URLSearchParams) => {
  const params = [...withoutTakeoffItemDetail(query).entries()].sort(([left, a], [right, b]) =>
    left === right ? a.localeCompare(b) : left.localeCompare(right));
  return new URLSearchParams(params).toString();
};

type ItemOpener = { itemId: string; control: "detail" | "label" };

export function rememberItemDetailOpener(projectId: string, viewerKey: string, query: string | URLSearchParams, itemId: string,
  control: ItemOpener["control"] = "detail") {
  try {
    window.sessionStorage.setItem(key(projectId, viewerKey), JSON.stringify({ table: tableKey(query), itemId, control }));
  } catch {
    // A tab without storage gives the keyboard back as the address says.
  }
}

export function forgetItemDetailOpener(projectId: string, viewerKey: string) {
  try {
    window.sessionStorage.removeItem(key(projectId, viewerKey));
  } catch {
    // Nothing kept.
  }
}

export function readItemDetailOpener(projectId: string, viewerKey: string, query: string | URLSearchParams): ItemOpener | null {
  try {
    const stored = window.sessionStorage.getItem(key(projectId, viewerKey));
    if (!stored) return null;
    const opener = JSON.parse(stored) as { table?: unknown; itemId?: unknown; control?: unknown };
    if (opener.table !== tableKey(query) || typeof opener.itemId !== "string") return null;
    return { itemId: opener.itemId, control: opener.control === "label" ? "label" : "detail" };
  } catch {
    return null;
  }
}

/** Consume the opener when the table returns. */
export function takeItemDetailOpener(projectId: string, viewerKey: string, query: string | URLSearchParams) {
  const opener = readItemDetailOpener(projectId, viewerKey, query);
  forgetItemDetailOpener(projectId, viewerKey);
  return opener;
}

/** How long the table's lines may take to be read before the keyboard is left where the table put it. */
const WAIT_MS = 15_000;

/**
 * Restore the opener once its line is drawn, unless the member has already focused another control.
 */
export function ItemDetailOpenerFocus({ projectId, viewerKey }: { projectId: string; viewerKey: string }) {
  const pathname = usePathname();
  const pending = useRef<{ scope: string; opener: ItemOpener | null } | null>(null);
  useEffect(() => {
    const from = new URL(window.location.href);
    const query = from.searchParams.toString();
    const scope = JSON.stringify([projectId, viewerKey, pathname, query]);
    // The effect can restart while the table is loading. Keep its consumed opener until the line is drawn.
    if (pending.current?.scope !== scope) {
      pending.current = { scope, opener: takeItemDetailOpener(projectId, viewerKey, query) };
    }
    const opener = pending.current.opener;
    if (!opener) return;
    // The line the address names: the one the table gives the keyboard back to, which the opener takes over.
    const named = readItemTableAddress(from.searchParams, PREFIX).focusItemId;
    const restored = (element: Element) => Boolean(named) && element.closest(`[id="poste-ligne-${named}"]`) !== null;
    const selector = opener.control === "label" ? "[data-poste-label-link]" : "[data-poste-detail-link]";
    const linkOf = () => document.getElementById(`poste-ligne-${opener.itemId}`)?.querySelector<HTMLElement>(selector) ?? null;
    const give = () => {
      // A filter or another page can replace the table before its first lines arrive.
      const current = window.location;
      if (current.pathname !== from.pathname ||
        (current.search !== from.search && new URLSearchParams(current.search).toString() !== query)) {
        pending.current = null;
        return true;
      }
      const link = linkOf();
      if (!link) return false;
      pending.current = null;
      const focused = document.activeElement;
      // Nothing holds the keyboard, or the table gave it to the line the address named: not a line the member focused.
      const free = !focused || focused === document.body || (focused instanceof HTMLElement
        && focused.matches("[data-poste-detail-link]") && restored(focused));
      if (free) {
        link.focus({ preventScroll: true });
        link.closest("tr")?.scrollIntoView?.({ block: "center" });
      }
      if (named !== opener.itemId) {
        const next = withItemTableParams(query, itemTableAddressParams({ focusItemId: opener.itemId }, PREFIX));
        // The row is already on screen. Update the return address without streaming the entire takeoff page again.
        window.history.replaceState(null, "", `?${next}${current.hash}`);
      }
      return true;
    };
    if (give()) return;
    const observer = new MutationObserver(() => {
      if (give()) stopWaiting();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    const timer = window.setTimeout(() => {
      pending.current = null;
      observer.disconnect();
    }, WAIT_MS);
    function stopWaiting() {
      observer.disconnect();
      window.clearTimeout(timer);
    }
    return stopWaiting;
  }, [pathname, projectId, viewerKey]);
  return null;
}
