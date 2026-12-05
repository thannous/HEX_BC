import type * as React from "react"

import { cn } from "@/lib/utils"

const VALUE_SIZE = {
  // A figure in a tool panel, beside rows of 36 px.
  atelier: "text-(length:--font-size-figure) tracking-heading",
  // The one figure of an overview card.
  synthese: "text-3xl tracking-display",
} as const

export type KeyFigureProps = {
  /** Meta line above the figure: « Total HT · V1 brouillon ». */
  label?: React.ReactNode
  /** The figure, already formatted: « 48,60 », « 0 / 23 », « — ». */
  value: React.ReactNode
  /** Its unit, in data type after the value: « ml mesurés », « € HT ». */
  unit?: React.ReactNode
  size?: "atelier" | "synthese"
  /** A muted line under the figure: its source, its comparison. */
  note?: React.ReactNode
  className?: string
}

/** The key figure of a card or a panel: one per card. Never animated, so the figure read is the figure shown. */
export function KeyFigure({ label, value, unit, size = "synthese", note, className }: Readonly<KeyFigureProps>) {
  return (
    <div data-slot="key-figure" data-size={size} className={cn("flex min-w-0 flex-col gap-1", className)}>
      {label ? <div className="typo-meta">{label}</div> : null}
      <div className="flex min-w-0 flex-wrap items-baseline gap-2">
        <span className={cn("font-sans font-medium leading-dense tabular-nums", VALUE_SIZE[size])}>{value}</span>
        {unit ? <span className="typo-data text-muted-foreground">{unit}</span> : null}
      </div>
      {note ? <div className="text-sm text-muted-foreground">{note}</div> : null}
    </div>
  )
}
