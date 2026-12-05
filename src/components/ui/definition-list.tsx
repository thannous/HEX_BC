import * as React from "react"

import { cn } from "@/lib/utils"

export type DefinitionItem = {
  term: React.ReactNode
  value: React.ReactNode
  tone?: "default" | "muted" | "warning" | "danger"
  /** Data type (mono 12, tabular) by default; false for a text or a link. */
  mono?: boolean
}

const TONE: Record<NonNullable<DefinitionItem["tone"]>, string> = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  warning: "text-warning",
  danger: "text-danger",
}

/**
 * Terms and their values on two columns, the value at the end: the detail of a figure, of a selection. A long value
 * wraps in its column; a term keeps at least its longest word, so a narrow card never stacks it letter by letter.
 */
export function DefinitionList({ items, className }: Readonly<{ items: DefinitionItem[]; className?: string }>) {
  return (
    <dl
      data-slot="definition-list"
      className={cn("m-0 grid grid-cols-[minmax(min-content,1fr)_minmax(0,auto)] items-baseline gap-x-4 gap-y-2 text-sm", className)}
    >
      {items.map((item, index) => (
        // Terms are nodes, not keys: their place is their identity.
        <React.Fragment key={index}>
          <dt className="min-w-0 text-muted-foreground">{item.term}</dt>
          <dd className={cn("m-0 text-end", item.mono === false ? null : "typo-data", TONE[item.tone ?? "default"])}>
            {item.value}
          </dd>
        </React.Fragment>
      ))}
    </dl>
  )
}
