"use client"

import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle"
import type * as React from "react"

import { cn } from "@/lib/utils"

/**
 * A chip: a short word to pick with a finger or a pen, 36 px high, 44 px on a coarse pointer. Its text wraps rather
 * than hides (nothing lives in a tooltip on a tablet); pressed, it is drawn in ink.
 */
const chipClass = cn(
  "inline-flex min-h-9 max-w-full min-w-11 items-center justify-center gap-1 rounded-full border border-border bg-surface px-4",
  "text-start text-sm font-medium whitespace-normal text-foreground-secondary [overflow-wrap:anywhere] pointer-coarse:min-h-11",
  "hover:border-border-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50",
  "aria-pressed:border-transparent aria-pressed:bg-action-primary aria-pressed:text-action-primary-foreground",
)

/** A chip that acts at once: one tap does what it says (« Hors de mon lot » sets the reason and sends it). `aria-pressed` draws it in ink while what it opened is shown (« Autre… » and its field). */
export function Chip({ className, type = "button", ...props }: React.ComponentProps<"button">) {
  return <button data-slot="chip" type={type} className={cn(chipClass, className)} {...props} />
}

/** The chips of a row, named as one group, wrapping to as many lines as the column needs. */
export function ChipRow({ label, className, children }: Readonly<{ label: string; className?: string; children: React.ReactNode }>) {
  return <div role="group" aria-label={label} className={cn("flex min-w-0 flex-wrap gap-2", className)}>{children}</div>
}

export type ChoiceChip = { value: string; label: string }

/**
 * One choice among a few short options (a unit: u · m · m² · ens), each a chip that stays pressed. Once one is pressed,
 * one stays so; `value` null presses none (nothing chosen yet). Arrow keys move between them, a press chooses.
 */
export function ChoiceChips({ label, options, value, onValueChange, disabled, size = "default", className }: Readonly<{
  /** The group's name: « Unité ». */
  label: string
  options: readonly ChoiceChip[]
  value: string | null
  onValueChange: (value: string) => void
  disabled?: boolean
  /** « compact »: narrow chips, closer together, so a few short words hold on one row of a narrow card, wrapping when
   *  they cannot; still 44 px by 44 px at least on a coarse pointer. */
  size?: "default" | "compact"
  className?: string
}>) {
  const compact = size === "compact"
  return (
    <ToggleGroup aria-label={label} value={value === null ? [] : [value]} deselectable={false} disabled={disabled}
      onValueChange={(next: string[]) => {
        if (next[0] !== undefined) onValueChange(next[0])
      }}
      className={cn("flex min-w-0 flex-wrap", compact ? "gap-1" : "gap-2", className)}>
      {options.map((option) => (
        <Toggle key={option.value} value={option.value} data-slot="chip"
          className={cn(chipClass, compact && "min-w-9 px-2 pointer-coarse:min-w-11")}>{option.label}</Toggle>
      ))}
    </ToggleGroup>
  )
}
