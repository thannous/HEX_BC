"use client";

import type { ReactNode } from "react";
import { EllipsisIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * The « … » button next to a list page's primary action: imports, models, history and links of the page, grouped
 * in its menu. The page gives the menu's groups and items.
 */
export function PageActionsMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        className={buttonVariants({ variant: "outline", size: "icon-lg", className: "size-11" })}
      >
        <EllipsisIcon aria-hidden="true" className="size-5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80! max-w-[calc(100vw-2rem)] p-2" sideOffset={8}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
