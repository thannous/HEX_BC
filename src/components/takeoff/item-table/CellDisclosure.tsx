"use client";

import { ChevronRight } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";

/**
 * A disclosure that lives among a table cell's words: a small chevron button, its content shown only once opened, so a
 * closed row keeps its height. The cell lays its words out as a wrapping flex line (`flex flex-wrap`): the opened
 * content takes a line of its own, last, as wide as the cell and no wider. It is left out of the cell's intrinsic width
 * (inline-size containment), so opening it changes the height of its row, never the width of a column.
 */
export function CellDisclosure({ summary, label, lead, children }: {
  summary: string;
  /** The button's full name when the visible summary is shortened; it starts with the summary, as read on screen. */
  label?: string;
  /** Words that stay on the button's line, never wrapped away from it (a state and its « 1 plan »). */
  lead?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      {lead ? <span className="inline-flex items-center gap-2 whitespace-nowrap">{lead}{button()}</span> : button()}
      {open ? (
        <div id={id} className="order-last mb-2 basis-full whitespace-normal text-xs font-normal text-muted-foreground [contain:inline-size]">
          {children}
        </div>
      ) : null}
    </>
  );

  function button() {
    return (
      <Button type="button" variant="ghost" size="xs" aria-expanded={open} aria-controls={id} aria-label={label}
        className="h-6 shrink-0 gap-1 px-1 font-normal text-muted-foreground hover:text-foreground pointer-coarse:h-11"
        onClick={() => setOpen((current) => !current)}>
        <ChevronRight aria-hidden="true" className={`transition-transform duration-150 motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
        {summary}
      </Button>
    );
  }
}
