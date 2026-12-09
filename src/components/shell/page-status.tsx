"use client";

import { createContext, useContext, useEffect, useMemo, useState } from "react";

/** A step of a tool screen's trail: its label, and where it leads (none for the page on screen). */
export type PageTrailItem = { label: string; href?: string };

/**
 * The facts of the document on screen, handed to the shell as data: its status bar says them after the organisation,
 * as the atelier's board does (« P-201 · 1/50 · A3 · p. 2/2 »). Short strings, in reading order, each optional; the
 * screen gives only what it already knows. They travel through a setter that never changes, so the page's own tree
 * never re-renders, nor rehydrates, when they do.
 */
export type PageStatus = {
  /** Where a tool screen stands, said before the facts when the screen keeps no page head of its own (the poste's
   *  detail): plain items, so they travel as the facts do. Shortened first when the bar lacks room. */
  trail?: readonly PageTrailItem[] | null;
  /** The sheet or plan, as the screen names it: a reference (« P-201 ») or a plan's name. Shortened first when the
   *  bar lacks room, in its middle, so its end, where sheets of one set differ, stays; the whole name is its title. */
  sheet?: string | null;
  /** The drawing's scale, « 1/50 ». */
  scale?: string | null;
  /** The sheet's format, « A3 ». */
  format?: string | null;
  /** Where the page stands in its document: `pagePosition(page, count)`, « p. 2/2 ». */
  page?: string | null;
  /** One analysis in progress, at the bar's end: « Analyse P-202 · 3/5 · Gaines ». */
  activity?: string | null;
};

const KEYS = ["sheet", "scale", "format", "page", "activity"] as const;

/** « p. 2/5 », or « p. 2 » while the count is unknown. */
export function pagePosition(page: number, count?: number | null): string {
  return count ? `p. ${page}/${count}` : `p. ${page}`;
}

/** The facts a page hands over, as one string: the same facts are the same string, and an empty set is none. */
function serialize(status: PageStatus | null): string | null {
  if (!status) return null;
  const facts: Record<string, unknown> = Object.fromEntries(KEYS.flatMap((key) => {
    const value = status[key]?.trim();
    return value ? [[key, value]] : [];
  }));
  const trail = (status.trail ?? []).flatMap((item) => {
    const label = item.label.trim();
    return label ? [item.href ? { label, href: item.href } : { label }] : [];
  });
  if (trail.length > 0) facts.trail = trail;
  return Object.keys(facts).length > 0 ? JSON.stringify(facts) : null;
}

/** A publisher, with the order in which it first rendered. */
type Owner = { readonly rank: number };
type Publish = (owner: Owner, status: string | null) => void;
/** Stable for the shell's life: the setter, and the counter that orders publishers as they first render. */
type Channel = { publish: Publish; rank: () => number };
type Registered = { json: string; rank: number };

const PageStatusContext = createContext<Channel | null>(null);

/** The shell's side: the facts of the document on screen, or null while no mounted page has handed any over. */
export function usePageStatusHost() {
  const [registered, setRegistered] = useState<ReadonlyMap<Owner, Registered>>(() => new Map());
  const [channel] = useState<Channel>(() => {
    let next = 0;
    return {
      rank: () => ++next,
      publish: (owner, status) => {
        setRegistered((current) => {
          const known = current.get(owner);
          if (status === null ? !known : known?.json === status) return current;
          const updated = new Map(current);
          // A page withdraws only its own facts: the next page may have handed over its own before it unmounted.
          if (status === null) updated.delete(owner);
          else updated.set(owner, { json: status, rank: owner.rank });
          return updated;
        });
      },
    };
  });
  // Several can stand at once (a layout and its page, a screen and a part of it): the deepest wins. Render goes from
  // parent to child, so the publisher rendered last first is the deepest one, or the one mounted after the others.
  const status = useMemo(() => {
    let deepest: Registered | null = null;
    for (const entry of registered.values()) if (!deepest || entry.rank > deepest.rank) deepest = entry;
    return deepest ? (JSON.parse(deepest.json) as PageStatus) : null;
  }, [registered]);
  return { status, channel };
}

export const PageStatusProvider = PageStatusContext.Provider;

/** Hands the facts of the document on screen to the shell while the page is mounted; null, or no fact, withdraws them. */
export function usePageStatus(status: PageStatus | null) {
  const channel = useContext(PageStatusContext);
  const [owner] = useState<Owner>(() => ({ rank: channel?.rank() ?? 0 }));
  const json = serialize(status);
  const publish = channel?.publish;
  useEffect(() => { publish?.(owner, json); }, [publish, owner, json]);
  useEffect(() => () => publish?.(owner, null), [publish, owner]);
}
