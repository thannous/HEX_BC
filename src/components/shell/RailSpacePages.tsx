"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";
import { cssDuration, railShown } from "./rail-timing";

/**
 * How a space's pages came to show: the mouse resting on it, the keyboard (Tab onto it, → into them), a press of a
 * finger or a pencil. Each closes the way that suits it.
 */
type Shown = { key: string; by: "pointer" | "focus" | "press" };

// AppRail renders each space with several pages as `app-rail-space-<key>`: its link, then the pages laid in here.
const spaceId = (key: string) => `app-rail-space-${key}`;
const pagesId = (key: string) => `app-rail-space-${key}-pages`;

/**
 * The pages of the rail's spaces, from 64rem: a space with several pages shows them beside the rail, over the page, as
 * a list of links under the space's name, the page on screen marked.
 *
 * - a mouse resting on the space shows them (the delay the rail's full menu waits), and they stay while it goes to
 *   them; resting on another space shows that one's; leaving both closes them after the rail's grace. A click on the
 *   space still leads to its first page, and a press spends the mouse's opening until it leaves the space.
 * - the keyboard: Tab onto a space shows its pages, the next Tab walks into them; → goes to the first, ↑ ↓ move between
 *   them, ← back to the space; Escape closes them and gives the focus back to the space. The focus leaving closes them.
 * - a finger or a pencil (no hover): a first press on the space shows its pages, a second press on it, or a press on a
 *   page, follows the link; a press anywhere else closes them.
 *
 * The rail's full menu (AppRail) opens and closes on its own; the pages stand beside the rail in either width, so
 * nothing in the rail moves when they show. A new page or folding the columns closes them.
 *
 * Loaded after the shell (AppRail imports it lazily): the rail's links work without it, and the shell's first load
 * keeps its weight. So it listens on the space elements AppRail rendered, and lays the pages into them.
 */
