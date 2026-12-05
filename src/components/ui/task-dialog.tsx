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
  bodyProps?: Omit<React.ComponentProps<"div">, "role" | "aria-label" | "tabIndex" | "children"> & { [data: `data-${string}`]: string | undefined }
  /** One muted line at the start of the footer: why the confirmation is disabled, or the reassurance before it. */
  footerNote?: React.ReactNode
  footerNoteId?: string
  /** A refusal or a lost answer, said above the footer's actions, where the confirmation was pressed. */
  footerAlert?: React.ReactNode
  /** The footer's actions, at its end: « Annuler » outline, then the one ink confirmation. */
  actions?: React.ReactNode
  /** Makes the title focusable (`tabIndex={-1}`), for a dialog that moves the focus to it when its body changes. */
  titleRef?: React.Ref<HTMLHeadingElement>
  children?: React.ReactNode
}

/**
 * The frame of a dialog that prepares, confirms and reports a task: a short title with its object under it and the close
 * button, pinned; a body that alone scrolls; a footer pinned under it, its note at the start and its actions at the end.
 * At most 720 px wide and never taller than the viewport less 32 px; under 640 px of width, a full-height sheet.
 */
export function TaskDialogContent({ title, meta, name, bodyLabel, bodyProps, footerNote, footerNoteId, footerAlert, actions,
  titleRef, className, children, ...props }: Readonly<TaskDialogContentProps>) {
  const nameId = React.useId()
  return (
    <DialogContent
      {...props}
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
        role="region"
        aria-label={bodyLabel}
        tabIndex={0}
        data-slot="task-dialog-body"
        className={cn("flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto overscroll-contain px-6 py-6 outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", bodyProps?.className)}
      >
        {children}
      </div>
      {footerNote || footerAlert || actions ? (
        <div data-slot="task-dialog-footer" className="flex flex-col gap-2 border-t border-border-subtle px-6 py-4">
          {footerAlert}
          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2">
            {footerNote ? (
              <p id={footerNoteId} data-slot="task-dialog-note"
                className="m-0 flex min-w-0 flex-[1_1_16rem] items-center gap-2 text-sm text-muted-foreground">
                {footerNote}
              </p>
            ) : null}
            {actions ? <div className="flex flex-wrap items-center justify-end gap-2">{actions}</div> : null}
          </div>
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
  return (
    <section aria-label={label} data-slot="task-outcome" className={cn("@container", className)}>
      {/* The figure needs less room than the destination and its choices. */}
      <div className="grid gap-x-8 gap-y-4 @min-[30rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex min-w-0 flex-col gap-4">
          <KeyFigure size="atelier" {...figure} />
          {segments && shownParts > 1 ? <StackedBar label={barLabel ?? label} segments={segments} /> : null}
        </div>
        {details || children ? (
          <div className="flex min-w-0 flex-col gap-4">
            {details ? <DefinitionList items={details} /> : null}
            {children}
          </div>
        ) : null}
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
