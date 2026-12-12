"use client";

import { MenuIcon, SearchIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import dynamic from "next/dynamic";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Button } from "@/components/ui/button";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";
import { cssDuration, railShown } from "./rail-timing";

// The spaces' pages come after the shell: the rail's links lead to each space's first page meanwhile.
const RailSpacePages = dynamic(() => import("./RailSpacePages").then((module) => module.RailSpacePages), { ssr: false });

export const APP_RAIL_ID = "app-rail";
/** What the « M » opens: the rail's controls under it, their labels shown beside their icons. */
export const APP_RAIL_MENU_ID = "app-rail-menu";

/** How the full menu was opened: it closes the way that suits it (the mouse leaving, the focus leaving, a press outside). */
type Opened = "pointer" | "focus" | "press";

/**
 * The application's rail: the one home of what the shell offers on every page. One element, laid out by CSS: from
 * 64rem a narrow card on the left (the menu button and the search, one icon per space, and at its foot
 * the analyses, the assistant, the account and the sign-out); under 64rem a bar along the bottom edge (the mark and
 * the wordmark leading home, the search, the analyses, the assistant and the « Menu » holding the rest).
 *
 * From 64rem the menu button opens the full menu over the page, the wordmark beside it and each control's label beside its
 * icon: a press on it (a mouse, a finger, a pencil, Enter or Space) pins it open; a mouse that moves onto the rail and
 * rests there, or Tab (Shift+Tab) bringing the focus into it, open it while they stay. A pointer that was already
 * resting there when the page rendered opens nothing until it moves, and a press on one of the rail's controls (the
 * account, the analyses, a space) is that control's: it cancels a pending opening and opens nothing until the mouse
 * leaves the rail. A focus given back to one of its controls (a popup closed with Escape, a dialog closing) or moved by
 * a script opens nothing. Escape, a press outside, the focus going to the page (unless the mouse holds it open), the
 * mouse leaving (when it opened it) or following a link closes it. Only a press on the « M » keeps it over the work.
 * Every label is in the DOM at every width, so no control's name changes as the menu opens; the state is the rail's
 * alone.
 *
 * A space with several pages shows them beside the rail (RailSpacePages), whichever width the rail has: the full menu
 * and a space's pages open and close each on their own, and Escape closes the pages first.
 *
 * The fold of the left columns (ColumnsFold) hides the rail with the sidebar from 64rem; it lives in the status band.
 */
