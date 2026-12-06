"use client";

import { PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon } from "lucide-react";
import { useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Button } from "@/components/ui/button";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

export const APP_RAIL_ID = "app-rail";

/** How the full menu was opened: it closes the way that suits it (the mouse leaving, the focus leaving, a press outside). */
type Opened = "pointer" | "focus" | "press";

// The rail opens to its full menu only where it is a rail, the shell's 64rem.
const RAIL_QUERY = "(width >= 64rem)";

function railShown() {
  return typeof window.matchMedia === "function" && window.matchMedia(RAIL_QUERY).matches;
}

/** A duration the stylesheet gives (`150ms`, `0.25s`), in milliseconds. */
function cssDuration(element: Element, name: string) {
  const value = getComputedStyle(element).getPropertyValue(name).trim();
  const amount = Number.parseFloat(value);
  if (!Number.isFinite(amount)) return 0;
  return value.endsWith("ms") ? amount : amount * 1000;
}

/**
 * The application's rail: the one home of what the shell offers on every page. One element, laid out by CSS: from
 * 64rem a narrow card on the left (the « M », « Nouvelle affaire » and the search, one icon per space, and at its foot
 * the analyses, the assistant, the account, the sign-out and the fold of the left columns); under 64rem a bar along the
 * bottom edge (the mark and the wordmark leading home, the search, the analyses, the assistant and the « Menu »
 * holding the rest).
 *
 * From 64rem the « M » opens the full menu over the page, the wordmark beside it and each control's label beside its
 * icon: a press on it (a mouse, a finger, a pencil, Enter or Space), a mouse resting on the rail, or the keyboard's
 * focus entering it. Escape, a press outside, the focus leaving, the mouse leaving (when it opened it) or following a
 * link closes it. Every label is in the DOM at every width, so no control's name changes as the menu opens; the state
 * is the rail's alone.
 *
 * The fold of the left columns hides the rail and the sidebar, leaving the page alone; folded, its button stays on
 * its own at the very same place, the rail's foot, so it never moves.
 */
