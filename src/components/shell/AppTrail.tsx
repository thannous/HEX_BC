"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import type { PageTrailItem } from "@/components/shell/page-trail";

import styles from "../DashboardShell.module.css";

/**
 * The shell's trail, in the status bar from 64rem: where the page stands, each parent a link, the page on screen last.
 * `currentIsLast` is false when the trail stops above the page on screen (read from the navigation before the page
 * hands over its own).
 */
export function AppTrail({ items, currentIsLast = true }: Readonly<{ items: readonly PageTrailItem[]; currentIsLast?: boolean }>) {
  if (items.length === 0) return null;
  return (
    <nav aria-label="Fil d'Ariane" className={styles.trail}>
      <ol className={styles.trailList}>
        {items.map((item, index) => {
          const current = currentIsLast && index === items.length - 1;
          return (
            <li key={`${index}-${item.label}`} className={styles.trailItem} data-current={current || undefined}>
              {index > 0 ? <span className={styles.trailSeparator} aria-hidden="true">/</span> : null}
              {item.href && !current ? (
                <Link href={item.href} className={styles.trailLink} title={item.label} aria-label={item.name}
                  onNavigate={item.onNavigate}><span className={styles.trailName}>{item.label}</span></Link>
              ) : (
                <span className={styles.trailText} aria-current={current ? "page" : undefined} title={item.label}>{item.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
