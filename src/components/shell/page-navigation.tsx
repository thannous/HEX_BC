"use client";

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/**
 * A page's own navigation, handed to the shell as data: the shell shows it in its sidebar, with the look of every
 * sidebar, and as the first group of its « Menu ». A page that splits into sections (the affaire, later the tool
 * workspaces) registers it with `usePageNavigation`; the in-page list it keeps for narrow screens carries
 * `data-repeated-by-sidebar`, which hides it wherever the sidebar shows the same items.
 */
export type PageNavigationItem = {
  id: string;
  label: string;
  /** Source label shared with the global menu for deduplication in every language. */
  sourceLabel?: string;
  icon: ReactNode;
  /** The item's address: open in a new tab, or followed before the page's script runs. */
  href: string;
  /** This item is the page (or the section) on screen: announced as the current page. */
  current?: boolean;
  /** The current page can place its own controls immediately beneath this row. */
  submenu?: boolean;
  /** The item stands for what is on screen, without being exactly it; defaults to `current`. */
  active?: boolean;
  /** A number shown at the end of the row (points to handle, unread…), read out through `countLabel`. */
  count?: number;
  countLabel?: string;
  /** A neutral figure at the end of the row (the dossier's pieces, the version), read out through `metaLabel`. */
  meta?: string;
  metaLabel?: string;
  /** Stands apart from the items above it, under a hairline (an affaire's purchasing, after its sections). */
  separated?: boolean;
  /** One line under the label, saying what the item holds. */
  description?: string;
  /** The item's tooltip, when its label is shortened. */
  title?: string;
  /**
   * Handles a plain click in place of following the link, so the page switches without a server round trip. Returning
   * `false` lets the link navigate after all. A click that opens a new tab never reaches it.
   */
  onSelect?: () => boolean | void;
};

export type PageNavigation = {
  /** The navigation's accessible name. */
  label: string;
  /** What the page is about, on the header's first line; the label when absent. A subject's navigation shows none. */
  title?: string;
  /**
   * The way back to the list the subject belongs to (« Toutes les affaires »), above the sidebar's header box and at the
   * top of the page's group in the « Menu ». Read from the address or the server's data only, so it never changes
   * after hydration.
   */
  back?: { label: string; href: string };
  /**
   * The navigation of one subject (an affaire), as the board draws it: the way back, then its sections as plain rows,
   * their descriptions read out but not shown. It names no subject: the page's head does, once per screen. Without it,
   * a header box naming the navigation.
   */
  subject?: boolean;
  icon?: ReactNode;
  /**
   * What the navigation belongs to (an affaire and its hub, for example). The shell's reader of the address takes a
   * registration only for the address' own scope, so a page leaving never shows on the next one.
   */
  scope?: string;
  items: readonly PageNavigationItem[];
};

type Publish = (owner: symbol, navigation: PageNavigation | null) => void;

const PageNavigationContext = createContext<Publish | null>(null);

/**
 * The shell's side: every navigation registered by a mounted page or layout, in registration order. Several stand at
 * once (an affaire's layout names it, its hub adds the section switch, a nested workspace its own tools); the reader
 * of the address picks among them by scope.
 */
export function usePageNavigationHost() {
  const [registered, setRegistered] = useState<ReadonlyMap<symbol, PageNavigation>>(() => new Map());
  const [publish] = useState(() => {
    const publish: Publish = (owner, navigation) => {
      setRegistered((current) => {
        if (navigation ? current.get(owner) === navigation : !current.has(owner)) return current;
        const next = new Map(current);
        // A page withdraws only its own navigation: the next page may have registered before it unmounted.
        if (navigation) next.set(owner, navigation);
        else next.delete(owner);
        return next;
      });
    };
    return publish;
  });
  const registrations = useMemo(() => [...registered.values()], [registered]);
  return { registrations, publish };
}

export const PageNavigationProvider = PageNavigationContext.Provider;

const SidebarSlot = createContext<HTMLLIElement | null>(null);
export const SidebarSlotProvider = SidebarSlot.Provider;

/** Match the whole address so a page being replaced cannot populate the next
 * affaire's sidebar. A folded or mobile sidebar leaves the controls in-page. */
export function useSidebarSlot(href?: string) {
  const slot = useContext(SidebarSlot);
  return href && slot?.dataset.submenuFor === href ? slot : null;
}

/**
 * Hands the page's navigation to the shell while the page is mounted (null withdraws it). Pass a memoised value: the
 * shell re-renders each time it changes.
 */
export function usePageNavigation(navigation: PageNavigation | null) {
  const publish = useContext(PageNavigationContext);
  const [owner] = useState(() => Symbol("page-navigation"));
  useEffect(() => { publish?.(owner, navigation); }, [publish, owner, navigation]);
  useEffect(() => () => publish?.(owner, null), [publish, owner]);
}

/** The props a link of a page navigation takes for its click: an `onSelect` replaces the navigation. */
export function pageNavigationLinkHandler(item: Pick<PageNavigationItem, "onSelect">, after?: () => void) {
  const { onSelect } = item;
  if (!onSelect && !after) return undefined;
  return (event: { preventDefault: () => void }) => {
    if (onSelect && onSelect() !== false) event.preventDefault();
    after?.();
  };
}