export function AppRail({
  groups,
  pathname,
  activeKey,
  folded,
  foldControls,
  onFold,
  newAffaireHref,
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
  /** The member folded the left columns: the rail is out of the screen and of the accessibility tree. */
  folded: boolean;
  /** The ids of what the fold hides: the rail, and the sidebar when there is one. */
  foldControls: string;
  onFold: () => void;
  newAffaireHref: string | null;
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
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hovering = useRef(false);
  // Whether the member's last gesture was a key: a focus that follows it is the keyboard's (Tab, or a popup closed with
  // Escape giving the focus back), one that follows a press (a mouse, a finger, a pencil) is not.
  const keyboard = useRef(false);
  const expanded = opened !== null && !folded;

  // A new page closes it: the member went where they were heading. Folding the columns closes it too.
  const [openedFor, setOpenedFor] = useState({ pathname, folded });
  if (openedFor.pathname !== pathname || openedFor.folded !== folded) {
    setOpenedFor({ pathname, folded });
    setOpened(null);
  }

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const key = () => { keyboard.current = true; };
    const press = () => { keyboard.current = false; };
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
    if (event.pointerType !== "mouse" || folded || !railShown()) return;
    hovering.current = true;
    clearTimeout(timer.current);
    if (opened) return;
    // A pointer crossing the rail on its way to the page opens nothing: it must rest there a moment.
    timer.current = setTimeout(() => setOpened((current) => current ?? "pointer"),
      cssDuration(event.currentTarget, "--shell-rail-open-delay"));
  }

  function pointerLeave(event: PointerEvent<HTMLElement>) {
    if (event.pointerType !== "mouse") return;
    hovering.current = false;
    clearTimeout(timer.current);
    if (popupOpen()) return;
    timer.current = setTimeout(() => setOpened((current) => current === "pointer" ? null : current),
      cssDuration(event.currentTarget, "--shell-rail-close-delay"));
  }

  function focusEnter() {
    if (!keyboard.current || folded || !railShown()) return;
    clearTimeout(timer.current);
    setOpened((current) => current ?? "focus");
  }

  function focusLeave(event: FocusEvent<HTMLElement>) {
    if (inRail(event.relatedTarget)) return;
    if (!opened || hovering.current || popupOpen()) return;
    setOpened(null);
  }

  function keyDown(event: KeyboardEvent<HTMLElement>) {
    // Escape in a popup of the rail is the popup's; the focus stays on the control that had it.
    if (event.key !== "Escape" || !opened || event.defaultPrevented || !inRail(event.target) || popupOpen()) return;
    event.preventDefault();
    clearTimeout(timer.current);
    setOpened(null);
  }

  const foldLabel = folded ? "Déplier les colonnes" : "Replier les colonnes";
  return (
    <div
      ref={root}
      className={styles.railRoot}
      data-expanded={expanded || undefined}
      onPointerEnter={pointerEnter}
      onPointerLeave={pointerLeave}
      onFocus={focusEnter}
      onBlur={focusLeave}
      onKeyDown={keyDown}
    >
      <header id={APP_RAIL_ID} aria-label="MergeOne" className={cn("no-print", styles.rail)} data-app-rail="" hidden={folded}>
        <div className={styles.railGroup}>
          {/* Under 64rem the brand leads home, the wordmark beside the mark. */}
          <Link href="/dashboard" prefetch={false} className={cn(styles.railItem, styles.brand, styles.narrowOnly)}>
            <span className={styles.brandMark} aria-hidden="true">M</span>
            <span className={styles.wordmark}>MergeOne</span>
            <span className="sr-only"> — Accueil</span>
          </Link>
          {/* From 64rem the « M » opens the full menu; « Accueil » is the first of the spaces. */}
          <Button
            variant="ghost"
            className={cn(styles.action, styles.brand, styles.wideOnly)}
            aria-expanded={expanded}
            aria-controls={APP_RAIL_ID}
            aria-label="Ouvrir le menu"
            onClick={() => {
              clearTimeout(timer.current);
              // Resting on the « M » opens the menu before the click lands: that click pins it rather than closing it.
              // Pinned, it no longer closes when the mouse leaves; a second press closes it.
              setOpened(opened === "pointer" ? "press" : expanded ? null : "press");
            }}
          >
            <span className={styles.brandMark} aria-hidden="true">M</span>
            <span className={cn(styles.railLabel, styles.wordmark)} aria-hidden="true">MergeOne</span>
          </Button>
        </div>

        <div className={cn(styles.railGroup, styles.railTools)}>
          {newAffaireHref ? (
            <Link href={newAffaireHref} prefetch={false} className={cn(styles.railItem, styles.wideOnly)}>
              <PlusIcon strokeWidth={1.75} aria-hidden="true" />
              <span className={styles.railLabel}>Nouvelle affaire</span>
            </Link>
          ) : null}
          <Button variant="ghost" className={styles.action} aria-keyshortcuts="Control+K Meta+K" onClick={search.onOpen}>
            <SearchIcon strokeWidth={1.75} aria-hidden="true" />
            <span className={styles.railLabel}>Recherche rapide</span>
            <kbd className={styles.railKey} aria-hidden="true">{search.shortcut}</kbd>
          </Button>
        </div>

        <nav className={cn(styles.navigation, styles.wideOnly)} aria-label="Navigation globale">
          {groups.map((group) => {
            const [first] = group.items;
            if (!first) return null;
            const active = group.key === activeKey;
            return (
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
          })}
        </nav>

        <div className={cn(styles.railGroup, styles.railFoot)}>
          {analyses}
          {assistantTarget ? <div ref={assistantTarget} className="contents empty:hidden" /> : null}
          {account}
          {signOut}
          {menu}
          {/* The fold's place: its button stands over it, outside the rail, so it stays when the rail leaves. */}
          <span className={cn(styles.foldRoom, styles.wideOnly)} aria-hidden="true" />
        </div>
      </header>

      <Button
        variant="ghost"
        className={cn("no-print", styles.action, styles.fold, styles.wideOnly)}
        aria-expanded={!folded}
        aria-controls={foldControls}
        onClick={onFold}
      >
        {folded ? <PanelLeftOpenIcon strokeWidth={1.75} aria-hidden="true" /> : <PanelLeftCloseIcon strokeWidth={1.75} aria-hidden="true" />}
        <span className={styles.railLabel}>{foldLabel}</span>
      </Button>
    </div>
  );
}
