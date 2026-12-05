"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

export type StackedBarSegment = {
  value: number
  tone: "ink" | "strong" | "soft" | "success" | "warning" | "danger"
  label: string
  /** How the description reads the value, e.g. « 362,83 € ». Defaults to the number in French notation. */
  valueText?: string
}

const TONE: Record<StackedBarSegment["tone"], string> = {
  ink: "bg-brand-ink",
  strong: "bg-slate-400",
  soft: "bg-border-strong",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
}

const NUMBER = new Intl.NumberFormat("fr-FR")

/**
 * The parts of a whole on one thin rule, in proportion: fournitures, main d'œuvre, marge; validés, proposés,
 * bloquants. `label` names it; its description reads each part and its value, a zero one included. A zero part
 * takes no room, and an all-zero bar is an empty track.
 */
export function StackedBar({ segments, label, className }: Readonly<{
  segments: StackedBarSegment[]
  label: string
  className?: string
}>) {
  const descriptionId = React.useId()
  const shown = segments.filter((segment) => segment.value > 0)
  const description = segments
    .map((segment) => `${segment.label} : ${segment.valueText ?? NUMBER.format(segment.value)}`)
    .join(", ")
  return (
    <div
      role="img"
      aria-label={label}
      aria-describedby={descriptionId}
      data-slot="stacked-bar"
      data-empty={shown.length === 0 ? "" : undefined}
      className={cn(
        "flex h-(--stacked-bar-block-size) w-full gap-(--stacked-bar-gap) overflow-hidden data-empty:bg-muted",
        className,
      )}
    >
      {shown.map((segment, index) => (
        <span
          // Segments have no identity of their own beyond their place and label.
          key={`${index}-${segment.label}`}
          data-segment={segment.tone}
          className={cn("min-w-0 basis-0", TONE[segment.tone])}
          style={{ flexGrow: segment.value }}
        />
      ))}
      <span id={descriptionId} hidden>{description}</span>
    </div>
  )
}

/** The colour of a part, for a legend that lists the parts beside the bar. Decorative: the label names the part. */
export function StackedBarSwatch({ tone, className }: Readonly<{ tone: StackedBarSegment["tone"]; className?: string }>) {
  return <span aria-hidden="true" data-segment={tone} className={cn("inline-block size-2 shrink-0", TONE[tone], className)} />
}
