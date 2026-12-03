"use client"

import * as React from "react"
import * as DialogPrimitive from "@ui-sdk/react/dialog"
import { XIcon } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { focusTarget, type FocusTarget } from "@/components/ui/focus-target"
import { PopupScope, usePopupContainer } from "@/components/ui/popup-container"

/** Backdrop shared by Dialog, AlertDialog and Sheet (legacy Modal tint). */
const overlayClass =
  "fixed inset-0 bg-[rgb(2_6_23/0.45)] duration-150 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 motion-reduce:animate-none"

const DIALOG_SIZES = {
  sm: "sm:max-w-md",
  md: "sm:max-w-lg",
  lg: "sm:max-w-2xl",
  xl: "sm:max-w-4xl",
  full: "sm:max-w-[calc(100vw-4rem)]",
} as const

/**
 * Whether the open dialog holds the page. UI SDK puts no attribute on a popup for this, so the content says it with
 * `data-modal="false"` when the root leaves the page usable (`modal={false}`); page-wide shortcuts read it.
 */
type DialogProps = React.ComponentProps<typeof DialogPrimitive.Dialog>

const DialogModalContext = React.createContext<DialogProps["modal"]>(true)

function Dialog({ modal = true, container, ...props }: DialogProps) {
  return (
    <DialogModalContext.Provider value={modal}>
      <DialogPrimitive.Dialog modal={modal} container={usePopupContainer(container)} {...props} />
    </DialogModalContext.Provider>
  )
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.DialogTrigger>) {
  return <DialogPrimitive.DialogTrigger {...props} />
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.DialogClose>) {
  return <DialogPrimitive.DialogClose {...props} />
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.DialogBackdrop>) {
  return <DialogPrimitive.DialogBackdrop className={cn(overlayClass, className)} {...props} />
}

function DialogContent({
  className,
  children,
  size = "lg",
  showCloseButton = true,
  overlayProps,
  initialFocus,
  finalFocus,
  ref,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.DialogContent>, "children" | "initialFocus" | "finalFocus"> & {
  children?: React.ReactNode
  size?: keyof typeof DIALOG_SIZES
  showCloseButton?: boolean
  overlayProps?: React.ComponentProps<typeof DialogOverlay>
  initialFocus?: FocusTarget
  finalFocus?: FocusTarget
}) {
  const modal = React.useContext(DialogModalContext)
  // UI SDK opens the dialog in the top layer: no z-index.
  return (
    <PopupScope contentRef={ref}>{(content) => (<>
      <DialogOverlay {...overlayProps} />
      <DialogPrimitive.DialogContent
        ref={content}
        initialFocus={focusTarget(initialFocus)}
        finalFocus={focusTarget(finalFocus)}
        data-modal={modal === false ? "false" : "true"}
        className={cn(
          "fixed top-1/2 left-1/2 flex max-h-[calc(100dvh-2rem)] w-full max-w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto overscroll-contain rounded-2xl border border-border bg-surface p-5 text-sm text-foreground shadow-modal duration-150 outline-none sm:p-6 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 motion-reduce:animate-none",
          DIALOG_SIZES[size],
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.DialogClose
            render={<Button variant="ghost" size="icon-sm" className="absolute top-3 right-3 sm:top-4 sm:right-4" />}
          >
            <XIcon aria-hidden="true" />
            <span className="sr-only">Fermer</span>
          </DialogPrimitive.DialogClose>
        )}
      </DialogPrimitive.DialogContent>
    </>)}</PopupScope>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1.5 pr-8", className)} {...props} />
}

/** Scrollable body when the dialog holds long content. */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("flex min-h-0 flex-col gap-4", className)} {...props} />
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn("mt-2 flex flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-end", className)}
      {...props}
    />
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.DialogTitle>) {
  return <DialogPrimitive.DialogTitle className={cn("typo-h3 text-foreground", className)} {...props} />
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.DialogDescription>) {
  return (
    <DialogPrimitive.DialogDescription
      className={cn("text-sm leading-relaxed text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogModalContext,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
  DialogTrigger,
  overlayClass,
}