export function RailSpacePages({
  groups,
  pathname,
  folded,
  tabbing,
}: {
  groups: NavGroup[];
  pathname: string;
  folded: boolean;
  /** Whether the member's last gesture was Tab (AppRail): only such a focus is the keyboard walking in. */
  tabbing: RefObject<boolean>;
}) {
  const [shown, setShown] = useState<Shown | null>(null);
  // What the listeners share: the opening a resting mouse asks and the closing a leaving one does, the space a mouse
  // press spent the hover of (until it leaves), the kind of pointer that pressed last (a click without one is the
  // keyboard's and follows the link), the space whose first page → asked for.
  const live = useRef({
    opening: undefined as { key: string; timer: ReturnType<typeof setTimeout> } | undefined,
    closing: undefined as ReturnType<typeof setTimeout> | undefined,
    spent: null as string | null,
    pressedWith: "",
    focusFirst: null as string | null,
  });

  const [shownFor, setShownFor] = useState({ pathname, folded });
  if (shownFor.pathname !== pathname || shownFor.folded !== folded) {
    setShownFor({ pathname, folded });
    setShown(null);
  }

  const spaces = groups.filter((group) => group.items.length > 1);
  const keys = spaces.map((group) => group.key).join(" ");
  const [hosts, setHosts] = useState<Record<string, HTMLElement>>({});
  useLayoutEffect(() => {
    const found: Record<string, HTMLElement> = {};
    for (const key of keys.split(" ")) {
      const host = key ? document.getElementById(spaceId(key)) : null;
      if (host) found[key] = host;
    }
    setHosts(found);
  }, [keys]);

  useEffect(() => {
    const state = live.current;
    return () => {
      clearTimeout(state.opening?.timer);
      clearTimeout(state.closing);
    };
  }, []);

  // Each space's link says whether its pages show, and which they are.
  useLayoutEffect(() => {
    for (const [key, host] of Object.entries(hosts)) {
      const link = host.querySelector(":scope > a");
      link?.setAttribute("aria-controls", pagesId(key));
      link?.setAttribute("aria-expanded", String(shown?.key === key));
    }
  }, [hosts, shown]);

  // The open space's pages, level with it, inside the rail's height; again when the spaces scroll.
  useLayoutEffect(() => {
    if (!shown) return;
    const host = hosts[shown.key];
    const pages = document.getElementById(pagesId(shown.key));
    const rail = host?.closest("[data-app-rail]");
    const link = host?.querySelector(":scope > a");
    const nav = host?.closest("nav");
    if (!pages || !rail || !link || !nav) return;
    const place = () => {
      const bounds = rail.getBoundingClientRect();
      const top = Math.max(bounds.top, Math.min(link.getBoundingClientRect().top, bounds.bottom - pages.offsetHeight));
      pages.style.setProperty("--rail-space-top", `${top}px`);
    };
    place();
    nav.addEventListener("scroll", place);
    return () => nav.removeEventListener("scroll", place);
  }, [hosts, shown]);

  useEffect(() => {
    if (!shown || live.current.focusFirst !== shown.key) return;
    live.current.focusFirst = null;
    document.getElementById(pagesId(shown.key))?.querySelector("a")?.focus();
  }, [shown]);

  // A press outside the open space closes it, the rail's other controls and the page alike.
  useEffect(() => {
    if (!shown) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && hosts[shown.key]?.contains(event.target)) return;
      clearTimeout(live.current.opening?.timer);
      live.current.opening = undefined;
      setShown(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [hosts, shown]);

  // The spaces' own events, on the elements AppRail rendered, before the links' own handlers.
  useLayoutEffect(() => {
    const state = live.current;
    const cancelOpening = () => {
      clearTimeout(state.opening?.timer);
      state.opening = undefined;
    };
    const cancelClosing = () => {
      clearTimeout(state.closing);
      state.closing = undefined;
    };
    const show = (key: string, by: Shown["by"]) => {
      cancelOpening();
      cancelClosing();
      setShown({ key, by });
    };
    const detach = Object.entries(hosts).map(([key, host]) => {
      const link = host.querySelector<HTMLAnchorElement>(":scope > a");
      const pages = () => [...(document.getElementById(pagesId(key))?.querySelectorAll<HTMLAnchorElement>("a") ?? [])];
      const listeners: { [Type in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[Type]) => void } = {
        pointermove: (event) => {
          if (event.pointerType !== "mouse" || folded || !railShown()) return;
          if (shown?.key === key) return cancelClosing();
          // Pages the keyboard or a press opened stay until they close their way; a press here spent the hover.
          if ((shown && shown.by !== "pointer") || state.spent === key || state.opening?.key === key) return;
          cancelOpening();
          // A mouse crossing a space on its way elsewhere opens nothing: it must rest there a moment.
          state.opening = {
            key,
            timer: setTimeout(() => {
              state.opening = undefined;
              setShown((current) => current && current.by !== "pointer" ? current : { key, by: "pointer" });
            }, cssDuration(host, "--shell-rail-open-delay")),
          };
        },
        pointerleave: (event) => {
          // Captured, it also hears the link or a page left for another part of the space.
          if (event.pointerType !== "mouse" || event.target !== host) return;
          if (state.spent === key) state.spent = null;
          if (state.opening?.key === key) cancelOpening();
          if (shown?.key !== key || shown.by !== "pointer") return;
          cancelClosing();
          state.closing = setTimeout(() => {
            state.closing = undefined;
            setShown((current) => current?.key === key && current.by === "pointer" ? null : current);
          }, cssDuration(host, "--shell-rail-close-delay"));
        },
        pointerdown: (event) => {
          state.pressedWith = event.pointerType;
          if (event.pointerType !== "mouse") return;
          state.spent = key;
          if (state.opening?.key === key) cancelOpening();
        },
        click: (event) => {
          const press = state.pressedWith === "touch" || state.pressedWith === "pen";
          state.pressedWith = "";
          // A mouse, the keyboard, a page, or a second press on a space whose pages show: the link is followed.
          if (!press || shown?.key === key || !(event.target instanceof Node) || !link?.contains(event.target)) return;
          event.preventDefault();
          show(key, "press");
        },
        focusin: () => {
          if (tabbing.current && !folded && railShown()) show(key, "focus");
        },
        focusout: (event) => {
          if (event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return;
          setShown((current) => current?.key === key && current.by === "focus" ? null : current);
        },
        keydown: (event) => {
          const list = pages();
          const at = list.indexOf(event.target as HTMLAnchorElement);
          if (event.key === "Escape") {
            if (shown?.key !== key) return;
            // The space's pages close first; the rail's full menu waits for the next Escape (AppRail).
            event.preventDefault();
            setShown(null);
            if (at >= 0) link?.focus();
            return;
          }
          if (event.target === link && event.key === "ArrowRight") {
            // The keyboard holds them from now on, even those the mouse opened.
            event.preventDefault();
            state.focusFirst = key;
            show(key, "focus");
            return;
          }
          if (at < 0) return;
          const next = {
            ArrowDown: list[(at + 1) % list.length],
            ArrowUp: list[(at - 1 + list.length) % list.length],
            Home: list[0],
            End: list.at(-1),
            ArrowLeft: link,
          }[event.key];
          if (!next) return;
          event.preventDefault();
          next.focus();
        },
      };
      // In the capture phase: React listens on the space too (the pages are a portal into it), and must see what
      // these listeners decided (a press held back, an Escape spent).
      const entries = Object.entries(listeners) as [string, EventListener][];
      for (const [type, listener] of entries) host.addEventListener(type, listener, true);
      return () => { for (const [type, listener] of entries) host.removeEventListener(type, listener, true); };
    });
    return () => detach.forEach((remove) => remove());
  }, [hosts, shown, folded, tabbing]);

  return spaces.map((group) => {
    const host = hosts[group.key];
    if (!host) return null;
    const id = pagesId(group.key);
    return createPortal(
      <div id={id} role="group" aria-labelledby={`${id}-name`} className={styles.spacePages} hidden={shown?.key !== group.key}>
        <p id={`${id}-name`} className={styles.spacePagesName}>{group.label}</p>
        <ul className={styles.spacePagesList}>
          {group.items.map((item) => (
            <li key={item.navId ?? item.href}>
              <Link
                href={item.href}
                prefetch={false}
                title={item.title}
                aria-current={isDashboardNavPage(pathname, item.href, item.navId) ? "page" : undefined}
                className={cn(styles.railItem, styles.spacePage)}
              >
                {item.icon}
                <span className={styles.spacePageLabel}>{item.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>,
      host,
      group.key,
    );
  });
}
