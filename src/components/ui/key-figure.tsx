"use client"

import * as React from "react"
import Link from "next/link"

import { cn } from "@/lib/utils"

const VALUE_SIZE = {
  // A figure among others, in a `KeyFigureGrid`.
  grid: "text-2xl tracking-heading",
  // A figure in a tool panel, beside rows of 36 px.
  atelier: "text-(length:--font-size-figure) tracking-heading",
  // The one figure of an overview card.
  synthese: "text-3xl tracking-display",
} as const

/** Set by `KeyFigureGrid`: its figures are the entries of one list, all of the grid's size. */
export const InKeyFigureGrid = React.createContext(false)

type KeyFigureBase = {
  /** Meta line above the figure: « Total HT · V1 brouillon ». Always given in a grid or with a click. */
  label?: React.ReactNode
  /**
   * The figure, already formatted: « 48,60 », « 0 / 23 ». No figure yet (null, or « — »): a quiet dash of text size in
   * the muted tone, its unit still beside it, so a missing quantity never reads as a heavy rule.
   */
  value: React.ReactNode
  /** Its unit, in data type after the value: « ml mesurés », « € HT ». */
  unit?: React.ReactNode
  /** Of a figure alone; the figures of a `KeyFigureGrid` all take the grid's size. */
  size?: "atelier" | "synthese"
  /** A muted line under the figure: its source, its comparison. */
  note?: React.ReactNode
  /** The colour of a state, only when the figure tells one (a rate against its target); ink otherwise. */
  tone?: "default" | "success" | "warning" | "danger" | "info"
  /** How the figure is computed, folded beside its label: an `InfoPopover size="sm"`. */
  help?: React.ReactNode
  className?: string
}

export type KeyFigureProps = KeyFigureBase & (
  /** The whole figure is a button (it filters the list under it), named by its label. */
  | { onClick: () => void; href?: never }
  /** The whole figure is a link, named by its label. */
  | { href: string; onClick?: never }
  | { onClick?: never; href?: never }
)

const TONE = {
  default: null,
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  info: "text-info",
} as const

// The label's control covers the whole figure, so the term and its value stay a term and its value.
const STRETCHED = "cursor-pointer text-start uppercase underline decoration-border-strong underline-offset-4 outline-none after:absolute after:inset-0 after:content-['']"

/**
 * The key figure of a card or a panel: one per card, or several in a `KeyFigureGrid`. Its label and its value are a term
 * and its definition for assistive technologies. Never animated, so the figure read is the figure shown.
 */
export function KeyFigure({ label, value, unit, size = "synthese", note, tone = "default", help, onClick, href, className }: Readonly<KeyFigureProps>) {
  const inGrid = React.useContext(InKeyFigureGrid)
  const valueId = React.useId()
  const empty = value === null || value === undefined || value === "" || value === "-" || value === "—"
  // A grid is the list its figures belong to; a figure alone is its own list, and without a label no list at all.
  const Root = label && !inGrid ? "dl" : "div"
  const Term = label ? "dt" : "div"
  const Value = label ? "dd" : "div"
  const name = href !== undefined ? <Link href={href} aria-describedby={valueId} className={STRETCHED}>{label}</Link>
    : onClick ? <button type="button" onClick={onClick} aria-describedby={valueId} className={STRETCHED}>{label}</button>
    : label
  return (
    <Root data-slot="key-figure" data-size={inGrid ? "grid" : size} data-tone={tone === "default" || empty ? undefined : tone}
      data-empty={empty ? "" : undefined}
      className={cn("relative flex min-w-0 flex-col gap-1",
        (onClick || href !== undefined) && "transition-colors duration-150 hover:bg-muted active:bg-muted has-[:is(a,button):focus-visible]:outline-2 has-[:is(a,button):focus-visible]:-outline-offset-2 has-[:is(a,button):focus-visible]:outline-ring motion-reduce:transition-none",
        className)}>
      {label ? (
        <Term className={cn("typo-meta", help && "flex items-center gap-1")}>
          {name}
          {/* Over the stretched control, so the help keeps its own click; no taller than the line of the label. */}
          {help ? <div className="relative z-1 -my-1 flex">{help}</div> : null}
        </Term>
      ) : null}
      <Value id={valueId} className="flex min-w-0 flex-wrap items-baseline gap-2">
        {/* An empty figure tells no state: no tone, the regular weight, the muted ink of the text around it, and a dash
            of text size on the figure's line, so it reads « - m » and not as a rule across the card. */}
        <span className={cn("min-w-0 font-sans leading-dense wrap-anywhere tabular-nums", VALUE_SIZE[inGrid ? "grid" : size],
          empty ? "font-normal text-muted-foreground" : ["font-medium", TONE[tone]])}>
          {empty ? <span className="text-base">-</span> : value}
        </span>
        {unit ? <span className="typo-data text-muted-foreground">{unit}</span> : null}
      </Value>
      {note ? <Value className="text-sm text-muted-foreground">{note}</Value> : null}
    </Root>
  )
}
