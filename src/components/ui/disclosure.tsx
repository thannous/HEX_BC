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
  /**
   * False while there is nothing to fold away: the content shows in place, without the row or its hairline, and stays
   * mounted (its focus, its state) when the row is offered again. True by default.
   */
  folds?: boolean
  /** The trigger's test id, for journeys that open the row. */
  triggerTestId?: string
  contentClassName?: string
  children: React.ReactNode
}

/**
 * A quiet row that opens what a page keeps folded: its chevron, its label and its count on one 44 px line, the content
 * under it on a hairline. The content stays in the document while folded, `hidden="until-found"`, as a native `details`
 * would: the browser's find in page reaches it and opens the row on a match (`beforematch`), the row's state following;
 * where the browser lacks it, the content is plainly hidden. The trigger says its state (`aria-expanded`) and what it
 * opens (`aria-controls`). Controlled, `onOpenChange(true)` follows such a match and the owner opens the row. A row that
 * folds by itself (`folds` or `open` changed by its owner) while the focus is in its content gives the focus to its own
 * button: the person is told where they are and can open it again.
 */
export function Disclosure({ label, count, open: openProp, defaultOpen = false, onOpenChange, folds = true, triggerTestId,
  contentClassName, className, children, ...props }: Readonly<DisclosureProps>) {
  const [ownOpen, setOwnOpen] = React.useState(defaultOpen)
  const open = !folds || (openProp ?? ownOpen)
  const contentId = React.useId()
  const content = React.useRef<HTMLDivElement>(null)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const change = (next: boolean) => {
    if (openProp === undefined) setOwnOpen(next)
    onOpenChange?.(next)
  }
  const toggle = () => change(!open)
  const found = React.useEffectEvent(() => change(true))
  // React writes `hidden` as a boolean: the server's markup hides the folded content, and before the first paint it is
  // made findable. The browser shows a match itself (removing the attribute), then says so.
  React.useLayoutEffect(() => {
    if (open) return
    const element = content.current
    element?.setAttribute("hidden", "until-found")
    // Still the active element until the browser next renders: hand the focus over before it falls to the page.
    if (element?.contains(document.activeElement)) trigger.current?.focus()
  }, [open])
  React.useEffect(() => {
    const element = content.current
    if (!element) return
    const onMatch = () => found()
    element.addEventListener("beforematch", onMatch)
    return () => element.removeEventListener("beforematch", onMatch)
  }, [])
  return (
    <div data-slot="disclosure" data-open={open ? "" : undefined} className={cn("min-w-0", className)} {...props}>
      {folds ? <button
        ref={trigger}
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
      </button> : null}
      {/* The hairline and the room are the inner box's: a findable folded box keeps its own border and padding. */}
      <div ref={content} id={contentId} hidden={!open} className="min-w-0">
        <div data-slot="disclosure-content"
          className={folds ? cn("min-w-0 border-t border-border-subtle pt-4 pb-2", contentClassName) : "min-w-0"}>
          {children}
        </div>
      </div>
    </div>
  )
}
