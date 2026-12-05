import type * as React from "react"

import { cn } from "@/lib/utils"

export type RegisterPageHeaderProps = {
  /** Meta line above the title, in mono capitals: « Administration · Métré ». */
  meta?: React.ReactNode
  /** The one title of the page (an h1). */
  title: React.ReactNode
  /** A status tag beside the title (a `Badge`), outside the h1 so the heading keeps its exact name. */
  tag?: React.ReactNode
  description?: React.ReactNode
  /** The page's few actions or controls, at the end of the title line; they wrap under it on a narrow screen. */
  actions?: React.ReactNode
  className?: string
}

/**
 * The heading of a synthèse page (docs/design/registres.md): meta line, Lora 28 / 500 title, its status tag, one line
 * of description, the page's actions at the end of the title line.
 */
export function RegisterPageHeader({ meta, title, tag, description, actions, className }: Readonly<RegisterPageHeaderProps>) {
  return (
    <header data-slot="register-page-header" className={cn("flex flex-wrap items-end gap-4", className)}>
      <div className="min-w-0 flex-[1_1_18rem]">
        {meta ? <p className="typo-meta">{meta}</p> : null}
        <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
          <h1 className="min-w-0 font-display text-2xl leading-tight font-medium tracking-heading break-words text-foreground">
            {title}
          </h1>
          {tag}
        </div>
        {description ? <p className="mt-2 max-w-3xl text-sm leading-relaxed text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  )
}
