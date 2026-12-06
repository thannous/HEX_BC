"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

/**
 * A page's trail of parent pages, handed to the shell as data: from 64rem the shell's status bar shows it after the
 * product's name, and the page's own copy, marked `data-repeated-by-header` (the name it kept from the header that
 * once showed it), gives way. Under 64rem the status bar is at the page's end and the page keeps its trail. As for a
 * page's navigation (page-navigation.tsx), the page hands the trail over through a setter that never changes, so its
 * own tree never re-renders, nor rehydrates, when it does.
 */
export type PageTrailItem = {
  label: string;
  /** The parent page's address; the last item is the page on screen and needs none. */
  href?: string;
  /** The link's accessible name, when its label alone does not say where it leads (« Revue » → « Revenir à la revue
   *  de l’affaire »). */
  name?: string;
  /** Runs as the link is followed, before the shell navigates: `preventDefault` keeps the page where it is (work that
   *  would be lost) or lets it move itself (a page that rewrites its own address). */
  onNavigate?: (event: { preventDefault: () => void }) => void;
};

/** The items the page renders with, its handlers of the moment among them. */
type Latest = { readonly current: readonly PageTrailItem[] | null };

// A trail travels as its JSON: equal trails are equal strings, so a page re-rendering with a new array of the same
// items does not re-render the shell. Its handlers stay with the page: the shell calls the one the page holds as a
// link is followed.
type Publish = (owner: symbol, trail: string | null, latest: Latest) => void;
type Registered = { json: string; latest: Latest };

const PageTrailContext = createContext<Publish | null>(null);

/** The shell's side: the trail of the page on screen, or null while no mounted page has handed one over. */
export function usePageTrailHost() {
  const [registered, setRegistered] = useState<ReadonlyMap<symbol, Registered>>(() => new Map());
  const [publish] = useState(() => {
    const publish: Publish = (owner, trail, latest) => {
      setRegistered((current) => {
        const known = current.get(owner);
        if (trail === null ? !known : known?.json === trail) return current;
        const next = new Map(current);
        // A page withdraws only its own trail: the next page may have handed over its own before it unmounted.
        if (trail === null) next.delete(owner);
        else next.set(owner, { json: trail, latest });
        return next;
      });
    };
    return publish;
  });
  // Several can stand at once (a layout and its page): the deepest page has the longest trail. Not the last handed
  // over: effects run child first, so a parent's trail arrives after its child's on a first mount.
  const trail = useMemo(() => {
    let deepest: PageTrailItem[] | null = null;
    for (const { json, latest } of registered.values()) {
      const items = (JSON.parse(json) as PageTrailItem[]).map((item, index): PageTrailItem =>
        ({ ...item, onNavigate: (event) => latest.current?.[index]?.onNavigate?.(event) }));
      if (!deepest || items.length >= deepest.length) deepest = items;
    }
    return deepest;
  }, [registered]);
  return { trail, publish };
}

export const PageTrailProvider = PageTrailContext.Provider;

/** Hands the page's trail to the shell while the page is mounted; null, or no item, withdraws it. */
export function usePageTrail(items: readonly PageTrailItem[] | null) {
  const publish = useContext(PageTrailContext);
  const [owner] = useState(() => Symbol("page-trail"));
  const latest = useRef(items);
  useLayoutEffect(() => { latest.current = items; });
  // JSON.stringify leaves out the keys an item does not set.
  const trail = items && items.length > 0 ? JSON.stringify(items.map(({ label, href, name }) => ({ label, href, name }))) : null;
  useEffect(() => { publish?.(owner, trail, latest); }, [publish, owner, trail]);
  useEffect(() => () => publish?.(owner, null, latest), [publish, owner]);
}

/** `usePageTrail` for a trail rendered by a server component. */
export function PublishPageTrail({ items }: Readonly<{ items: readonly PageTrailItem[] }>) {
  usePageTrail(items);
  return null;
}
