"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavItemActive, isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";

import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

export const APP_SIDEBAR_ID = "app-sidebar";

/**
 * The sidebar: the current space's title, then the space's pages, each with its mark, its
 * name and one line saying what it holds. Every page shows it at the same place.
 */
export function AppSidebar({ group, pathname, tenantName }: {
  group: NavGroup;
  pathname: string;
  tenantName: string | null;
}) {
  return (
    <div id={APP_SIDEBAR_ID} className={cn("no-print", styles.sidebar)}>
      {/* The space's title: the rail already switches spaces, so this box names the space, it repeats no link. */}
      <div className={styles.sidebarHeader}>
        <span className={styles.mark} aria-hidden="true">{group.icon}</span>
        <span className={styles.itemText}>
          <span className={styles.itemLabel}>{group.label}</span>
          <span className={styles.itemDescription}>{tenantName ?? "MergeOne"}</span>
        </span>
      </div>

      <nav aria-label={`Pages ${group.label}`} className={styles.sidebarNav}>
        <ul className={styles.sidebarList}>
          {group.items.map(item => {
            const descriptionId = item.description ? `app-sidebar-${(item.navId ?? item.href).replace(/[^a-z0-9]+/giu, "-")}` : undefined;
            return (
              <li key={item.navId ?? item.href}>
                <Link
                  href={item.href}
                  prefetch={false}
                  aria-label={item.label}
                  aria-describedby={descriptionId}
                  aria-current={isDashboardNavPage(pathname, item.href, item.navId) ? "page" : undefined}
                  data-active={isDashboardNavItemActive(pathname, item.href, item.navId) || undefined}
                  title={item.title}
                  className={styles.sidebarItem}
                >
                  <span className={styles.mark} aria-hidden="true">{item.icon}</span>
                  <span className={styles.itemText}>
                    <span className={styles.itemLabel}>{item.label}</span>
                    {item.description ? <span id={descriptionId} className={styles.itemDescription}>{item.description}</span> : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
