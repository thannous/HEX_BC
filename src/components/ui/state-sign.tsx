import type * as React from "react"

import { cn } from "@/lib/utils"

export type StateSignKind = "validated" | "proposed" | "blocking" | "manual"

const SIGNS: Record<StateSignKind, { tone: string; path: React.ReactNode }> = {
  validated: { tone: "text-success", path: <path d="M5 12.5l4.5 4.5L19 7.5" /> },
  proposed: { tone: "text-warning", path: <circle cx="12" cy="12" r="6" /> },
  blocking: { tone: "text-danger", path: <path d="M12 4l9 16H3zM12 10v4M12 17h.01" /> },
  manual: { tone: "text-muted-foreground", path: <path d="M6 12h12" /> },
}

/**
 * The sign of a state: a check (validated), a circle (proposed, to validate), a triangle (blocking), a dash
 * (manual entry without a source). Decorative: the word beside it carries the meaning, and the shape tells
 * the states apart without their colour.
 */
export function StateSign({ kind, className }: Readonly<{ kind: StateSignKind; className?: string }>) {
  const sign = SIGNS[kind]
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      data-slot="state-sign"
      data-kind={kind}
      className={cn(
        "size-3.5 shrink-0 fill-none stroke-current stroke-2 [stroke-linecap:round] [stroke-linejoin:round]",
        sign.tone,
        className,
      )}
    >
      {sign.path}
    </svg>
  )
}
