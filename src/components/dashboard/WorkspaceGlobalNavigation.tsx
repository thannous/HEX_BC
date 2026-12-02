"use client";

import { ChevronDownIcon } from "lucide-react";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { NavGroup } from "@/lib/navigation/build-nav-groups";
import { isDashboardNavItemActive, isDashboardNavPage } from "@/lib/navigation/dashboard-nav-active";
import { cn } from "@/lib/utils";

import styles from "../DashboardShell.module.css";

export function WorkspaceGlobalNavigation({ groups, pathname }: {
  groups: NavGroup[];
  pathname: string;
}) {
  return (
    <nav className={styles.navigation} aria-label="Navigation globale">
      {groups.map((group) => {
        const [first, ...others] = group.items;
        const isCurrent = (item: typeof first) => isDashboardNavPage(pathname, item.href, item.navId);
        const active = group.items.some(item => isDashboardNavItemActive(pathname, item.href, item.navId));
        const isAffaires = group.key === "affaires";
        const hasLanding = isAffaires || (group.items.length === 1 && group.key !== "administration");
        const menuItems = hasLanding ? others : group.items;

        return (
          <div className={cn(styles.navGroup, active && styles.active)} key={group.key}>
            {hasLanding && (
              <Link
                className={cn(buttonVariants({ variant: "ghost" }), styles.navItem)}
                href={first.href}
                aria-current={isCurrent(first) ? "page" : undefined}
                prefetch={false}
              >
                {group.label}
              </Link>
            )}
            {menuItems.length > 0 && (
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger
                  render={<Button variant="ghost" />}
                  className={cn(styles.navItem, isAffaires && styles.split)}
                  aria-label={isAffaires ? "Autres pages Affaires" : undefined}
                >
                  {!isAffaires && group.label}
                  <ChevronDownIcon aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent className="w-max min-w-44 max-w-[calc(100vw-1rem)]" aria-label={group.label}>
                  {menuItems.map(item => (
                    <DropdownMenuItem
                      key={item.navId ?? item.href}
                      className="min-h-11 whitespace-normal wrap-anywhere"
                      render={<Link href={item.href} prefetch={false} aria-current={isCurrent(item) ? "page" : undefined} />}
                      nativeButton={false}
                    >
                      {item.icon}
                      {item.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        );
      })}
    </nav>
  );
}
