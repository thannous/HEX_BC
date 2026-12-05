"use client"

import * as React from "react"

/** How long the page may still move above the target once it is shown: streamed parts, lists read after the first paint. */
const SETTLE_MS = 4000
const TAKEOVER_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const

/**
 * Brings into view the part of a page its address names (`#id`) when that part arrives after the browser's own jump: a
 * streamed card, a panel read after the first paint. It moves the focus to `focusId` (a heading with `tabIndex={-1}`),
 * where a keyboard user expects to continue, then keeps the part in view while what is above it settles, until the
 * member scrolls, presses a key or moves the focus. Renders nothing.
 */
export function RevealOnHash({ targetId, focusId }: Readonly<{ targetId: string; focusId?: string }>) {
  React.useEffect(() => {
    let following: (() => void) | null = null
    const stopFollowing = () => {
      following?.()
      following = null
    }
    const reveal = () => {
      stopFollowing()
      if (window.location.hash !== `#${targetId}`) return
      const target = document.getElementById(targetId)
      if (!target) return
      const focus = focusId ? document.getElementById(focusId) : null
      const show = () => target.scrollIntoView({ block: "start" })
      show()
      focus?.focus({ preventScroll: true })
      // Content arriving above the target pushes it down: follow it until the page settles or the member takes over.
      const observer = new ResizeObserver(() => {
        if (focus && document.activeElement !== focus) stopFollowing()
        else show()
      })
      observer.observe(document.body)
      const timer = window.setTimeout(stopFollowing, SETTLE_MS)
      for (const event of TAKEOVER_EVENTS) window.addEventListener(event, stopFollowing, { capture: true, passive: true })
      following = () => {
        observer.disconnect()
        window.clearTimeout(timer)
        for (const event of TAKEOVER_EVENTS) window.removeEventListener(event, stopFollowing, { capture: true })
      }
    }
    reveal()
    window.addEventListener("hashchange", reveal)
    return () => {
      window.removeEventListener("hashchange", reveal)
      stopFollowing()
    }
  }, [targetId, focusId])
  return null
}
