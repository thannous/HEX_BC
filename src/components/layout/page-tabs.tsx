"use client";

import { useUiLanguage } from "@/components/i18n/ui-copy";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { cn } from "@/lib/utils";

import { useHasNavSection } from "./nav-sections";

import styles from "./page-layout.module.css";

export type PageTab = {
  href: string;
  label: string;
  /** Other routes this tab stands for (a sub-page shown under its parent's tab). */
  match?: readonly string[];
  /** A count shown beside the label, e.g. the number of items behind the tab. */
  count?: number;
};

function covers(pathname: string, route: string) {
  return pathname === route || pathname.startsWith(`${route}/`);
}

/** The tab standing for this page: the one whose route covers it most closely. */
export function currentPageTab(pathname: string, tabs: readonly PageTab[]): PageTab | null {
  let best: { tab: PageTab; length: number } | null = null;
  for (const tab of tabs) {
    for (const route of [tab.href, ...(tab.match ?? [])]) {
      if (covers(pathname, route) && (!best || route.length > best.length)) best = { tab, length: route.length };
    }
  }
  return best?.tab ?? null;
}

/**
 * The row of tabs under a page's title: links to the sibling pages of one section, the current one marked. They are
 * links, not a tablist (each opens its own page); tabs switching views inside one page use ui/tabs.
 */
export function PageTabs({ label, tabs, section }: {
  label: string;
  tabs: readonly PageTab[];
  /** The sidebar item (nav id) the tabs belong to: a user whose navigation lacks it sees no tabs. */
  section?: string;
}) {
  const { text: uiText } = useUiLanguage();
  const visible = useHasNavSection(section);
  const pathname = usePathname() ?? "";
  const current = currentPageTab(pathname, tabs);
  const navRef = useRef<HTMLElement>(null);
  // On a narrow screen the row scrolls: the current tab is brought into it, never left out of sight.
  useEffect(() => {
    const nav = navRef.current;
    const link = nav?.querySelector<HTMLElement>("[aria-current='page']");
    if (!nav || !link) return;
    const end = link.offsetLeft + link.offsetWidth;
    if (link.offsetLeft < nav.scrollLeft || end > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = Math.max(0, end - nav.clientWidth / 2);
  }, [current, visible]);
  if (!visible) return null;
  return (
    <div className={cn("no-print", styles.tabsFrame)}>
      <nav ref={navRef} aria-label={uiText(label)} className={styles.tabs}>
        <ul className={styles.tabList}>
          {tabs.map(tab => (
            <li key={tab.href}>
              <Link href={tab.href} prefetch={false} aria-current={tab === current ? "page" : undefined} className={styles.tab}>
                {uiText(tab.label)}
                {tab.count !== undefined ? <span className={styles.tabCount}>{tab.count.toLocaleString("fr-FR")}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
