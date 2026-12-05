"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

/** The rail, from 64rem: one icon per group, leading to the group's first page. The sidebar lists the group's pages. */
export function WorkspaceGlobalNavigation({ groups, pathname, activeKey }: {
  groups: NavGroup[];
  pathname: string;
  activeKey: string | null;
}) {
  return (
    <nav className={cn("no-print", styles.navigation)} aria-label="Navigation globale">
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
  );
}
