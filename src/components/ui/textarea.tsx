import * as React from "react"

import { cn } from "@/lib/utils"
import { controlSurface } from "@/components/ui/input"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(controlSurface, "flex field-sizing-content min-h-24 w-full px-4 py-4 text-base", className)}
      {...props}
    />
  )
}

export { Textarea }
