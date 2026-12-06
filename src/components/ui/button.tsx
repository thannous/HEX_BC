import * as React from "react"
import { Button as ButtonPrimitive } from "@ui-sdk/react/button"
import { cva, type VariantProps } from "class-variance-authority"
import { Loader2 } from "lucide-react"

import { cn } from "@/lib/utils"

/**
 * House buttons on UI SDK. Sizes map the legacy classes: `.btn-sm` → md (36px),
 * `.btn` → lg (density input height, 40px), `.btn-lg` → xl. `primary` is the ink action of the
 * brand system and `accent` its blue one; `secondary` is the blue outline of the legacy React
 * Button; `outline` is the neutral `.btn-secondary`.
 */
const buttonCva = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-2 rounded-control border border-transparent font-semibold whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 outline-none select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring active:not-aria-[haspopup]:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        primary:
          "bg-action-primary text-action-primary-foreground shadow-primary-glow hover:bg-action-primary-hover",
        secondary: "border-primary/30 bg-transparent text-primary hover:bg-primary/5",
        outline:
          "border-border bg-surface text-foreground-secondary hover:border-border-strong hover:bg-surface-subtle hover:text-foreground aria-expanded:bg-surface-subtle",
        ghost:
          "bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        danger:
          "border-danger-border bg-surface text-danger hover:border-danger hover:bg-danger-subtle",
        "danger-solid": "bg-danger text-danger-foreground hover:bg-danger/90",
        success: "bg-success-subtle text-success hover:bg-success-light",
        accent:
          "bg-brand-accent text-brand-canvas shadow-primary-glow hover:bg-brand-accent-dark",
        link: "h-auto! border-0 px-0! text-primary underline-offset-4 hover:underline",
      },
      size: {
        xs: "h-7 gap-1 px-2 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        sm: "h-8 gap-2 px-4 text-sm [&_svg:not([class*='size-'])]:size-3.5",
        md: "h-9 px-4 text-sm",
        lg: "h-(--density-input-h) px-6 text-base",
        xl: "h-12 px-6 text-md",
        "icon-xs": "size-7 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-sm": "size-8",
        icon: "size-9",
        "icon-lg": "size-10",
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "md",
    },
  }
)

/**
 * Class names for a house button; usable on <Link>. Merged with tailwind-merge so a variant's
 * border/colour wins over the base `border-transparent` (plain cva concatenation lets CSS order decide).
 */
function buttonVariants(props?: Parameters<typeof buttonCva>[0]) {
  return cn(buttonCva(props))
}

type ButtonProps = Omit<React.ComponentProps<typeof ButtonPrimitive>, "children"> &
  VariantProps<typeof buttonCva> & {
    /** Keeps the width, shows a spinner and blocks repeated clicks. */
    loading?: boolean
    leftIcon?: React.ReactNode
    rightIcon?: React.ReactNode
    children?: React.ReactNode
  }

function Button({
  className,
  variant = "primary",
  size = "md",
  loading = false,
  leftIcon,
  rightIcon,
  disabled,
  children,
  ...props
}: ButtonProps) {
  return (
    <ButtonPrimitive
      className={cn(buttonVariants({ variant, size }), className)}
      // The variant as data, as the badge gives it: what a test reads to know the screen's ink action, not a class.
      data-variant={variant ?? "primary"}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
    >
      {loading ? (
        <>
          <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
            <Loader2 className="animate-spin motion-reduce:animate-none" />
          </span>
          {/* Transparent, not hidden: keeps the width and the accessible name while loading. */}
          <span className="inline-flex items-center gap-[inherit] opacity-0">
            {leftIcon}
            {children}
            {rightIcon}
          </span>
        </>
      ) : (
        <>
          {leftIcon}
          {children}
          {rightIcon}
        </>
      )}
    </ButtonPrimitive>
  )
}

export { Button, buttonVariants, type ButtonProps }
