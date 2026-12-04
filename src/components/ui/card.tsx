import * as React from "react"

import { cn } from "@/lib/utils"

type CardProps = React.ComponentProps<"div"> & {
  /** Lifts on hover; reserve for cards that are entirely clickable. */
  interactive?: boolean
}

function Card({ className, interactive = false, ...props }: CardProps) {
  return (
    <div
      data-slot="card"
      className={cn(
        "min-w-0 rounded-card border border-border bg-surface text-foreground shadow-card",
        interactive &&
          "transition-[box-shadow,border-color,transform] duration-200 hover:-translate-y-px hover:border-primary/20 hover:shadow-card-hover motion-reduce:hover:translate-y-0",
        className
      )}
      {...props}
    />
  )
}

function CardCollection({
  className,
  uniformRows = false,
  ...props
}: React.ComponentProps<"ul"> & {
  /** Size every row from the tallest card in a bounded collection. */
  uniformRows?: boolean
}) {
  return (
    <ul
      data-slot="card-collection"
      className={cn(
        "grid min-w-0 gap-4 [&>li]:grid [&>li]:min-w-0",
        uniformRows && "auto-rows-[1fr]",
        className
      )}
      {...props}
    />
  )
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "flex flex-wrap items-start justify-between gap-4 border-b border-border-subtle px-card py-section-y",
        className
      )}
      {...props}
    />
  )
}

function CardTitle({
  className,
  as: Heading = "h2",
  ...props
}: React.ComponentProps<"h2"> & { as?: "h2" | "h3" | "h4" }) {
  return (
    <Heading
      data-slot="card-title"
      className={cn("font-semibold text-foreground", className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return (
    <p
      data-slot="card-description"
      className={cn("mt-1 text-xs text-muted-foreground", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn("flex flex-wrap items-center gap-2", className)}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div data-slot="card-content" className={cn("p-card", className)} {...props} />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex flex-wrap items-center justify-end gap-2 border-t border-border-subtle px-card py-section-y",
        className
      )}
      {...props}
    />
  )
}

export { Card, CardAction, CardCollection, CardContent, CardDescription, CardFooter, CardHeader, CardTitle }
