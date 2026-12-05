"use client";

import Link from "next/link";
import * as React from "react";

import { cn } from "@/lib/utils";

import { WORKSPACE_PANE_ATTRIBUTE } from "./Workspace";
import styles from "./workspace.module.css";

export type WorkspaceNavItem = {
  href: string;
  label: string;
  /** The screen shown now: marked aria-current="page" and drawn like the selected tab. */
  current?: boolean;
};

/**
 * The screens of one tool, for the `top` slot: links drawn like the document tabs, for a tool whose screens are
 * addresses (Essai, Vecteurs…) rather than open documents. A navigation landmark, never a tab list: each link
 * loads its page. A pane of the F6 cycle; Tab moves between the links.
 */
export function WorkspaceNav({ label, items, prefetch, className }: Readonly<{
  /** Names the navigation: « Écrans du labo ». */
  label: string;
  items: readonly WorkspaceNavItem[];
  /** Passed to each link (false: no prefetch). */
  prefetch?: boolean;
  className?: string;
}>) {
  return (
    <nav aria-label={label} className={cn(styles.tabs, className)} {...{ [WORKSPACE_PANE_ATTRIBUTE]: "" }}>
      <ul className={styles.tabList}>
        {items.map((item) => (
          <li key={item.href} className={styles.tabItem}>
            <Link
              href={item.href}
              prefetch={prefetch}
              aria-current={item.current ? "page" : undefined}
              className={styles.tab}
            >
              <span className={styles.tabLabel}>{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
