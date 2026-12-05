"use client"

import { ChevronRight } from "lucide-react"
import * as React from "react"

import { cn } from "@/lib/utils"

type DisclosureProps = Omit<React.ComponentProps<"div">, "children" | "title"> & {
  /** What the row opens, said as a noun: « Historique de la liste », « Plans écartés ». */
  label: React.ReactNode
  /** How many things it holds, in meta type after the label: « 3 », « 4 révisions ». */
  count?: React.ReactNode
  /** Controlled: the row's state, and the change it asks for. Without them it keeps its own state. */
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  /** The trigger's test id, for journeys that open the row. */
  triggerTestId?: string
  contentClassName?: string
  children: React.ReactNode
}

/**
 * A quiet row that opens what a page keeps folded: its chevron, its label and its count on one 44 px line, the content
 * under it on a hairline. The content stays in the document while folded (`hidden`), so a search of the page and a
 * test still find it; the trigger says its state (`aria-expanded`) and what it opens (`aria-controls`).
 */
export function Disclosure({ label, count, open: openProp, defaultOpen = false, onOpenChange, triggerTestId,
  contentClassName, className, children, ...props }: Readonly<DisclosureProps>) {
  const [ownOpen, setOwnOpen] = React.useState(defaultOpen)
  const open = openProp ?? ownOpen
  const contentId = React.useId()
  const toggle = () => {
    if (openProp === undefined) setOwnOpen(!open)
    onOpenChange?.(!open)
  }
  return (
    <div data-slot="disclosure" data-open={open ? "" : undefined} className={cn("min-w-0", className)} {...props}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        data-testid={triggerTestId}
        onClick={toggle}
        className={cn(
          "flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 rounded-control text-start text-sm text-muted-foreground",
          "hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          open && "text-foreground",
        )}
      >
        <ChevronRight aria-hidden="true"
          className={cn("size-4 shrink-0 motion-safe:transition-transform motion-safe:duration-120", open && "rotate-90")} />
        <span className="min-w-0">{label}</span>
        {/* The space separates the label from its count in the button's name; the flex row ignores it. */}
        {count !== undefined && count !== null ? <>{" "}<span className="typo-meta shrink-0">{count}</span></> : null}
      </button>
      <div id={contentId} hidden={!open} data-slot="disclosure-content"
        className={cn("min-w-0 border-t border-border-subtle pt-4 pb-2", contentClassName)}>
        {children}
      </div>
    </div>
  )
}
