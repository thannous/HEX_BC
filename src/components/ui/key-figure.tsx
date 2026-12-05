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
  /**
   * The figure, already formatted: « 48,60 », « 0 / 23 ». No figure yet (null, or « — »): a quiet dash of text size in
   * the muted tone, its unit still beside it, so a missing quantity never reads as a heavy rule.
   */
  value: React.ReactNode
  /** Its unit, in data type after the value: « ml mesurés », « € HT ». */
  unit?: React.ReactNode
  size?: "atelier" | "synthese"
  /** A muted line under the figure: its source, its comparison. */
  note?: React.ReactNode
  /** The colour of a state, only when the figure tells one (a rate against its target); ink otherwise. */
  tone?: "default" | "success" | "warning" | "danger"
  className?: string
}

const TONE = {
  default: null,
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
} as const

/** The key figure of a card or a panel: one per card. Never animated, so the figure read is the figure shown. */
export function KeyFigure({ label, value, unit, size = "synthese", note, tone = "default", className }: Readonly<KeyFigureProps>) {
  const empty = value === null || value === undefined || value === "" || value === "—"
  return (
    <div data-slot="key-figure" data-size={size} data-tone={tone === "default" || empty ? undefined : tone}
      data-empty={empty ? "" : undefined} className={cn("flex min-w-0 flex-col gap-1", className)}>
      {label ? <div className="typo-meta">{label}</div> : null}
      <div className="flex min-w-0 flex-wrap items-baseline gap-2">
        {/* An empty figure tells no state: no tone, the regular weight, the muted ink of the text around it, and a dash
            of text size on the figure's line, so it reads « — m » and not as a rule across the card. */}
        <span className={cn("font-sans leading-dense tabular-nums", VALUE_SIZE[size],
          empty ? "font-normal text-muted-foreground" : ["font-medium", TONE[tone]])}>
          {empty ? <span className="text-base">—</span> : value}
        </span>
        {unit ? <span className="typo-data text-muted-foreground">{unit}</span> : null}
      </div>
      {note ? <div className="text-sm text-muted-foreground">{note}</div> : null}
    </div>
  )
}
