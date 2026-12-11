"use client"

import * as DialogPrimitive from "@ui-sdk/react/dialog"
import * as React from "react"

import { DefinitionList, type DefinitionItem } from "@/components/ui/definition-list"
import { DialogContent } from "@/components/ui/dialog"
import { KeyFigure, type KeyFigureProps } from "@/components/ui/key-figure"
import { StackedBar, type StackedBarSegment } from "@/components/ui/stacked-bar"
import { StateSign, type StateSignKind } from "@/components/ui/state-sign"
import { cn } from "@/lib/utils"

type TaskDialogContentProps = Omit<React.ComponentProps<typeof DialogContent>, "title" | "children" | "size"> & {
  /** A short title that fits one line on a phone: « Envoyer au devis ». */
  title: string
  /** The object of the task under the title, on one muted line: a plan's name (through OneLine), a count. */
  meta?: React.ReactNode
  /**
   * The dialog's accessible name when the short title does not tell its object: « Envoyer le plan « P-201.pdf » au
   * devis ». Without it, the title names the dialog.
   */
  name?: string
  /** Names the scrolling body, a region reachable by keyboard so that it scrolls without a pointer. */
  bodyLabel: string
  bodyProps?: Omit<React.ComponentProps<"div">, "ref" | "role" | "aria-label" | "tabIndex" | "children"> & { [data: `data-${string}`]: string | undefined }
  /**
   * For a dialog whose task is to type something (a comment, a reason): it opens with the caret in the body's first text
   * field, so the member types at once, with a pen or a finger too. Without it the dialog opens on its body, which reads
   * from the top: the start of a dialog that is read, then confirmed. An explicit `initialFocus` wins over it.
   */
  opensInField?: boolean
  /**
   * One muted line at the start of the footer: why the confirmation is disabled, or what is under way. Kept whatever
   * `footerAlert` says, and announced when it appears or changes (a re-read that blocks the confirmation).
   */
  footerNote?: React.ReactNode
  /**
   * The closing reassurance before the confirmation (« Rien n’est écrit… »), said only while there is no `footerNote` and
   * no `footerAlert`: a refusal or a lost answer may contradict it.
   */
  footerReassurance?: React.ReactNode
  /**
   * The id of what describes the confirmation: the footer's alert and its note together, always rendered with the footer,
   * so that a confirmation's `aria-describedby` never points at nothing.
   */
  footerNoteId?: string
  /** A refusal or a lost answer, said at the start of the footer above its note, beside the confirmation pressed. */
  footerAlert?: React.ReactNode
  /** The footer's actions, at its end: « Annuler » outline, then the one ink confirmation. */
  actions?: React.ReactNode
  /** Makes the title focusable (`tabIndex={-1}`), for a dialog that moves the focus to it when its body changes. */
  titleRef?: React.Ref<HTMLHeadingElement>
  children?: React.ReactNode
}

/** The input types a member types into; a checkbox, a radio or a file input is chosen, not typed in. */
const TYPED_INPUT_TYPES = new Set(["text", "search", "email", "tel", "url", "number", "password"])

/** The body's first enabled field that a member types into, if it has one. */
function firstTypedField(body: HTMLElement | null) {
  for (const field of body?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input") ?? []) {
    if (field.disabled) continue
    if (field instanceof HTMLTextAreaElement || TYPED_INPUT_TYPES.has(field.type)) return field
  }
  return null
}

/** Whether a TaskOutcome is the outcome of a task dialog, which it then describes. */
const InTaskDialog = React.createContext(false)

/**
 * The frame of a dialog that prepares, confirms and reports a task: a short title with its object under it and the close
 * button, pinned; a body that alone scrolls; a footer pinned under it, its note at the start and its actions at the end.
 * At most 720 px wide and never taller than the viewport less 32 px; under 640 px of width, a full-height sheet. The
 * dialog is named by its title (or `name`) and described by its outcome (TaskOutcome) while one is shown.
 */
