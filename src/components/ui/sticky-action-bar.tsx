import type * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The actions of a long page, kept in view at the foot of the screen above the shell's bottom band: paper, a hairline
 * on top, the state of the work on the left in muted text (read out when it changes), the actions on the right (the
 * outline ones, then the one ink action). Put it last in the page.
 */
export function StickyActionBar({ label, status, children, className }: Readonly<{
  /** Names the bar's region: « Publication du gabarit ». */
  label: string
  /** The state of the work: « Aucun brouillon enregistré. », and any refusal under it. */
  status?: React.ReactNode
  children: React.ReactNode
  className?: string
}>) {
  return (
    <div
      role="region"
      aria-label={label}
      data-slot="sticky-action-bar"
      className={cn(
        "sticky bottom-(--shell-bottom-offset) z-10 flex flex-wrap items-center justify-between gap-x-6 gap-y-2",
        "border-t border-border bg-surface px-6 py-4",
        className,
      )}
    >
      <div aria-live="polite" className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">
        {status}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}
