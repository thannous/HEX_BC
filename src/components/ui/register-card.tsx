import * as React from "react"

import { cn } from "@/lib/utils"

/** The title line: its title, then its fact and its controls. A card without a title has no title line. */
type RegisterCardTitleLine =
  | {
    /** The card's title, Geist 18 / 600; it names the section. */
    title: React.ReactNode
    /** A muted fact at the end of the title line, in meta type: « 8 postes », « 3 ouverts ». */
    fact?: React.ReactNode
    /** Controls at the end of the title line (a search field, a quiet link), after the fact. */
    actions?: React.ReactNode
  }
  /** Without a title, the card belongs to a section named above it (a `JourneySectionHeader`), which holds its facts and actions. */
  | { title?: undefined; fact?: never; actions?: never }

export type RegisterCardProps = Omit<React.ComponentProps<"section">, "title"> & RegisterCardTitleLine & {
  /** The card's foot, under a hairline: its quiet actions and counts. */
  footer?: React.ReactNode
  /**
   * The content reaches the card's edges: a `.register-table` lines its outer columns up with the title by itself.
   * Without it, the content sits inside the card's 24 px inset.
   */
  flush?: boolean
  headingLevel?: 2 | 3
}

/**
 * A « posée » card of the synthèse register: paper, hairline, radius 16, no shadow, its title and fact on the first
 * line. Its section is named by the title.
 */
export function RegisterCard({
  title,
  fact,
  actions,
  footer,
  flush = false,
  headingLevel = 2,
  className,
  children,
  ...props
}: Readonly<RegisterCardProps>) {
  const headingId = React.useId()
  const Heading = headingLevel === 3 ? "h3" : "h2"
  return (
    <section
      data-slot="register-card"
      aria-labelledby={title ? headingId : undefined}
      className={cn(
        "flex min-w-0 flex-col rounded-card border border-border bg-surface",
        flush ? "pt-6" : "p-6",
        flush && !footer && "pb-2",
        className,
      )}
      {...props}
    >
      {title ? (
        <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", flush ? "px-6 pb-2" : "pb-4")}>
          <Heading id={headingId} className="min-w-0 text-lg leading-snug font-semibold text-foreground">
            {title}
          </Heading>
          {fact || actions ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              {fact ? <span className="typo-meta">{fact}</span> : null}
              {actions}
            </div>
          ) : null}
        </div>
      ) : null}
      {children}
      {footer ? (
        <div
          data-slot="register-card-footer"
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border-subtle",
            flush ? "px-6 py-2" : "-mx-6 -mb-6 mt-4 px-6 py-2",
          )}
        >
          {footer}
        </div>
      ) : null}
    </section>
  )
}

/**
 * A table that may be wider than its card: it scrolls inside the card, named for assistive technologies and
 * reachable by keyboard. Give the first column `data-sticky="start"` so it stays in view. Positioned, so what a cell
 * places absolutely (a visually hidden label) scrolls and clips with the table instead of widening the page.
 */
export function RegisterTableScroll({ label, className, children }: Readonly<{
  label: string
  className?: string
  children: React.ReactNode
}>) {
  return (
    <div
      data-slot="register-table-scroll"
      role="region"
      aria-label={label}
      tabIndex={0}
      className={cn("relative min-w-0 overflow-x-auto overscroll-x-contain focus-visible:outline-offset-[-2px]", className)}
    >
      {children}
    </div>
  )
}

/**
 * One muted sentence in a card instead of its table: nothing on the period, a failed load. As tall as a table row,
 * so an empty block keeps its rhythm.
 */
export function RegisterCardNote({ children, flush = true, className, ...props }: Readonly<
  React.ComponentProps<"p"> & { flush?: boolean }
>) {
  return (
    <p
      data-slot="register-card-note"
      className={cn(
        "flex min-h-11 items-center border-t border-border-subtle text-sm text-muted-foreground",
        flush && "px-6",
        className,
      )}
      {...props}
    >
      {children}
    </p>
  )
}
