"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/** What scrolls the bar's page: the nearest ancestor that scrolls, else the document. */
function scrollerOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === "auto" || overflowY === "scroll") return node
  }
  return document.documentElement
}

/**
 * Keeps what the browser scrolls to (a field reached by Tab, an anchor) above the bar: the scroller's end padding is the
 * shell's bottom band plus the bar's own height, measured as it wraps, and given back as it was when the bar leaves.
 */
function useRoomAboveBar(bar: React.RefObject<HTMLDivElement | null>) {
  React.useLayoutEffect(() => {
    const element = bar.current
    if (!element) return
    const scroller = scrollerOf(element)
    const previous = scroller.style.getPropertyValue("scroll-padding-block-end")
    const apply = () => {
      const height = Math.ceil(element.getBoundingClientRect().height)
      scroller.style.setProperty("scroll-padding-block-end",
        `calc(var(--shell-bottom-offset, 0px) + var(--assistant-scroll-room, 0px) + ${height}px)`)
    }
    apply()
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply)
    observer?.observe(element)
    return () => {
      observer?.disconnect()
      if (previous) scroller.style.setProperty("scroll-padding-block-end", previous)
      else scroller.style.removeProperty("scroll-padding-block-end")
    }
  }, [bar])
}

/**
 * The actions of a long page, kept in view at the foot of the screen above the shell's bottom band: paper, a hairline
 * on top, the state of the work on the left in muted text (read out when it changes), the actions on the right (the
 * outline ones, then the one ink action). Put it last in the page. A field reached by the keyboard never stops under it.
 * It is the page's bottom band: the assistant floats above it, and the room the page keeps for the assistant stands
 * before it.
 */
export function StickyActionBar({ label, status, children, className }: Readonly<{
  /** Names the bar's region: « Publication du gabarit ». */
  label: string
  /** The state of the work: « Aucun brouillon enregistré. », and any refusal under it. */
  status?: React.ReactNode
  children: React.ReactNode
  className?: string
}>) {
  const bar = React.useRef<HTMLDivElement>(null)
  useRoomAboveBar(bar)
  return (
    <div
      ref={bar}
      role="region"
      aria-label={label}
      data-slot="sticky-action-bar"
      data-page-bottom-band=""
      className={cn(
        "sticky bottom-(--shell-bottom-offset) z-10 mt-(--assistant-page-end,0px) flex flex-wrap items-center justify-between gap-x-6 gap-y-2",
        "border-t border-border bg-surface px-6 py-4",
        className,
      )}
    >
      <div aria-live="polite" className="min-w-0 flex-[1_1_16rem] text-sm text-muted-foreground">
        {status}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  )
}
