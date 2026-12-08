"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/** Whether the browser sizes a textarea to its text itself (CSS `field-sizing: content`). */
const sizesItself = () => typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("field-sizing", "content")

/**
 * A one-line text that reads as a cell of a `.register-table`, like CellInput, but wraps instead of being cut: a long
 * value (a bible designation) reads whole at rest on as many lines as it needs, and its column can give way to its
 * neighbours. Enter adds no line (except while an input method composes), and a line break typed or pasted becomes a
 * space. Name it with `aria-label`.
 *
 * A native textarea sized by CSS `field-sizing: content`, like the kit's Textarea. UI SDK's Textarea (`autoResize`) is
 * not used here: it pulls its textarea primitive into the shared input module every page loads, and the affaires hub
 * would go over its JS budget. Where the browser does not size the field itself, its height is measured from its text
 * when the value or the width changes, borders included so that the last line is never clipped.
 */
export function CellTextarea({ className, value, onValueChange, onKeyDown, ...props }: Readonly<
  Omit<React.ComponentProps<"textarea">, "value" | "defaultValue" | "onChange" | "rows"> & {
    value: string
    onValueChange: (value: string) => void
  }
>) {
  const ref = React.useRef<HTMLTextAreaElement>(null)
  React.useLayoutEffect(() => {
    const field = ref.current
    if (!field || sizesItself()) return
    const fit = () => {
      field.style.height = "auto"
      field.style.height = `${field.scrollHeight + field.offsetHeight - field.clientHeight}px`
    }
    fit()
    if (typeof ResizeObserver === "undefined") return
    let width = field.clientWidth
    const observer = new ResizeObserver(() => {
      if (field.clientWidth === width) return
      width = field.clientWidth
      fit()
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [value])
  return (
    <textarea
      ref={ref}
      data-slot="cell-textarea"
      rows={1}
      value={value}
      onChange={(event) => onValueChange(event.target.value.replace(/[\r\n]+/g, " "))}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) event.preventDefault()
        onKeyDown?.(event)
      }}
      className={cn(
        "-mx-1 box-border block field-sizing-content min-h-8 w-[calc(100%+0.5rem)] resize-none overflow-hidden rounded-tag border border-transparent bg-transparent px-1 py-1",
        "text-inherit leading-snug text-foreground break-words outline-none placeholder:text-subtle-foreground hover:border-border",
        "focus-visible:border-primary focus-visible:bg-surface focus-visible:ring-3 focus-visible:ring-primary/15 focus-visible:outline-none",
        "disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-danger",
        "motion-safe:transition-[border-color,background-color] motion-safe:duration-120",
        className,
      )}
      {...props}
    />
  )
}
