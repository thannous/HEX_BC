"use client"

import * as React from "react"
import * as SheetPrimitive from "@ui-sdk/react/dialog"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { focusTarget, type FocusTarget } from "@/components/ui/focus-target"
import { DialogModalContext } from "@/components/ui/dialog"
import { PopupScope, usePopupContainer } from "@/components/ui/popup-container"
import { XIcon } from "lucide-react"

function Sheet({ modal = true, container, ...props }: React.ComponentProps<typeof SheetPrimitive.Dialog>) {
  return (
    <DialogModalContext.Provider value={modal}>
      <SheetPrimitive.Dialog modal={modal} container={usePopupContainer(container)} {...props} />
    </DialogModalContext.Provider>
  )
}

function SheetTrigger({ ...props }: React.ComponentProps<typeof SheetPrimitive.DialogTrigger>) {
  return <SheetPrimitive.DialogTrigger {...props} />
}

function SheetClose({ ...props }: React.ComponentProps<typeof SheetPrimitive.DialogClose>) {
  return <SheetPrimitive.DialogClose {...props} />
}

/** A sheet is a UI SDK dialog: `data-sheet` tells its parts from a centered dialog's. */
function SheetOverlay({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.DialogBackdrop>) {
  return (
    <SheetPrimitive.DialogBackdrop
      data-sheet="overlay"
      className={cn(
        "fixed inset-0 bg-[rgb(2_6_23/0.45)] transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 supports-backdrop-filter:backdrop-blur-xs",
        className
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = "right",
  showCloseButton = true,
  overlayProps,
  initialFocus,
  finalFocus,
  ref,
  ...props
}: Omit<React.ComponentProps<typeof SheetPrimitive.DialogContent>, "children" | "initialFocus" | "finalFocus"> & {
  children?: React.ReactNode
  initialFocus?: FocusTarget
  finalFocus?: FocusTarget
  side?: "top" | "right" | "bottom" | "left"
  showCloseButton?: boolean
  overlayProps?: React.ComponentProps<typeof SheetOverlay> & {
    "data-testid"?: string
  }
}) {
  const modal = React.useContext(DialogModalContext)
  return (
    <PopupScope contentRef={ref}>{(content) => (<>
      <SheetOverlay {...overlayProps} />
      <SheetPrimitive.DialogContent
        ref={content}
        initialFocus={focusTarget(initialFocus)}
        finalFocus={focusTarget(finalFocus)}
        data-sheet="content"
        data-modal={modal === false ? "false" : "true"}
        data-side={side}
        className={cn(
          "fixed flex flex-col gap-4 bg-popover bg-clip-padding text-sm text-popover-foreground shadow-lg transition duration-200 ease-in-out data-ending-style:opacity-0 data-starting-style:opacity-0 data-[side=bottom]:inset-x-0 data-[side=bottom]:bottom-0 data-[side=bottom]:h-auto data-[side=bottom]:border-t data-[side=bottom]:data-ending-style:translate-y-[2.5rem] data-[side=bottom]:data-starting-style:translate-y-[2.5rem] data-[side=left]:inset-y-0 data-[side=left]:left-0 data-[side=left]:h-full data-[side=left]:w-3/4 data-[side=left]:border-r data-[side=left]:data-ending-style:translate-x-[-2.5rem] data-[side=left]:data-starting-style:translate-x-[-2.5rem] data-[side=right]:inset-y-0 data-[side=right]:right-0 data-[side=right]:h-full data-[side=right]:w-3/4 data-[side=right]:border-l data-[side=right]:data-ending-style:translate-x-[2.5rem] data-[side=right]:data-starting-style:translate-x-[2.5rem] data-[side=top]:inset-x-0 data-[side=top]:top-0 data-[side=top]:h-auto data-[side=top]:border-b data-[side=top]:data-ending-style:translate-y-[-2.5rem] data-[side=top]:data-starting-style:translate-y-[-2.5rem] data-[side=left]:sm:max-w-sm data-[side=right]:sm:max-w-sm",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <SheetPrimitive.DialogClose
            render={
              <Button
                variant="ghost"
                className="absolute top-3 right-3"
                size="icon-sm"
              />
            }
          >
            <XIcon aria-hidden="true" />
            <span className="sr-only">Fermer</span>
          </SheetPrimitive.DialogClose>
        )}
      </SheetPrimitive.DialogContent>
    </>)}</PopupScope>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-0.5 p-4", className)}
      {...props}
    />
  )
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-4", className)}
      {...props}
    />
  )
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.DialogTitle>) {
  return (
    <SheetPrimitive.DialogTitle
      className={cn(
        "text-base font-medium text-foreground",
        className
      )}
      {...props}
    />
  )
}

function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof SheetPrimitive.DialogDescription>) {
  return (
    <SheetPrimitive.DialogDescription
      className={cn("text-sm text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Sheet,
  SheetTrigger,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetFooter,
  SheetTitle,
  SheetDescription,
}
