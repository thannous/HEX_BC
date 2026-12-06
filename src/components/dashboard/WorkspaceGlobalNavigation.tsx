"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

/**
 * The rail, from 64rem: one icon per group, leading to the group's first page (the sidebar lists the group's pages),
 * and at its foot what belongs to the member rather than to a space: the account.
 */
export function WorkspaceGlobalNavigation({ groups, pathname, activeKey, foot }: {
  groups: NavGroup[];
  pathname: string;
  activeKey: string | null;
  foot?: React.ReactNode;
}) {
  return (
    <div className={cn("no-print", styles.rail)}>
      <nav className={styles.navigation} aria-label="Navigation globale">
        {groups.map((group) => {
          const [first] = group.items;
          if (!first) return null;
          const active = group.key === activeKey;
          return (
            <Tooltip key={group.key} type="label">
              <TooltipTrigger
                render={
                  <Link
                    href={first.href}
                    prefetch={false}
                    aria-label={group.label}
                    aria-current={isDashboardNavPage(pathname, first.href, first.navId) ? "page" : undefined}
                    data-active={active || undefined}
                    className={cn(styles.railItem, active && styles.active)}
                  />
                }
              >
                {group.icon}
              </TooltipTrigger>
              <TooltipContent side="right">{group.label}</TooltipContent>
            </Tooltip>
          );
        })}
      </nav>
      {/* Out of the banner, the account keeps a landmark of its own: a screen reader still lists it among the page's. */}
      {foot ? <section className={styles.railFoot} aria-label="Compte">{foot}</section> : null}
    </div>
  );
}
