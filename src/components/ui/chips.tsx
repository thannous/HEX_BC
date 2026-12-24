"use client"

import { Toggle, ToggleGroup } from "@ui-sdk/react/toggle"
import type * as React from "react"

import { cn } from "@/lib/utils"

/** What every chip shares: its text wraps rather than hides (nothing lives in a tooltip on a tablet), and it is 44 px
 *  high on a coarse pointer. Pressed, it is drawn on sand with a firm edge: ink is kept for the screen's action. */
const chipClass = cn(
  "inline-flex min-h-9 max-w-full items-center justify-center border border-border bg-surface",
  "text-start text-sm font-medium whitespace-normal text-foreground-secondary [overflow-wrap:anywhere] pointer-coarse:min-h-11",
  "hover:border-border-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
  "transition-[background-color,border-color,color] duration-150 motion-reduce:transition-none",
  "disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50",
  "aria-pressed:border-border-chosen aria-pressed:bg-secondary aria-pressed:text-foreground",
)

/** « choice », the round chip of the workshop: an answer picked with a finger or a pen. « filter »: the rectangular chip
 *  above a list or a table, with the number of rows it shows. */
const chipVariants = {
  choice: "min-w-11 gap-1 rounded-full px-4",
  filter: "min-w-9 gap-2 rounded-control px-2 pointer-coarse:min-w-11 pointer-coarse:px-4",
} as const

/** The rows a filter shows; `null` while they are being counted (« … »). */
type ChipCount = number | null

function Count({ value }: Readonly<{ value: ChipCount | undefined }>) {
  if (value === undefined) return null
  // The space is for the accessible name (« Expirés 12 »); the gap of the chip does the drawing.
  return <>{" "}<span className="font-mono text-xs text-muted-foreground tabular-nums">{value === null ? "…" : value.toLocaleString("fr-FR")}</span></>
}

export type ChipProps = React.ComponentProps<"button"> & {
  /** « filter » for a filter that is on or off by itself (« Mes favoris »), with `aria-pressed`; several can be on. */
  variant?: keyof typeof chipVariants
  count?: ChipCount
}

/** A chip that acts at once: one tap does what it says (« Hors de mon lot » sets the reason and sends it).
 *  `aria-pressed` keeps it on while what it opened is shown (« Autre… » and its field) or while its filter is applied. */
export function Chip({ variant = "choice", count, className, type = "button", children, ...props }: ChipProps) {
  return (
    <button data-slot="chip" type={type} className={cn(chipClass, chipVariants[variant], className)} {...props}>
      {children}<Count value={count} />
    </button>
  )
}

/** The chips of a row, named as one group, wrapping to as many lines as the column needs. */
export function ChipRow({ label, className, children }: Readonly<{ label: string; className?: string; children: React.ReactNode }>) {
  return <div role="group" aria-label={label} className={cn("flex min-w-0 flex-wrap gap-2", className)}>{children}</div>
}

export type ChoiceChip = { value: string; label: string; count?: ChipCount }

type ChoiceChipsLook =
  /** « compact »: narrow chips, closer together, so a few short words hold on one row of a narrow card, wrapping when
   *  they cannot; still 44 px by 44 px at least on a coarse pointer. */
  | { variant?: "choice"; size?: "default" | "compact" }
  /** One view of a list among a few (« Tous 20 · À relire 3 »): rectangular chips with their counts. */
  | { variant: "filter"; size?: never }

/**
 * One choice among a few short options (a unit: u · m · m² · ens), each a chip that stays pressed. Once one is pressed,
 * one stays so; `value` null presses none (nothing chosen yet). Arrow keys move between them, a press chooses.
 * As a filter, give the list an option for everything (« Tous »); filters that add up are `Chip variant="filter"` in a
 * `ChipRow`.
 */
export function ChoiceChips({ label, options, value, onValueChange, disabled, variant = "choice", size = "default", className }: Readonly<{
  /** The group's name: « Unité ». */
  label: string
  options: readonly ChoiceChip[]
  value: string | null
  onValueChange: (value: string) => void
  disabled?: boolean
  className?: string
} & ChoiceChipsLook>) {
  const compact = size === "compact"
  return (
    <ToggleGroup aria-label={label} value={value === null ? [] : [value]} deselectable={false} disabled={disabled}
      onValueChange={(next: string[]) => {
        if (next[0] !== undefined) onValueChange(next[0])
      }}
      className={cn("flex min-w-0 flex-wrap", compact || variant === "filter" ? "gap-1" : "gap-2", className)}>
      {options.map((option) => (
        <Toggle key={option.value} value={option.value} data-slot="chip"
          className={cn(chipClass, chipVariants[variant], compact && "min-w-9 px-2 pointer-coarse:min-w-11")}>
          {option.label}<Count value={option.count} />
        </Toggle>
      ))}
    </ToggleGroup>
  )
}
