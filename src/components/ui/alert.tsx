import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react"

import { cn } from "@/lib/utils"

const alertVariants = cva(
  "flex w-full items-start gap-4 rounded-control border px-4 py-4 text-sm [&>svg]:mt-1 [&>svg]:size-4 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        info: "border-info-border bg-info-subtle text-info",
        success: "border-success-border bg-success-subtle text-success",
        warning: "border-warning-border bg-warning-subtle text-warning",
        danger: "border-danger-border bg-danger-subtle text-danger",
      },
    },
    defaultVariants: { variant: "info" },
  }
)

const ICONS = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
} as const

type AlertProps = React.ComponentProps<"div"> &
  VariantProps<typeof alertVariants> & {
    /** Hide the leading icon (e.g. when the content already starts with one). */
    hideIcon?: boolean
    /** At the end of the row, or under the text when there is no room: one `Button size="sm" variant="outline"` (« Réessayer »), or a link. */
    action?: React.ReactNode
  }

/**
 * Inline message. `danger` is announced immediately (role=alert); the others politely
 * (role=status), so routine confirmations do not interrupt screen-reader users. What gets out of it goes in `action`.
 */
function Alert({ className, variant = "info", hideIcon = false, action, role, children, ...props }: AlertProps) {
  const Icon = ICONS[variant ?? "info"]
  return (
    <div
      data-slot="alert"
      role={role ?? (variant === "danger" ? "alert" : "status")}
      className={cn(alertVariants({ variant }), action && "items-center py-2 [&>svg]:mt-0", className)}
      {...props}
    >
      {hideIcon ? null : <Icon aria-hidden="true" />}
      {action ? (
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 basis-60">{children}</div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>
        </div>
      ) : <div className="min-w-0 flex-1">{children}</div>}
    </div>
  )
}

function AlertTitle({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="alert-title" className={cn("font-semibold", className)} {...props} />
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn("text-foreground-secondary [&_p]:leading-relaxed", className)}
      {...props}
    />
  )
}

export { Alert, AlertDescription, AlertTitle, alertVariants }
