import { cn } from "@/lib/utils"

/**
 * A text kept to one line and cut with an ellipsis, the whole text in its title: plan file names of
 * 60 characters and more, long labels. Give it a bounded width (a flex child with min-w-0, a cell).
 */
export function OneLine({ children, as: Element = "span", className }: Readonly<{
  children: string
  as?: "span" | "p" | "div"
  className?: string
}>) {
  return (
    <Element data-slot="one-line" title={children} className={cn("block min-w-0 truncate", className)}>
      {children}
    </Element>
  )
}