export function AppRail({
  groups,
  pathname,
  activeKey,
  folded,
  search,
  analyses,
  assistantTarget,
  account,
  signOut,
  menu,
}: {
  groups: NavGroup[];
  pathname: string;
  activeKey: string | null;
  /** The left columns are folded: from 64rem the rail is out of the screen and of the accessibility tree. */
  folded: boolean;
  search: { shortcut: string; onOpen: () => void };
  analyses?: ReactNode;
  /** Where the assistant lays its entry (dock-context.ts). */
  assistantTarget?: ((element: HTMLDivElement | null) => void) | null;
  account: ReactNode;
  signOut: ReactNode;
  /** The « Menu » of the bottom bar, under 64rem. */
  menu?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  // The opening a resting mouse asks, and the closing a leaving one does: each waits its delay.
  const opening = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovering = useRef(false);
  // A press on one of the rail's controls spends the mouse's opening until it leaves the rail.
  const pressed = useRef(false);
  // Whether the member's last gesture was Tab (or Shift+Tab): only a focus that follows it is the keyboard walking into
  // the rail. A focus given back after Escape, after a press (a mouse, a finger, a pencil) or by a script is not.
  const tabbing = useRef(false);
  const [pinned, setPinned] = useState(true);
  useEffect(() => {
    try {
      setPinned(localStorage.getItem("mergeone:menu-labels") !== "hidden");
    } catch { /* Storage can be disabled. */ }
  }, []);
  const pin = (next: boolean) => {
    setPinned(next);
    setOpened(null);
    try {
      localStorage.setItem("mergeone:menu-labels", next ? "shown" : "hidden");
    } catch { /* The preference still holds while the page is open. */ }
  };
  const expanded = (pinned || opened !== null) && !folded;

  // A new page closes it: the member went where they were heading. Folding the columns closes it too.
  const [openedFor, setOpenedFor] = useState({ pathname, folded });
  if (openedFor.pathname !== pathname || openedFor.folded !== folded) {
    setOpenedFor({ pathname, folded });
    setOpened(null);
  }

  useEffect(() => () => {
    clearTimeout(opening.current);
    clearTimeout(closing.current);
  }, []);
  const cancelOpening = () => {
    clearTimeout(opening.current);
    opening.current = undefined;
  };
  const cancel = () => {
    cancelOpening();
    clearTimeout(closing.current);
    closing.current = undefined;
  };
  /** The menu the mouse opened closes once the delay the stylesheet gives has passed; a mouse back on it cancels. */
  const closeLater = useCallback((element: Element) => {
    clearTimeout(closing.current);
    closing.current = setTimeout(() => {
      closing.current = undefined;
      setOpened((current) => current === "pointer" ? null : current);
    }, cssDuration(element, "--shell-rail-close-delay"));
  }, []);
  const cancelClosing = () => {
    clearTimeout(closing.current);
    closing.current = undefined;
  };

  useEffect(() => {
    const key = (event: globalThis.KeyboardEvent) => { tabbing.current = event.key === "Tab"; };
    const press = () => { tabbing.current = false; };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", press, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", press, true);
    };
  }, []);

  // A popup the rail opened (the account, the analyses) keeps the menu open while it stands: its trigger stays put.
  const popupOpen = () => root.current?.querySelector("[aria-haspopup][aria-expanded='true']") != null;
  const inRail = (node: unknown) => node instanceof Node && root.current?.contains(node) === true;

  // A popup the mouse left the rail for (the account, the analyses) closing while the mouse is away: the menu the mouse
  // opened closes with it, as the mouse leaving would have closed it. React counts a pointer over the popup as over the
  // rail (the popup is the rail's child in its tree) and sees no leave once the popup is gone: the rail's own box says
  // where the mouse is.
  useEffect(() => {
    if (opened !== "pointer" || !root.current || typeof MutationObserver === "undefined") return;
    const element = root.current;
    const observer = new MutationObserver((records) => {
      // A popup's trigger only: a space showing its pages (aria-expanded on its link) is no popup.
      if (!records.some((record) => record.target instanceof Element && record.target.hasAttribute("aria-haspopup"))) return;
      if (popupOpen() || element.querySelector("[data-app-rail]")?.matches(":hover")) return;
      hovering.current = false;
      closeLater(element);
    });
    observer.observe(element, { subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
    return () => observer.disconnect();
  }, [opened, closeLater]);

  // A press outside closes it, unless it lands in the popup the rail opened.
  useEffect(() => {
    if (!opened) return;
    const outside = (event: globalThis.PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node) || root.current?.contains(target)) return;
      if (target instanceof Element && target.closest("[data-slot='popover-content']") && popupOpen()) return;
      setOpened(null);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [opened]);

  function pointerEnter(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse") return;
    hovering.current = true;
    // Back before the closing: it stays. Arriving opens nothing yet: a pointer the page rendered under is not a move.
    cancelClosing();
  }

  function pointerMove(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse" || folded || !railShown()) return;
    hovering.current = true;
    cancelClosing();
    if (opened || pressed.current || opening.current !== undefined) return;
    // A pointer crossing the rail on its way to the page opens nothing: it must rest there a moment.
    opening.current = setTimeout(() => {
      opening.current = undefined;
      setOpened((current) => current ?? "pointer");
    }, cssDuration(event.currentTarget, "--shell-rail-open-delay"));
  }

  function pointerDown(event: PointerEvent<HTMLElement>) {
    // A press on a control is that control's: the menu the mouse was about to open waits for it to leave. The « M »
    // decides its own state (its click).
    if (event.pointerType !== "mouse" || opened) return;
    pressed.current = true;
    cancelOpening();
  }

  function pointerLeave(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse") return;
    hovering.current = false;
    pressed.current = false;
    cancelOpening();
    if (popupOpen()) return;
    closeLater(event.currentTarget);
  }

  function focusEnter(event: FocusEvent<HTMLElement>) {
    // Only Tab walking in from outside the rail: a move within it, or a focus given back, keeps the state it has.
    if (!tabbing.current || inRail(event.relatedTarget) || folded || !railShown()) return;
    cancel();
    setOpened((current) => current ?? "focus");
  }

  function focusLeave(event: FocusEvent<HTMLElement>) {
    if (inRail(event.relatedTarget)) return;
    // Only the mouse that opened the menu holds it while the focus goes: one resting there keeps nothing else open.
    if (!opened || (opened === "pointer" && hovering.current) || popupOpen()) return;
    setOpened(null);
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    // Escape in a popup of the rail is the popup's; the focus stays on the control that had it.
    if (event.key !== "Escape" || !expanded || event.defaultPrevented || !inRail(event.target) || popupOpen()) return;
    event.preventDefault();
    cancel();
    pin(false);
  }

  return (
    <div
      ref={root}
      className={styles.railRoot}
      data-rail-labels=""
      data-expanded={expanded || undefined}
      onPointerEnter={pointerEnter}
      onPointerMove={pointerMove}
      onPointerDown={pointerDown}
      onPointerLeave={pointerLeave}
      onFocus={focusEnter}
      onBlur={focusLeave}
      onKeyDown={keyDown}
    >
      <header id={APP_RAIL_ID} aria-label="MergeOne" className={cn("no-print", styles.rail)} data-app-rail="">
        <div className={styles.railGroup}>
          {/* Under 64rem the brand leads home, the wordmark beside the mark. */}
          <Link href="/dashboard" prefetch={false} className={cn(styles.railItem, styles.brand, styles.narrowOnly)}>
            <span className={styles.brandMark} aria-hidden="true">M</span>
            <span className={styles.wordmark}>MergeOne</span>
            <span className="sr-only"> — Accueil</span>
          </Link>
          {/* From 64rem the menu button opens the full menu; « Accueil » is the first of the spaces. One name whatever its state,
              holding the wordmark it shows open; aria-expanded says the state. */}
          <Button
            variant="ghost"
            className={cn(styles.action, styles.wideOnly)}
            aria-expanded={expanded}
            aria-controls={APP_RAIL_MENU_ID}
            aria-label="Menu MergeOne"
            onClick={() => {
              cancel();
              pin(!pinned);
            }}
          >
            <MenuIcon strokeWidth={1.75} aria-hidden="true" />
            <span className={cn(styles.railLabel, styles.wordmark)} aria-hidden="true">MergeOne</span>
          </Button>
        </div>

        <div id={APP_RAIL_MENU_ID} className={styles.railMenu}>
          <div className={cn(styles.railGroup, styles.railTools)}>
            <Button variant="ghost" className={styles.action} aria-label="Recherche rapide" aria-keyshortcuts="Control+K Meta+K" onClick={search.onOpen}>
              <SearchIcon strokeWidth={1.75} aria-hidden="true" />
              <span className={styles.railLabel}>Rechercher</span>
              <kbd className={styles.railKey} aria-hidden="true">{search.shortcut}</kbd>
            </Button>
          </div>

          <nav className={cn(styles.navigation, styles.wideOnly)} aria-label="Navigation globale">
            {groups.map((group) => {
              if (group.comingSoon) {
                return (
                  <Button variant="ghost" disabled key={group.key} className={styles.railItem}
                    title={`${group.label} · À venir`}>
                    {group.icon}
                    <span className={styles.railLabel}>{group.label}<small>À venir</small></span>
                  </Button>
                );
              }
              const [first] = group.items;
              if (!first) return null;
              const active = group.key === activeKey;
              const link = (
                <Link
                  key={group.key}
                  href={first.href}
                  prefetch={false}
                  aria-current={isDashboardNavPage(pathname, first.href, first.navId) ? "page" : undefined}
                  data-active={active || undefined}
                  className={cn(styles.railItem, active && styles.active)}
                >
                  {group.icon}
                  <span className={styles.railLabel}>{group.label}</span>
                </Link>
              );
              // A space with several pages: its link, then its pages (RailSpacePages lays them in).
              return group.items.length > 1
                ? <div key={group.key} id={`app-rail-space-${group.key}`} className={styles.space}>{link}</div>
                : link;
            })}
            <RailSpacePages groups={groups} pathname={pathname} folded={folded} tabbing={tabbing} />
          </nav>

          <div className={cn(styles.railGroup, styles.railFoot)}>
            {analyses}
            {assistantTarget ? <div ref={assistantTarget} className="contents empty:hidden" /> : null}
            {account}
            {signOut}
            {menu}
          </div>
        </div>
      </header>
    </div>
  );
}
