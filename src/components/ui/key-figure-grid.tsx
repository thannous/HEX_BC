"use client"

import type * as React from "react"

import { InKeyFigureGrid } from "@/components/ui/key-figure"
import { cn } from "@/lib/utils"

/**
 * The figures of a period or a page side by side (`KeyFigure` children, each with its label): as many columns as fit,
 * hairlines between them and no tile borders. Inside a `RegisterCard`, the first column's figures line up with the
 * card's text; `framed`, it is the card itself. An incomplete last row leaves its slots blank, without lines.
 */
export function KeyFigureGrid({ children, label, framed = false, className }: Readonly<{
  children: React.ReactNode
  /** Names the list for assistive technologies: « Indicateurs clés ». */
  label?: string
  /** The grid stands on the page, not in a card: it draws the card's paper and edge. */
  framed?: boolean
  /** Of the list itself, to fix its columns: « lg:grid-cols-3 ». */
  className?: string
}>) {
  return (
    <div data-slot="key-figure-grid"
      className={cn("overflow-hidden", framed ? "rounded-card border border-border bg-surface" : "-mx-4")}>
      {/* Each figure draws its start and top hairlines; shifted by one pixel, the outer ones fall outside the clip. */}
      <dl aria-label={label} className={cn(
        "-ms-px -mt-px grid grid-cols-[repeat(auto-fit,minmax(min(12.5rem,100%),1fr))] *:border-s *:border-t *:border-border-subtle *:p-4",
        framed && "*:px-6",
        className,
      )}>
        <InKeyFigureGrid value={true}>{children}</InKeyFigureGrid>
      </dl>
    </div>
  )
}
