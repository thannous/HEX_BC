"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { EllipsisIcon } from "lucide-react";

import { buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/** One action of a row: what it runs, or where it leads. */
export type RowAction = {
  label: string;
  /** A lucide icon: `<PencilIcon />`. */
  icon: ReactNode;
  /** Red, and moved after the others under a line. */
  destructive?: boolean;
  disabled?: boolean;
} & ({ onSelect: () => void; href?: never } | { href: string; onSelect?: never });

export type RowActionsMenuProps = {
  /** An entry that does not apply to the row is `false` or `null`. No entry left, no button. */
  actions: ReadonlyArray<RowAction | false | null | undefined>;
  /** Not available for now (the row is being saved). */
  disabled?: boolean;
} & (
  /** What the row is: the button is named « Actions pour {name} ». */
  | { name: string; label?: never }
  /** The button's whole accessible name, to keep one already in use. */
  | { label: string; name?: never }
);

function RowActionItem({ action }: { action: RowAction }) {
  return (
    <DropdownMenuItem
      className="min-h-10"
      variant={action.destructive ? "destructive" : "default"}
      disabled={action.disabled}
      onSelect={action.onSelect}
      render={action.href === undefined ? undefined : <Link href={action.href} />}
    >
      <span aria-hidden="true" className="contents">{action.icon}</span>
      {action.label}
    </DropdownMenuItem>
  );
}

/**
 * The « … » menu at the end of a table row: every action of the row but the one it may show.
 *
 * Closing the menu unmounts its content. So a piece that carries its own dialog or form never goes in it: render that
 * piece OUTSIDE the menu, keep its open state in the parent, and let the action's `onSelect` open it.
 */
export function RowActionsMenu({ actions, disabled, name, label = `Actions pour ${name}` }: Readonly<RowActionsMenuProps>) {
  const shown = actions.filter((action): action is RowAction => Boolean(action));
  const usual = shown.filter((action) => !action.destructive);
  const destructive = shown.filter((action) => action.destructive);
  if (shown.length === 0) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        disabled={disabled}
        className={buttonVariants({ variant: "ghost", size: "icon-sm", className: "pointer-coarse:size-11" })}
      >
        <EllipsisIcon aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-max max-w-[min(20rem,calc(100vw-2rem))] min-w-52 p-2">
        {usual.map((action) => <RowActionItem key={action.label} action={action} />)}
        {usual.length > 0 && destructive.length > 0 ? <DropdownMenuSeparator /> : null}
        {destructive.map((action) => <RowActionItem key={action.label} action={action} />)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
