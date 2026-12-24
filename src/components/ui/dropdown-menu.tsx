"use client"

import * as React from "react"
import * as MenuPrimitive from "@ui-sdk/react/menu"

import { cn } from "@/lib/utils"
import { focusTarget, type FocusTarget } from "@/components/ui/focus-target"
import { PopupScope, usePopupContainer } from "@/components/ui/popup-container"
import { ChevronRightIcon, CheckIcon } from "lucide-react"

function DropdownMenu({ container, ...props }: React.ComponentProps<typeof MenuPrimitive.Menu>) {
  return <MenuPrimitive.Menu container={usePopupContainer(container)} {...props} />
}

function DropdownMenuTrigger({ ...props }: React.ComponentProps<typeof MenuPrimitive.MenuTrigger>) {
  return <MenuPrimitive.MenuTrigger {...props} />
}

/** An area, often one control, that opens the menu at a right-click, a long press, Shift+F10 or the context-menu key. */
function DropdownMenuContextTrigger({ ...props }: React.ComponentProps<typeof MenuPrimitive.MenuContextTrigger>) {
  return <MenuPrimitive.MenuContextTrigger {...props} />
}

function DropdownMenuContent({
  align = "start",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  className,
  finalFocus,
  ref,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.MenuContent>, "finalFocus"> & {
  finalFocus?: FocusTarget
}) {
  // UI SDK opens the menu in the top layer: no z-index.
  return (
    <PopupScope contentRef={ref}>{(content) => (
    <MenuPrimitive.MenuContent
      ref={content}
      finalFocus={focusTarget(finalFocus)}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      className={cn("max-h-(--available-height) w-(--anchor-width) min-w-32 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-control bg-popover p-1 text-popover-foreground shadow-dropdown duration-100 outline-none data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:overflow-hidden data-closed:fade-out-0 data-closed:zoom-out-95", className )}
      {...props}
    />
    )}</PopupScope>
  )
}

function DropdownMenuGroup({ ...props }: React.ComponentProps<typeof MenuPrimitive.MenuGroup>) {
  return <MenuPrimitive.MenuGroup {...props} />
}

function DropdownMenuLabel({
  className,
  inset,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.MenuGroupLabel> & {
  inset?: boolean
}) {
  return (
    <MenuPrimitive.MenuGroupLabel
      data-inset={inset}
      className={cn(
        "px-2 py-1 text-xs font-medium text-muted-foreground data-inset:pl-8",
        className
      )}
      {...props}
    />
  )
}

/**
 * An item runs through `onSelect`, by pointer, keyboard or agent, and never while disabled. `onClick` is left out
 * on purpose: a click handler still fires on a disabled item and misses the keyboard.
 */
function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.MenuItem>, "onClick"> & {
  inset?: boolean
  variant?: "default" | "destructive"
}) {
  return (
    <MenuPrimitive.MenuItem
      data-inset={inset}
      data-variant={variant}
      className={cn(
        "group/dropdown-menu-item relative flex cursor-default items-center gap-2 rounded-control px-2 py-1 text-sm pointer-coarse:min-h-11 outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-8 data-[variant=destructive]:text-destructive data-[variant=destructive]:focus:bg-destructive/10 data-[variant=destructive]:focus:text-destructive dark:data-[variant=destructive]:focus:bg-destructive/20 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-[variant=destructive]:*:[svg]:text-destructive",
        className
      )}
      {...props}
    />
  )
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof MenuPrimitive.MenuSub>) {
  return <MenuPrimitive.MenuSub {...props} />
}

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.MenuSubTrigger>, "children"> & {
  children?: React.ReactNode
  inset?: boolean
}) {
  return (
    <MenuPrimitive.MenuSubTrigger
      data-inset={inset}
      className={cn(
        "flex cursor-default items-center gap-2 rounded-control px-2 py-1 text-sm pointer-coarse:min-h-11 outline-hidden select-none focus:bg-accent focus:text-accent-foreground not-data-[variant=destructive]:focus:**:text-accent-foreground data-inset:pl-8 data-open:bg-accent data-open:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon className="ml-auto" />
    </MenuPrimitive.MenuSubTrigger>
  )
}

function DropdownMenuSubContent({
  align = "start",
  alignOffset = -3,
  side = "end",
  sideOffset = 0,
  className,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.MenuSubContent>) {
  return (
    <MenuPrimitive.MenuSubContent
      className={cn("max-h-(--available-height) w-auto min-w-[96px] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-control bg-popover p-1 text-popover-foreground shadow-dropdown duration-100 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95", className )}
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      {...props}
    />
  )
}

function DropdownMenuCheckboxItem({
  className,
  children,
  checked,
  inset,
  value,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.MenuCheckboxItem>, "children" | "value"> & {
  children?: React.ReactNode
  inset?: boolean
  value?: string
}) {
  const id = React.useId()

  return (
    <MenuPrimitive.MenuCheckboxItem
      value={value ?? id}
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-control py-1 pr-8 pl-2 text-sm pointer-coarse:min-h-11 outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      checked={checked}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-checkbox-item-indicator"
      >
        <MenuPrimitive.MenuItemIndicator>
          <CheckIcon
          />
        </MenuPrimitive.MenuItemIndicator>
      </span>
      {children}
    </MenuPrimitive.MenuCheckboxItem>
  )
}

function DropdownMenuRadioGroup({ ...props }: React.ComponentProps<typeof MenuPrimitive.MenuRadioGroup>) {
  return <MenuPrimitive.MenuRadioGroup {...props} />
}

function DropdownMenuRadioItem({
  className,
  children,
  inset,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.MenuRadioItem>, "children"> & {
  children?: React.ReactNode
  inset?: boolean
}) {
  return (
    <MenuPrimitive.MenuRadioItem
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-control py-1 pr-8 pl-2 text-sm pointer-coarse:min-h-11 outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-inset:pl-8 data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      <span
        className="pointer-events-none absolute right-2 flex items-center justify-center"
        data-slot="dropdown-menu-radio-item-indicator"
      >
        <MenuPrimitive.MenuItemIndicator>
          <CheckIcon
          />
        </MenuPrimitive.MenuItemIndicator>
      </span>
      {children}
    </MenuPrimitive.MenuRadioItem>
  )
}

/**
 * One choice among several that also runs when it is already the chosen one (a filter cleared, a sort flipped).
 * A radio item only reports a change, so this is a plain item, run through `onSelect`, that marks the chosen
 * one with `aria-current` since a `menuitem` takes no `aria-checked`.
 */
function DropdownMenuChoiceItem({
  className,
  children,
  checked,
  ...props
}: Omit<React.ComponentProps<typeof MenuPrimitive.MenuItem>, "children" | "onClick"> & {
  children?: React.ReactNode
  checked: boolean
}) {
  return (
    <MenuPrimitive.MenuItem
      aria-current={checked ? "true" : undefined}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-control py-1 pr-8 pl-2 text-sm pointer-coarse:min-h-11 outline-hidden select-none focus:bg-accent focus:text-accent-foreground focus:**:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className
      )}
      {...props}
    >
      {checked ? (
        <span className="pointer-events-none absolute right-2 flex items-center justify-center">
          <CheckIcon aria-hidden="true" />
        </span>
      ) : null}
      {children}
    </MenuPrimitive.MenuItem>
  )
}

function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.MenuSeparator>) {
  return (
    <MenuPrimitive.MenuSeparator
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function DropdownMenuShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-focus/dropdown-menu-item:text-accent-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContextTrigger,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuChoiceItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
}
