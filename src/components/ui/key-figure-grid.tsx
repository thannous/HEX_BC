import type * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The figures of a period side by side in a card (`KeyFigure` children): as many columns as fit, hairlines between
 * them and no tile borders. The first column's figures line up with the card's text; an incomplete last row leaves
 * its slots blank, without lines.
 */
export function KeyFigureGrid({ children, className }: Readonly<{ children: React.ReactNode; className?: string }>) {
  return (
    <div data-slot="key-figure-grid" className={cn("-mx-4 overflow-hidden", className)}>
      {/* Each figure draws its start and top hairlines; shifted by one pixel, the outer ones fall outside the clip. */}
      <div className="-ms-px -mt-px grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] *:border-s *:border-t *:border-border-subtle *:p-4">
        {children}
      </div>
    </div>
  )
}