export function TaskDialogContent({ title, meta, name, bodyLabel, bodyProps, opensInField = false, footerNote,
  footerReassurance, footerNoteId, footerAlert, actions, titleRef, initialFocus, className, children,
  ...props }: Readonly<TaskDialogContentProps>) {
  const nameId = React.useId()
  const bodyRef = React.useRef<HTMLDivElement>(null)
  const actionsRef = React.useRef<HTMLDivElement>(null)
  // Which of the footer's actions held focus, as long as focus has not gone anywhere else since: an action that focus
  // leaves because it was disabled or replaced (a confirmation that becomes the link to its receipt) did not send it
  // elsewhere. The confirmation stands last.
  const actionHeldFocus = React.useRef<"confirmation" | "other" | null>(null)
  // When focus fell from an action to nowhere (or stays on it while it is disabled), it never stays lost inside the
  // modal: fallen from the confirmation, it goes to what stands in its place as soon as that can take it; fallen from
  // any other action (« Annuler » disabled while a request runs), it goes to the body, never to a confirmation that an
  // Enter would then press.
  React.useLayoutEffect(() => {
    const actionsElement = actionsRef.current
    const held = actionHeldFocus.current
    if (!held || !actionsElement) return
    const active = document.activeElement
    const lost = active === null || active === document.body || active.matches("[role=dialog]")
      || (actionsElement.contains(active) && active.matches(":disabled"))
    if (!lost) return
    if (held === "other") {
      actionHeldFocus.current = null
      bodyRef.current?.focus()
      return
    }
    const last = actionsElement.lastElementChild
    if (last instanceof HTMLElement && !last.matches(":disabled")) last.focus()
  })
  const note = footerNote ?? (footerAlert ? null : footerReassurance)
  return (
    <DialogContent
      {...props}
      // The body is focusable and comes before every field, so UI SDK's default lands on it. Read as the dialog opens; a
      // body without a typed field keeps that start (a target UI SDK cannot use would send focus to the dialog itself).
      initialFocus={initialFocus ?? (opensInField ? () => firstTypedField(bodyRef.current) ?? bodyRef.current : undefined)}
      {...(name ? { "aria-labelledby": nameId } : {})}
      data-slot="task-dialog"
      className={cn(
        "gap-0 overflow-hidden p-0 shadow-md sm:max-w-[45rem] sm:p-0",
        "max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0",
        className,
      )}
    >
      <div data-slot="task-dialog-header" className="flex min-w-0 flex-col gap-1 border-b border-border-subtle px-6 pt-6 pb-4 pe-12">
        <DialogPrimitive.DialogTitle ref={titleRef} tabIndex={titleRef ? -1 : undefined}
          className="m-0 truncate font-sans text-lg leading-snug font-semibold tracking-heading text-foreground outline-none">
          {title}
        </DialogPrimitive.DialogTitle>
        {meta ? <div data-slot="task-dialog-meta" className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">{meta}</div> : null}
        {name ? <span id={nameId} hidden>{name}</span> : null}
      </div>
      <div
        {...bodyProps}
        ref={bodyRef}
        role="region"
        aria-label={bodyLabel}
        tabIndex={0}
        data-slot="task-dialog-body"
        className={cn("flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-6 py-6 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", bodyProps?.className)}
      >
        <InTaskDialog.Provider value={true}>{children}</InTaskDialog.Provider>
      </div>
      {footerNote || footerReassurance || footerAlert || actions ? (
        <div data-slot="task-dialog-footer"
          className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-border-subtle px-6 py-4">
          <div id={footerNoteId} data-slot="task-dialog-status" className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
            {footerAlert}
            {/* Always there, so that a reason that appears after a re-read is announced. */}
            <p role="status" data-slot="task-dialog-note" className="m-0 flex min-w-0 items-center gap-2 text-sm text-muted-foreground">
              {note}
            </p>
          </div>
          {actions ? (
            <div ref={actionsRef} className="flex flex-wrap items-center justify-end gap-2"
              onFocus={(event) => {
                const confirmation = event.currentTarget.lastElementChild
                actionHeldFocus.current = confirmation !== null && confirmation.contains(event.target) ? "confirmation" : "other"
              }}
              onBlur={(event) => {
                // UI SDK can park focus on this dialog while its confirmation is disabled.
                // Keep the handoff to the replacement action unless the member moved elsewhere.
                if (event.target.matches(":disabled") && event.relatedTarget === event.currentTarget.closest('[role="dialog"]')) return
                if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget)) actionHeldFocus.current = null
              }}>
              {actions}
            </div>
          ) : null}
        </div>
      ) : null}
    </DialogContent>
  )
}

