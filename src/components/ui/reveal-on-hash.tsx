"use client"

import * as React from "react"

/** How long the page may still move above the target once it is shown: streamed parts, lists read after the first paint. */
const SETTLE_MS = 4000
const TAKEOVER_EVENTS = ["wheel", "touchstart", "keydown", "pointerdown"] as const
/** What a person does on a page: a key, a press, a scroll of their own (wheel, touch, keys, scrollbar), a focus moved. */
const ACTS = [...TAKEOVER_EVENTS, "focusin"] as const

/**
 * The address under which the person last acted, watched from the moment this module loads, before a late part
 * arrives: an act under the current address means they have moved on since the page opened, while the click or key that
 * led to it was made under the previous address. The focus this piece gives itself is not counted.
 */
let actedUnder: string | null = null
let focusing = false
if (typeof window !== "undefined") {
  const record = (event: Event) => {
    if (event.type === "focusin" && (focusing || event.target === document.body)) return
    actedUnder = window.location.href
  }
  for (const event of ACTS) window.addEventListener(event, record, { capture: true, passive: true })
}

/**
 * Whether the person acted since the page at this address opened. What they did before this module loaded is known only
 * on a page loaded at this very address: the browser's own record of a key or a press, and a focus off the body.
 */
function actedSinceOpened(target: Element) {
  const here = window.location.href
  if (actedUnder === here) return true
  const [load] = performance.getEntriesByType?.("navigation") ?? []
  if (!load || load.name !== here) return false
  const active = document.activeElement
  const focusMoved = active !== null && active !== document.body && !target.contains(active)
  return focusMoved || (navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive === true
}

/**
 * Brings into view the part of a page its address names (`#id`) when that part arrives after the browser's own jump: a
 * streamed card, a panel read after the first paint. Only for a person who has not acted since the page opened (no key,
 * no press, no scroll of their own, no focus moved): it then moves the focus to `focusId` (a heading with
 * `tabIndex={-1}`), where a keyboard user expects to continue, and keeps the part in view while what is above it
 * settles, until the person scrolls, presses a key or moves the focus. Someone who has moved on is left where they are.
 * Renders nothing.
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
      if (!target || actedSinceOpened(target)) return
      const focus = focusId ? document.getElementById(focusId) : null
      const show = () => target.scrollIntoView({ block: "start" })
      show()
      focusing = true
      try {
        focus?.focus({ preventScroll: true })
      } finally {
        focusing = false
      }
      // Content arriving above the target pushes it down: follow it until the page settles or the person takes over.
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
