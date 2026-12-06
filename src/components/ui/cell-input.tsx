import type * as React from "react"

import { cn } from "@/lib/utils"

/**
 * A text field that reads as a cell of a `.register-table`: no box at rest, the field's hairline under the pointer,
 * the focus ring on focus. Its text lines up with the column header, the box reaching into the cell's padding. A
 * long value is cut with an ellipsis at rest (whole in the title) and, focused, the field grows over its neighbours to
 * show it whole where the browser can size a field to its content. Name it with `aria-label`: the column header is its
 * visible label.
 *
 * `fit` makes the column at least as wide as the value, so the cell reads whole at rest: in an auto-layout table the
 * other columns give way. `fitClassName` styles the hidden copy that holds that width; hide it (a container query on
 * the card) where the table is too narrow to give the value its width, and the field truncates again.
 */
export function CellInput({ className, value, title, fit = false, fitClassName, ...props }: Readonly<
  Omit<React.ComponentProps<"input">, "value"> & { value: string; fit?: boolean; fitClassName?: string }
>) {
  const input = (
    <input
      data-slot="cell-input"
      value={value}
      title={title ?? (value || undefined)}
      className={cn(
        fit ? "col-start-1 row-start-1 w-full" : "-mx-1 w-[calc(100%+0.5rem)]",
        "h-8 min-w-0 truncate rounded-tag border border-transparent bg-transparent px-1 text-inherit text-foreground",
        "outline-none placeholder:text-subtle-foreground hover:border-border",
        "focus-visible:relative focus-visible:z-2 focus-visible:w-auto focus-visible:min-w-[calc(100%+0.5rem)] focus-visible:max-w-[min(36rem,80vw)]",
        "focus-visible:border-primary focus-visible:bg-surface focus-visible:ring-3 focus-visible:ring-primary/15",
        "focus-visible:field-sizing-content focus-visible:outline-none",
        fit && "focus-visible:min-w-full",
        "disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger",
        "motion-safe:transition-[border-color,background-color] motion-safe:duration-120",
        className,
      )}
      {...props}
    />
  )
  if (!fit) return input
  return (
    <span data-slot="cell-input-fit" className="-mx-1 grid">
      {/* Same box and text as the field, no height: only its width counts, the width of the whole value. */}
      <span
        aria-hidden="true"
        data-slot="cell-input-fit-copy"
        className={cn("invisible col-start-1 row-start-1 h-0 border-x border-transparent px-1 whitespace-pre", fitClassName)}
      >
        {value}
      </span>
      {input}
    </span>
  )
}
