"use client"

import * as React from "react"
import * as ToastPrimitive from "@ui-sdk/react/toast"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

const createToaster = ToastPrimitive.createToaster

/**
 * Where the notices show. UI SDK opens it in the top layer as a popover, so it takes no portal and no z-index;
 * its list holds the toasts newest first, and the reversed column keeps the newest nearest the edge. Inside the shell
 * they stand above what holds the bottom edge (--shell-bottom-offset: the bar under 64rem, the status band from 64rem);
 * elsewhere that offset is 0.
 */
function ToastRegion({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.ToastRegion>) {
  return (
    <ToastPrimitive.ToastRegion
      className={cn(
        "pointer-events-none fixed inset-x-4 top-auto bottom-[calc(1rem+var(--shell-bottom-offset,0px))] m-0 mx-auto w-auto max-w-sm overflow-visible border-0 bg-transparent p-0 outline-none sm:right-4 sm:left-auto sm:mx-0 sm:w-full [&:popover-open]:flex *:data-[slot=toast-list]:flex *:data-[slot=toast-list]:flex-col-reverse *:data-[slot=toast-list]:gap-2",
        className
      )}
      {...props}
    />
  )
}

function Toast({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.Toast>) {
  return (
    <ToastPrimitive.Toast
      className={cn(
        "pointer-events-auto relative flex items-start gap-4 rounded-card border border-border bg-popover p-4 text-popover-foreground shadow-lg transition-[opacity,transform] duration-200 data-starting-style:translate-x-8 data-starting-style:opacity-0 data-ending-style:translate-x-8 data-ending-style:opacity-0 motion-reduce:transition-none",
        className
      )}
      {...props}
    />
  )
}

function ToastTitle({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.ToastTitle>) {
  return <ToastPrimitive.ToastTitle className={cn("text-sm font-medium", className)} {...props} />
}

function ToastDescription({ className, ...props }: React.ComponentProps<typeof ToastPrimitive.ToastDescription>) {
  return <ToastPrimitive.ToastDescription className={cn("text-sm text-muted-foreground", className)} {...props} />
}

function ToastClose({
  className,
  children,
  render = <Button variant="ghost" size="icon-sm" />,
  ...props
}: Omit<React.ComponentProps<typeof ToastPrimitive.ToastClose>, "children"> & { children?: React.ReactNode }) {
  return (
    <ToastPrimitive.ToastClose
      aria-label="Fermer la notification"
      render={render}
      className={cn(
        "relative shrink-0 text-muted-foreground after:absolute after:-inset-2 after:content-[''] hover:text-foreground",
        className
      )}
      {...props}
    >
      {children ?? (
        <XIcon aria-hidden="true" />
      )}
    </ToastPrimitive.ToastClose>
  )
}

export {
  Toast,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
  createToaster,
}
