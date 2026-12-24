"use client";

import type { ReactNode } from "react";
import { ChevronDownIcon, EllipsisIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";

/**
 * The menu next to a page's primary action: imports, models, history and links of the page, grouped. The page gives
 * the menu's groups and items. A « … » by default; with `showText`, a button that reads « Plus », as soon as the menu
 * holds an action of the work and not only exports or links.
 *
 * Closing the menu unmounts its content: a piece that carries its own dialog or form is rendered OUTSIDE the menu, its
 * open state in the parent, and the item's `onSelect` opens it.
 */
export function PageActionsMenu({ label, showText = false, size = "md", children }: {
  /** The button's accessible name: « Ouvrir les actions du catalogue ». With `showText`, « Plus · {label} ». */
  label: string;
  showText?: boolean;
  /** The height of the buttons beside it: « sm » in a row of small ones, inside the page. */
  size?: "sm" | "md";
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={showText ? `Plus · ${label}` : label}
        className={showText
          ? buttonVariants({ variant: "outline", size, className: "pointer-coarse:min-h-11" })
          : buttonVariants({ variant: "outline", size: "icon", className: "pointer-coarse:size-11" })}
      >
        {showText ? <>Plus<ChevronDownIcon aria-hidden="true" className="size-4" /></>
          : <EllipsisIcon aria-hidden="true" className="size-4" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max max-w-[min(20rem,calc(100vw-2rem))] min-w-56 p-2" sideOffset={8}>
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
