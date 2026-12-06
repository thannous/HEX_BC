"use client";

import { createContext, useContext, useEffect, useLayoutEffect, useState } from "react";

/**
 * A page that asks for the whole screen: a tool screen in « Plan seul » (src/components/workspace). While one asks, the
 * shell steps aside: its rail (the bottom bar under 64rem), sidebar, status bar and trail line leave and the page
 * takes their room, each part keeping its own state for when it comes back. As for a page's trail (page-trail.tsx),
 * the request travels through a setter that never changes: nothing differs between the server's render and the first
 * client one, and the page's own tree never re-renders when the shell does.
 */
type Channel = { publish: (owner: symbol, alone: boolean) => void };

const PageAloneContext = createContext<Channel | null>(null);

/** The shell's side: whether a mounted page asks for the whole screen now. */
export function usePageAloneHost() {
  const [owners, setOwners] = useState<ReadonlySet<symbol>>(() => new Set());
  const [channel] = useState<Channel>(() => ({
    publish: (owner, alone) => {
      setOwners((current) => {
        if (current.has(owner) === alone) return current;
        const next = new Set(current);
        if (alone) next.add(owner);
        else next.delete(owner);
        return next;
      });
    },
  }));
  return { alone: owners.size > 0, channel };
}

export const PageAloneProvider = PageAloneContext.Provider;

/** Asks the shell for the whole screen while `alone` holds and the page is mounted: unmounting gives it back. */
export function usePageAlone(alone: boolean) {
  const channel = useContext(PageAloneContext);
  const [owner] = useState(() => Symbol("page-alone"));
  // In the commit that changes the page: the shell steps aside in the same frame, so the work is laid out once.
  useLayoutEffect(() => { channel?.publish(owner, alone); }, [channel, owner, alone]);
  useEffect(() => () => channel?.publish(owner, false), [channel, owner]);
}
