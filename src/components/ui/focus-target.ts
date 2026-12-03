import type * as React from "react"

/** Where UI SDK sends focus: a keyword, a CSS selector, an element, or a function that returns one. */
type FocusSetting = string | HTMLElement | (() => HTMLElement | null | undefined)

/**
 * What our popups take for `initialFocus` and `finalFocus`: UI SDK's setting, a ref, or a function read when
 * the popup opens or closes. A function that returns no element (`true`, `false`, `null`) leaves the choice to
 * UI SDK: its default target on opening, the trigger on closing. Focus the app moved elsewhere stays there.
 */
type FocusTarget =
  | string
  | HTMLElement
  | React.RefObject<HTMLElement | null>
  | (() => HTMLElement | boolean | null | undefined)

// Called while rendering, on the server too: it tells its cases apart without naming `HTMLElement`, which only a
// browser defines.
function focusTarget(target: FocusTarget | undefined): FocusSetting | undefined {
  if (target === undefined || typeof target === "string") return target
  if (typeof target === "function") {
    return () => {
      const element = target()
      return element && typeof element === "object" ? element : undefined
    }
  }
  if ("nodeType" in target) return target
  return () => target.current
}

export { focusTarget, type FocusTarget }
