"use client";

import { useId } from "react";
import { ChevronLeft } from "lucide-react";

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
 * The sidebar: what the list belongs to, then its items. A space's sidebar names the space in a header box, and each
 * item shows its mark, its name and one line saying what it holds. A subject's (an affaire, `subject`) follows the
 * board: the way back to its list, its name and client as plain text, then its sections as plain rows, each with its
 * icon and, where the page knows it, a figure at its end; their descriptions are read out, not shown.
 */
export function AppSidebar({ navigation, tenantName, hidden = false }: {
  navigation: PageNavigation;
  tenantName: string | null;
  /** The member folded the left columns: out of the screen and of the accessibility tree, its state kept. */
  hidden?: boolean;
}) {
  const baseId = useId();
  const subject = navigation.subject === true;
  return (
    <div id={APP_SIDEBAR_ID} className={cn("no-print", styles.sidebar)} hidden={hidden} data-subject={subject || undefined}>
      {navigation.back ? (
        <Link href={navigation.back.href} prefetch={false} className={styles.sidebarBack}>
          <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
          {navigation.back.label}
        </Link>
      ) : null}
      {/* The header names; the rail already switches spaces, so it repeats no link. Until the page knows its subject
          the lines keep their room, so nothing moves when the names arrive. */}
      <div className={subject ? styles.subjectHeader : styles.sidebarHeader}>
        {subject ? null : <span className={styles.mark} aria-hidden="true">{navigation.icon}</span>}
        <span className={styles.itemText} aria-busy={navigation.pending || undefined}>
          <span className={cn(subject ? styles.subjectTitle : styles.itemLabel, navigation.pending && styles.pendingLine)}>
            {navigation.pending ? "\u00a0" : navigation.title ?? navigation.label}
          </span>
          <span className={cn(styles.itemDescription, navigation.pending && styles.pendingLine)}>
            {navigation.pending ? "\u00a0" : navigation.subtitle || tenantName || "MergeOne"}
          </span>
        </span>
      </div>

      <nav aria-label={navigation.label} className={styles.sidebarNav}>
        <ul className={styles.sidebarList}>
          {navigation.items.map(item => <SidebarItem key={item.id} item={item} baseId={baseId} subject={subject} />)}
        </ul>
      </nav>
    </div>
  );
}

function SidebarItem({ item, baseId, subject }: { item: PageNavigationItem; baseId: string; subject: boolean }) {
  const key = item.id.replace(/[^a-z0-9]+/giu, "-");
  const descriptionId = item.description ? `${baseId}-${key}-description` : null;
  const countId = item.count ? `${baseId}-${key}-count` : null;
  const metaId = item.meta ? `${baseId}-${key}-meta` : null;
  const describedBy = [countId, metaId, descriptionId].filter(Boolean).join(" ") || undefined;
  return (
    // The link holds the item's name only, so its accessible name is its visible text; the line under it describes
    // it. The link's area stretches over the whole row, which stays one target.
    <li className={cn(styles.sidebarItem, subject && styles.subjectItem)} data-active={(item.active ?? item.current) || undefined}
      data-separated={item.separated || undefined}>
      <span className={subject ? styles.subjectMark : styles.mark} aria-hidden="true">{item.icon}</span>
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
        {item.description ? (
          <span id={descriptionId!} className={styles.itemDescription} hidden={subject}>{item.description}</span>
        ) : null}
      </span>
      {item.count ? (
        <>
          <span className={styles.count} aria-hidden="true">{item.count}</span>
          <span id={countId!} hidden>{item.countLabel ?? String(item.count)}</span>
        </>
      ) : null}
      {item.meta ? (
        <>
          <span className={styles.itemMeta} aria-hidden="true">{item.meta}</span>
          <span id={metaId!} hidden>{item.metaLabel ?? item.meta}</span>
        </>
      ) : null}
    </li>
  );
}

/**
 * The page's navigation as the first group of the « Menu », where the sidebar folds under 64rem: its way back first,
 * then its items. Its current item is the only one marked in the menu, as in the sidebar.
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
      {navigation.back ? (
        <Link href={navigation.back.href} prefetch={false} className={cn(buttonVariants({ variant: "ghost" }), styles.menuItem)}
          onClick={() => onClose(false)}>
          <ChevronLeft aria-hidden="true" strokeWidth={1.75} />
          <span>{navigation.back.label}</span>
        </Link>
      ) : null}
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
