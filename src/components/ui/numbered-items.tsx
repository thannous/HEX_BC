import type * as React from "react"

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback"
import { StateSign, type StateSignKind } from "@/components/ui/state-sign"
import { cn } from "@/lib/utils"

import styles from "./numbered.module.css"

export type NumberedItem = {
  id: string
  /** On two lines at most; the whole text stays in its title. */
  title: string
  /** Where the item is handled: its title is the link, so the item needs no other one saying it. */
  href?: string
  /** Puts a state sign in the circle instead of the rank, for an item that is a state rather than a rank. */
  sign?: StateSignKind
  /** A Badge: « Bloquant », « À trancher », « À noter ». */
  tag?: React.ReactNode
  /** One sentence under the title. */
  sentence?: React.ReactNode
  /** A link or a small button under the sentence. */
  action?: React.ReactNode
  /** What the item opens under its action (a short form, a detail), across the item's whole width. */
  content?: React.ReactNode
  /**
   * Attributes of the item's whole body, its title, sentence, action and content together: `role: "group"` with an
   * `aria-label` for a choice to make, which is then read and found as one, its title and sentence with its choices.
   */
  bodyProps?: { role?: "group"; "aria-label"?: string } & { [data: `data-${string}`]: string | undefined }
  /** Gives the item this id, so a link elsewhere can bring it into view and move the focus to it. */
  anchorId?: string
}

/**
 * Numbered items of the synthèse register: points to handle, points to clarify, decisions to make before a send.
 * An ordered list named by `label`; the tag carries the item's severity in words.
 */
export function NumberedItems({ label, items, className }: Readonly<{
  /** Names the list: « Points à traiter ». */
  label: string
  items: NumberedItem[]
  className?: string
}>) {
  return (
    <ol aria-label={label} className={cn(styles.list, styles.items, className)} data-slot="numbered-items">
      {items.map((item, index) => (
        <li key={item.id} id={item.anchorId} tabIndex={item.anchorId ? -1 : undefined} className={styles.item}>
          <span className={styles.marker}>
            {item.sign ? <><StateSign kind={item.sign} /><span className="sr-only">{index + 1}.</span></> : index + 1}
          </span>
          <div {...item.bodyProps} className={styles.itemBody}>
            <div className={styles.itemHead}>
              {item.href
                ? <Link href={item.href} title={item.title} className={cn(styles.itemTitle, styles.itemLink)}>{item.title}</Link>
                : <span title={item.title} className={styles.itemTitle}>{item.title}</span>}
              {item.tag}
            </div>
            {item.sentence ? <p className={styles.itemSentence}>{item.sentence}</p> : null}
            {item.action}
            {item.content ? <div className={styles.itemContent}>{item.content}</div> : null}
          </div>
        </li>
      ))}
    </ol>
  )
}