/**
 * What a task leads to, read first: its key figure and the bar of its parts on one side, where it goes on the other (a
 * definition list, then the choices that change it). Side by side from 560 px, stacked under.
 */
export function TaskOutcome({ label, figure, segments, barLabel, details, children, className }: Readonly<{
  /** Names the block for assistive technologies: « Résultat de l’envoi ». */
  label: string
  figure: KeyFigureProps
  /** Drawn only when at least two parts are not zero: one part alone says nothing a bar would add. */
  segments?: StackedBarSegment[]
  barLabel?: string
  details?: DefinitionItem[]
  children?: React.ReactNode
  className?: string
}>) {
  const shownParts = (segments ?? []).filter((segment) => segment.value > 0).length
  // In a task dialog, the figure and where it goes describe the dialog (its DialogDescription); the choices under them do
  // not. The description's own box takes no room: its two parts sit in the grid's columns.
  const described = React.useContext(InTaskDialog)
  const parts = (
    <>
      <div className={cn("flex min-w-0 flex-col gap-4", children && "@min-[30rem]:row-span-2")}>
        <KeyFigure size="atelier" {...figure} />
        {segments && shownParts > 1 ? <StackedBar label={barLabel ?? label} segments={segments} /> : null}
      </div>
      {details ? <div className="min-w-0 @min-[30rem]:col-start-2"><DefinitionList items={details} /></div> : null}
    </>
  )
  return (
    <section aria-label={label} data-slot="task-outcome" className={cn("@container", className)}>
      {/* The figure needs less room than the destination and its choices; the second row takes the figure's extra height. */}
      <div className={cn("grid gap-x-8 gap-y-4 @min-[30rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
        children && "@min-[30rem]:grid-rows-[auto_1fr]")}>
        {described ? <DialogPrimitive.DialogDescription render={<div className="contents" />}>{parts}</DialogPrimitive.DialogDescription>
          : parts}
        {children ? <div className="flex min-w-0 flex-col gap-4 @min-[30rem]:col-start-2">{children}</div> : null}
      </div>
    </section>
  )
}

/**
 * A reason said in the footer's note, beside the confirmation it holds back: its state sign, then its words, in a span of
 * their own so that the words read alone.
 */
export function TaskReason({ kind, children }: Readonly<{ kind: StateSignKind; children: React.ReactNode }>) {
  return <><StateSign kind={kind} /><span>{children}</span></>
}

/** A titled part of a task dialog's body: « Ce qui part », « Ce qui ne part pas ». Geist 13/600 title, its count beside. */
export function TaskSection({ id, title, count, children, className, ...props }: Readonly<{
  id: string
  title: React.ReactNode
  count?: React.ReactNode
  children?: React.ReactNode
  className?: string
} & Omit<React.HTMLAttributes<HTMLElement>, "title" | "id">>) {
  return (
    <section aria-labelledby={id} data-slot="task-section" className={cn("flex min-w-0 flex-col gap-2", className)} {...props}>
      <h3 id={id} className="m-0 flex items-baseline gap-2 text-xs font-semibold text-foreground">
        {title}
        {count !== undefined ? <span className="typo-meta">{count}</span> : null}
      </h3>
      {children}
    </section>
  )
}
