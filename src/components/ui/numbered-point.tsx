import type * as React from "react"

import { cn } from "@/lib/utils"

export type NumberSignState = "todo" | "current" | "done"

/**
 * The 24 px numbered circle of the boards: a point to treat, a step of a path. The current step is ringed in ink, a done
 * one is filled with ink and carries the validated check. Decorative: the title beside it says what it is, and a done
 * step says so in words (`doneLabel`) for assistive technologies.
 */
export function NumberSign({ value, state = "todo", doneLabel, className }: Readonly<{
  value: number
  state?: NumberSignState
  /** Read instead of the check of a done step, e.g. « fait ». */
  doneLabel?: string
  className?: string
}>) {
  return (
    <span
      data-slot="number-sign"
      data-state={state}
      className={cn(
        "grid size-6 shrink-0 place-items-center rounded-full border font-mono text-micro tabular-nums",
        state === "done" ? "border-brand-ink bg-brand-ink text-brand-canvas"
          : state === "current" ? "border-brand-ink text-foreground"
            : "border-border-strong text-muted-foreground",
        className,
      )}
    >
      {state === "done" ? (
        <>
          <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"
            className="size-3.5 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]">
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
          {doneLabel ? <span className="sr-only">{doneLabel}</span> : null}
        </>
      ) : <span aria-hidden="true">{value}</span>}
    </span>
  )
}

type NumberedPointProps = {
  number: number
  /** What the point is about, in a few words. In a fieldset it is the legend, so it names the group of choices. */
  title: React.ReactNode
  /** Its tag beside the title: « À trancher », « Tranché ». */
  tag?: React.ReactNode
  state?: NumberSignState
  /** Read for a done point instead of its check: « fait ». */
  doneLabel?: string
  /** A fieldset when the point holds the choices that settle it. */
  as?: "div" | "fieldset" | "li"
  children?: React.ReactNode
  className?: string
} & Omit<React.HTMLAttributes<HTMLElement>, "title">

/**
 * A numbered point of a list, as the board's « Points à traiter »: its number, its title and tag, and under them what
 * explains or settles it, aligned on the title. Siblings are separated by a hairline and 16 px.
 */
export function NumberedPoint({ number, title, tag, state = "todo", doneLabel, as = "div", children, className, ...props }:
  Readonly<NumberedPointProps>) {
  const Element = as
  // The spaces keep the accessible name in words (« Page 2 À trancher »); a flex row does not draw them.
  const heading = (
    <>
      <NumberSign value={number} state={state} doneLabel={doneLabel} />{" "}
      <span className="min-w-0 font-medium text-foreground">{title}</span>
      {tag ? <>{" "}{tag}</> : null}
    </>
  )
  const headingClass = "flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-0 text-sm"
  return (
    <Element
      data-slot="numbered-point"
      className={cn(
        "m-0 block min-w-0 border-0 p-0 [&+[data-slot=numbered-point]]:border-t [&+[data-slot=numbered-point]]:border-border-subtle [&+[data-slot=numbered-point]]:pt-4",
        className,
      )}
      {...props}
    >
      {/* A floated legend lays out as the first line of the fieldset, not over its border. */}
      {as === "fieldset" ? <legend className={cn("float-left", headingClass)}>{heading}</legend>
        : <div className={headingClass}>{heading}</div>}
      {children ? <div className="clear-left flex min-w-0 flex-col gap-2 pt-2 ps-9 text-sm">{children}</div> : null}
    </Element>
  )
}
