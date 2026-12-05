"use client";

import { useId } from "react";

import { buttonVariants } from "@/components/ui/button";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { pageNavigationLinkHandler, type PageNavigation, type PageNavigationItem } from "@/components/shell/page-navigation";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { activeDashboardNavItem, isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";

import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

export const APP_SIDEBAR_ID = "app-sidebar";

/** The space's pages as the sidebar lists them. */
export function spaceNavigation(group: NavGroup, pathname: string): PageNavigation {
  const activeItem = activeDashboardNavItem(group.items, pathname);
  return {
    label: `Pages ${group.label}`,
    title: group.label,
    icon: group.icon,
    items: group.items.map((item) => ({
      id: item.navId ?? item.href,
      label: item.label,
      icon: item.icon,
      href: item.href,
      description: item.description,
      title: item.title,
      current: isDashboardNavPage(pathname, item.href, item.navId),
      active: item === activeItem,
    })),
  };
}

/**
 * The sidebar: a header box naming what the list belongs to (a space, or the page's subject), then its items, each
 * with its mark, its name and one line saying what it holds. Every sidebar, a space's or a page's, has this look.
 */
export function AppSidebar({ navigation, tenantName }: {
  navigation: PageNavigation;
  tenantName: string | null;
}) {
  const baseId = useId();
  return (
    <div id={APP_SIDEBAR_ID} className={cn("no-print", styles.sidebar)}>
      {/* The header names; the rail already switches spaces, so this box repeats no link. Until the page knows its
          subject the lines keep their room, so nothing moves when the names arrive. */}
      <div className={styles.sidebarHeader}>
        <span className={styles.mark} aria-hidden="true">{navigation.icon}</span>
        <span className={styles.itemText} aria-busy={navigation.pending || undefined}>
          <span className={cn(styles.itemLabel, navigation.pending && styles.pendingLine)}>
            {navigation.pending ? "\u00a0" : navigation.title ?? navigation.label}
          </span>
          <span className={cn(styles.itemDescription, navigation.pending && styles.pendingLine)}>
            {navigation.pending ? "\u00a0" : navigation.subtitle || tenantName || "MergeOne"}
          </span>
        </span>
      </div>

      <nav aria-label={navigation.label} className={styles.sidebarNav}>
        <ul className={styles.sidebarList}>
          {navigation.items.map(item => <SidebarItem key={item.id} item={item} baseId={baseId} />)}
        </ul>
      </nav>
    </div>
  );
}

function SidebarItem({ item, baseId }: { item: PageNavigationItem; baseId: string }) {
  const key = item.id.replace(/[^a-z0-9]+/giu, "-");
  const descriptionId = item.description ? `${baseId}-${key}-description` : null;
  const countId = item.count ? `${baseId}-${key}-count` : null;
  const describedBy = [countId, descriptionId].filter(Boolean).join(" ") || undefined;
  return (
    // The link holds the item's name only, so its accessible name is its visible text; the line under it describes
    // it. The link's area stretches over the whole row, which stays one target.
    <li className={styles.sidebarItem} data-active={(item.active ?? item.current) || undefined}>
      <span className={styles.mark} aria-hidden="true">{item.icon}</span>
      <span className={styles.itemText}>
        <Link
          href={item.href}
          prefetch={false}
          aria-describedby={describedBy}
          aria-current={item.current ? "page" : undefined}
          title={item.title}
          className={cn(styles.itemLabel, styles.sidebarLink)}
          onNavigate={pageNavigationLinkHandler(item)}
        >
          {item.label}
        </Link>
        {item.description ? <span id={descriptionId!} className={styles.itemDescription}>{item.description}</span> : null}
      </span>
      {item.count ? (
        <>
          <span className={styles.count} aria-hidden="true">{item.count}</span>
          <span id={countId!} hidden>{item.countLabel ?? String(item.count)}</span>
        </>
      ) : null}
    </li>
  );
}

/**
 * The page's navigation as the first group of the compact menu, where the sidebar folds under 64rem. Its current item
 * is the only one marked in the menu, as in the sidebar.
 */
export function PageNavigationMenuGroup({ navigation, onClose, onSwitched }: {
  navigation: PageNavigation;
  /** Any click on an item closes the menu, as a space's page does. */
  onClose: (restoreFocus: boolean) => void;
  /** An item switched the page in place (its `onSelect`): the focus goes to what it shows. */
  onSwitched: () => void;
}) {
  const baseId = useId();
  return (
    <div role="group" aria-labelledby={`${baseId}-title`} className={styles.menuGroup}>
      <p id={`${baseId}-title`} className="px-4 font-semibold wrap-anywhere">
        {navigation.pending ? navigation.label : navigation.title ?? navigation.label}
      </p>
      {navigation.items.map(item => {
        const countId = item.count ? `${baseId}-${item.id.replace(/[^a-z0-9]+/giu, "-")}-count` : undefined;
        const select = pageNavigationLinkHandler(item);
        return (
          <Link
            key={item.id}
            href={item.href}
            prefetch={false}
            className={cn(buttonVariants({ variant: "ghost" }), styles.menuItem)}
            aria-current={item.current ? "page" : undefined}
            aria-describedby={countId}
            data-active={(item.active ?? item.current) || undefined}
            onClick={() => onClose(Boolean(item.current))}
            onNavigate={select ? (event) => {
              let switched = false;
              select({ preventDefault: () => { switched = true; event.preventDefault(); } });
              if (switched) onSwitched();
            } : undefined}
          >
            {item.icon}
            <span>{item.label}</span>
            {countId ? (
              <>
                <span className={styles.count} aria-hidden="true">{item.count}</span>
                <span id={countId} hidden>{item.countLabel ?? item.count}</span>
              </>
            ) : null}
          </Link>
        );
      })}
    </div>
  );
}
