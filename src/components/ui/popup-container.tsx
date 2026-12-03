"use client"

import * as React from "react"

/** The content part a popup is declared in: `undefined` outside any popup, `null` until that part is in the page. */
const ParentPopup = React.createContext<HTMLElement | null | undefined>(undefined)
const neverChanges = () => () => {}

/**
 * Where a popup's DOM goes. UI SDK renders a popup where it is declared; ours go to `<body>`, because the screens
 * around them count on it: a section hidden with the dialog it hosts, a row that ignores the clicks it does not
 * contain, a grid whose shortcuts stop at its own cells, text styles that must not reach the popup. A popup declared
 * in another one's content goes into that content: UI SDK ties a popup opened without a trigger of its own to the
 * popup around it by its place in the page alone, and would take one put in `<body>` for the outside of its parent.
 * An element the caller passes as `container` wins. `null` leaves the choice to UI SDK: where the popup is declared,
 * or the container of the popup around it, which a tooltip follows the same way. That is the case on the server and
 * while hydrating, so content kept mounted and rendered by the server is mounted again once `<body>` takes it.
 */
function usePopupContainer(own: Element | DocumentFragment | null | undefined) {
  const parent = React.useContext(ParentPopup)
  const body = React.useSyncExternalStore(neverChanges, () => document.body, () => null)
  if (own !== undefined) return own
  return parent === undefined ? body : parent
}

/**
 * Wraps a popup's content part, which takes `content` as its ref (the caller's own `contentRef` with it): the popups
 * declared in that part go into it.
 */
function PopupScope<T extends HTMLElement>({
  contentRef,
  children,
}: {
  contentRef?: React.Ref<T>
  children: (content: React.RefCallback<T>) => React.ReactNode
}) {
  const [content, setContent] = React.useState<HTMLElement | null>(null)
  const both = React.useCallback(
    (node: T | null) => {
      setContent(node)
      if (typeof contentRef !== "function") {
        if (contentRef) contentRef.current = node
        return
      }
      // A ref that returns its cleanup is not called again with `null`: ours hands that cleanup on.
      const cleanup = contentRef(node)
      if (typeof cleanup !== "function") return
      return () => {
        setContent(null)
        cleanup()
      }
    },
    [contentRef]
  )
  return <ParentPopup.Provider value={content}>{children(both)}</ParentPopup.Provider>
}

export { PopupScope, usePopupContainer }
