"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";

/**
 * A page's trail of parent pages, handed to the shell as data: from 64rem the shell's header shows it beside the
 * logo, and the page's own copy, marked `data-repeated-by-header`, gives way. Under 64rem the header has no room
 * for it and the page keeps its trail. As for a page's navigation (page-navigation.tsx), the page hands the trail
 * over through a setter that never changes, so its own tree never re-renders, nor rehydrates, when it does.
 */
export type PageTrailItem = {
  label: string;
  /** The parent page's address; the last item is the page on screen and needs none. */
  href?: string;
};

// A trail travels as its JSON: equal trails are equal strings, so a page re-rendering with a new array of the same
// items does not re-render the shell.
type Publish = (owner: symbol, trail: string | null) => void;

const PageTrailContext = createContext<Publish | null>(null);

/** The shell's side: the trail of the page on screen, or null while no mounted page has handed one over. */
export function usePageTrailHost() {
  const [registered, setRegistered] = useState<ReadonlyMap<symbol, string>>(() => new Map());
  const [publish] = useState(() => {
    const publish: Publish = (owner, trail) => {
      setRegistered((current) => {
        if (trail === null ? !current.has(owner) : current.get(owner) === trail) return current;
        const next = new Map(current);
        // A page withdraws only its own trail: the next page may have handed over its own before it unmounted.
        if (trail === null) next.delete(owner);
        else next.set(owner, trail);
        return next;
      });
    };
    return publish;
  });
  // Several can stand at once (a layout and its page): the deepest page has the longest trail. Not the last handed
  // over: effects run child first, so a parent's trail arrives after its child's on a first mount.
  const trail = useMemo(() => {
    let deepest: PageTrailItem[] | null = null;
    for (const json of registered.values()) {
      const items = JSON.parse(json) as PageTrailItem[];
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
  const trail = items && items.length > 0
    ? JSON.stringify(items.map(({ label, href }) => (href ? { label, href } : { label })))
    : null;
  useEffect(() => { publish?.(owner, trail); }, [publish, owner, trail]);
  useEffect(() => () => publish?.(owner, null), [publish, owner]);
}

/** `usePageTrail` for a trail rendered by a server component. */
export function PublishPageTrail({ items }: Readonly<{ items: readonly PageTrailItem[] }>) {
  usePageTrail(items);
  return null;
}
