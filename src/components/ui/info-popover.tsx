"use client";

import { useState, type ReactNode } from "react";
import { InfoIcon, XIcon } from "lucide-react";

import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/**
 * The rule or the calculation a screen does not repeat in its text, folded behind a quiet « i » beside the title, the
 * label or the column header it explains. `size="sm"` for a table header or a figure's label: it holds on their line,
 * opens at a hover too, and shows its text alone.
 */
export function InfoPopover({
  size = "md",
  label,
  title,
  children,
  className,
}: {
  size?: "sm" | "md";
  /** The button's accessible name: « Aide : K FO ». */
  label: string;
  /** Heads the popover. */
  title: string;
  children: ReactNode;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const small = size === "sm";
  return (
    <Popover open={open} onOpenChange={setOpen} openOnHover={small} delay={200}>
      <PopoverTrigger
        type="button"
        aria-label={label}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          // Small, the button keeps its line's height and only its touch area grows, past its edges.
          small ? "relative size-5 pointer-coarse:after:absolute pointer-coarse:after:-inset-3 pointer-coarse:after:content-['']"
            : "size-9 pointer-coarse:size-11",
          className,
        )}
      >
        <InfoIcon className={small ? "size-3.5" : "size-4"} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="end"
        sideOffset={8}
        className={cn("max-h-[min(28rem,calc(100dvh-2rem))] max-w-[calc(100vw-2rem)] overflow-y-auto p-4 motion-reduce:animate-none", small ? "w-72" : "w-80 gap-4")}
      >
        <div className="flex items-start justify-between gap-4">
          <PopoverTitle className={cn("text-sm font-semibold", !small && "pt-1")}>
            {title}
          </PopoverTitle>
          {small ? null : (
            <button
              type="button"
              aria-label={`Fermer : ${title}`}
              onClick={() => setOpen(false)}
              className="-my-1 -me-1 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:size-11"
            >
              <XIcon className="size-4" aria-hidden="true" />
            </button>
          )}
        </div>
        <div className={cn("text-sm text-muted-foreground", small ? "space-y-2" : "space-y-4 leading-relaxed")}>
          {children}
        </div>
      </PopoverContent>
    </Popover>
  );
}
