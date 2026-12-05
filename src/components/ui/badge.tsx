"use client"

import type * as React from "react"
import { mergeProps, renderElement, type RenderProp } from "@ui-sdk/react/primitive"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

/** The tag of the brand system: a tinted ground with the dark text of its hue (each pair at least 4.5:1),
 *  tag radius, medium weight, optional status dot. */
const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-2 overflow-hidden rounded-tag border font-medium whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3",
  {
    variants: {
      variant: {
        neutral: "border-transparent bg-muted text-foreground-secondary",
        // The info tint carries the brand blue, as the affaire status of the board.
        info: "border-transparent bg-info-light text-brand-blue",
        success: "border-transparent bg-success-light text-success",
        warning: "border-transparent bg-warning-light text-warning",
        danger: "border-transparent bg-danger-subtle text-danger",
        brand: "border-transparent bg-primary/10 text-primary",
        accent: "border-transparent bg-brand-accent/10 text-brand-accent-dark",
        outline: "border-border bg-surface text-foreground-secondary",
        solid: "border-transparent bg-primary text-primary-foreground",
      },
      size: {
        sm: "h-5 px-2 text-micro",
        md: "h-6 px-2 text-xs",
      },
    },
    defaultVariants: {
      variant: "neutral",
      size: "md",
    },
  }
)

const DOT_TONE: Record<NonNullable<VariantProps<typeof badgeVariants>["variant"]>, string> = {
  neutral: "bg-subtle-foreground",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  brand: "bg-primary",
  accent: "bg-brand-accent",
  outline: "bg-subtle-foreground",
  solid: "bg-primary-foreground",
}

type BadgeProps = React.ComponentProps<"span"> & { render?: RenderProp } &
  VariantProps<typeof badgeVariants> & {
    /** Leading status dot (decorative). */
    dot?: boolean
  }

function Badge({ className, variant = "neutral", size = "md", dot = false, render, children, ...props }: BadgeProps) {
  return renderElement(
    "span",
    mergeProps(
      {
        "data-slot": "badge",
        "data-variant": variant,
        className: cn(badgeVariants({ variant, size }), className),
        children: (
          <>
            {dot ? (
              <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", DOT_TONE[variant ?? "neutral"])} />
            ) : null}
            {children}
          </>
        ),
      },
      props
    ),
    render
  )
}

export { Badge, badgeVariants, type BadgeProps }
