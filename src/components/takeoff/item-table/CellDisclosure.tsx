"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * A disclosure that lives on a table row's single line: a small chevron button in the cell, its content shown under it
 * only once opened, so a closed row keeps the height of every other row.
 */
export function CellDisclosure({ summary, label, children }: {
  summary: string;
  /** The button's full name when the visible summary is shortened; it starts with the summary, as read on screen. */
  label?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <Button type="button" variant="ghost" size="xs" aria-expanded={open} aria-controls={id} aria-label={label}
        className="h-6 gap-1 px-1 font-normal text-muted-foreground hover:text-foreground pointer-coarse:h-11"
        onClick={() => setOpen((current) => !current)}>
        <ChevronRight aria-hidden="true" className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        {summary}
      </Button>
      {open ? <div id={id} className="mt-1 max-w-[18rem] min-w-28 whitespace-normal text-xs text-muted-foreground">{children}</div> : null}
    </>
  );
}
