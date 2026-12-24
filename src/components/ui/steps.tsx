"use client"

import * as React from "react"
import { ChevronDown } from "lucide-react"

import { NavigationLink } from "@/components/navigation/NavigationFeedback"
import { StateSign } from "@/components/ui/state-sign"
import { cn } from "@/lib/utils"

import styles from "./numbered.module.css"

/** done: ink circle with a paper check; current: ink ring around the number, on a tinted row,
 *  aria-current="step"; upcoming: hairline ring, muted; blocked: the current step, stopped: the blocking sign in a
 *  danger circle, on the tinted row, aria-current="step" and its content open as the current step's; skipped: a step
 *  the work passed by and will not take (sans objet), a dashed ring, muted, its description saying why. */
export type StepState = "done" | "current" | "upcoming" | "blocked" | "skipped"

/** The step the work stands at: the current one, or the current one stopped. */
const isCurrentState = (state: StepState) => state === "current" || state === "blocked"

export type StepProgress = {
  /** From 0 to 1. */
  value: number
  /** Names the bar for assistive technologies: « Lecture des plans ». */
  label: string
  /** Read and shown instead of the percentage: « 3 passes sur 5 ». */
  valueText?: string
}

export type Step = {
  id: string
  title: React.ReactNode
  state: StepState
  /** One line under the title, cut with an ellipsis. */
  description?: React.ReactNode
  /** At the end of the row: a Badge with the step's status, or a fact (« 6 pièces », « 18 déc. »). */
  end?: React.ReactNode
  /** The hatched bar of a running step, under its row. */
  progress?: StepProgress
  /** Under the row while the step is open: the expanded step in « expand » mode, the current step otherwise. With
   *  `navigation`, after the list instead, as the navigation holds only the steps. */
  content?: React.ReactNode
  /** Its content stays open under its row though the step is not the current one (what is left to do on a step the
   *  work went past). Not in « expand » mode, where the reader opens one step at a time. */
  contentOpen?: boolean
  /** A step of a « select » or « expand » list that cannot be reached yet. */
  disabled?: boolean
  /** Makes the row a link, whatever the mode. A « #… » anchor stays a plain link, so the page hears the hash. */
  href?: string
  /** Replaces the name of a button or link row, « {number}. {title} » by default; its description and end
   *  then describe it, as they always do. */
  name?: string
}

type StepsBase = {
  /** Names the list: « Étapes de l'affaire ». */
  label: string
  steps: Step[]
  /** Wraps the list in a navigation landmark of that name, for steps that move between views. Only the list is the
   *  navigation: the open step's content follows it, as a region named by its step. */
  navigation?: boolean
  /** Closed steps keep their content mounted, hidden, so what was typed there survives a change of step. */
  keepContentMounted?: boolean
  className?: string
}

export type StepsProps = StepsBase & (
  /** Rows are text. */
  | { mode?: "static" }
  /** Rows are buttons; the screen makes the chosen one « current ». */
  | { mode: "select"; onSelect: (id: string) => void }
  /** Rows are disclosure buttons that open their step's content, one at a time. */
  | { mode: "expand"; open: string | null; onOpenChange: (id: string | null) => void }
)

/** The circle. Its number stays readable behind a sign, and a hidden full stop makes a row's name « 1. Titre ». */
export function StepMarker({ id, number, state }: { id?: string; number: number; state: StepState }) {
  const sign = state === "done" ? "validated" : state === "blocked" ? "blocking" : null
  return (
    <span id={id} className={styles.marker} data-state={state}>
      {/* The done check takes the circle's paper colour; the blocking sign keeps its red. */}
      {sign ? <StateSign kind={sign} className={state === "done" ? "text-current" : undefined} /> : <span aria-hidden="true">{number}</span>}
      {/* The rank is read from this one box: the circle is a grid, whose children Chromium names apart (« 2 . »). */}
      <span className="sr-only">{number}.</span>
    </span>
  )
}

function StepProgressBar({ progress }: { progress: StepProgress }) {
  const percent = Math.round(Math.min(1, Math.max(0, progress.value)) * 100)
  return (
    <div className={styles.progress}>
      <div
        role="progressbar"
        aria-label={progress.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={progress.valueText}
        className={styles.progressTrack}
      >
        <div className={styles.progressFill} style={{ inlineSize: `${percent}%` }} />
      </div>
      <span aria-hidden="true" className={cn("typo-data", styles.progressValue)}>
        {progress.valueText ?? `${percent} %`}
      </span>
    </div>
  )
}

/**
 * Numbered steps of the synthèse register: « Du plan au prix », the stages of an affaire, the steps of a
 * preparation. An ordered list named by `label`. In « select » and « expand » modes each row is a button the
 * keyboard reaches with Tab and presses with Enter or Space; a step with `href` is a link.
 */
export function Steps(props: Readonly<StepsProps>) {
  const { label, steps, navigation = false, keepContentMounted = false, className } = props
  const baseId = React.useId()
  const isOpen = (step: Step) => props.mode === "expand" && !step.href ? props.open === step.id && !step.disabled
    : isCurrentState(step.state) || step.contentOpen === true
  // A step's content is in the page while it is open, or always when closed steps keep theirs.
  const rendered = (step: Step) => Boolean(step.content) && (keepContentMounted || isOpen(step))
  const content = (step: Step, index: number) => {
    const id = `${baseId}-${index}`
    const open = isOpen(step)
    return (
      <div
        key={step.id}
        id={`${id}-content`}
        className={navigation ? styles.panel : styles.content}
        hidden={!open}
        // After a navigation, the content says which step it is.
        role={navigation ? "region" : undefined}
        aria-labelledby={navigation ? `${id}-number ${id}-title` : undefined}
      >
        {step.content}
      </div>
    )
  }
  const list = (
    <ol aria-label={navigation ? undefined : label} className={cn(styles.list, className)} data-slot="steps">
      {steps.map((step, index) => {
        const id = `${baseId}-${index}`
        const number = index + 1
        const expandable = props.mode === "expand" && !step.href
        const open = isOpen(step)
        const interactive = Boolean(step.href) || props.mode === "select" || props.mode === "expand"
        const current = isCurrentState(step.state) ? "step" as const : undefined
        const described = [step.description ? `${id}-description` : null, step.end ? `${id}-end` : null]
          .filter(Boolean).join(" ") || undefined
        const naming = {
          "aria-label": step.name,
          "aria-labelledby": step.name ? undefined : `${id}-number ${id}-title`,
          "aria-describedby": described,
          "aria-current": current,
        }
        const body = (
          <>
            <StepMarker id={`${id}-number`} number={number} state={step.state} />
            <span className={styles.text}>
              <span id={`${id}-title`} className={styles.title}>{step.title}</span>
              {step.description ? <span id={`${id}-description`} className={styles.description}>{step.description}</span> : null}
            </span>
            {step.end ? <span id={`${id}-end`} className={styles.end}>{step.end}</span> : null}
            {expandable && !step.disabled ? <ChevronDown aria-hidden="true" className={cn(styles.chevron, "size-4")} /> : null}
          </>
        )
        let header: React.ReactNode
        if (step.href) {
          header = step.href.startsWith("#")
            ? <a href={step.href} className={styles.header} {...naming}>{body}</a>
            : <NavigationLink href={step.href} className={styles.header} {...naming}>{body}</NavigationLink>
        } else if (props.mode === "select") {
          const { onSelect } = props
          header = (
            <button type="button" className={styles.header} disabled={step.disabled} onClick={() => onSelect(step.id)} {...naming}>
              {body}
            </button>
          )
        } else if (props.mode === "expand") {
          const { onOpenChange } = props
          header = (
            <button
              type="button"
              className={styles.header}
              disabled={step.disabled}
              aria-expanded={open}
              aria-controls={rendered(step) ? `${id}-content` : undefined}
              onClick={() => onOpenChange(open ? null : step.id)}
              {...naming}
            >
              {body}
            </button>
          )
        } else {
          header = <div className={styles.header}>{body}</div>
        }
        return (
          <li
            key={step.id}
            className={styles.step}
            data-state={step.state}
            // A row that takes the focus says it is the current step itself; a text row says it through its item.
            aria-current={interactive ? undefined : current}
          >
            {header}
            {step.progress ? <StepProgressBar progress={step.progress} /> : null}
            {!navigation && rendered(step) ? content(step, index) : null}
          </li>
        )
      })}
    </ol>
  )
  if (!navigation) return list
  return (
    <>
      <nav aria-label={label}>{list}</nav>
      {steps.map((step, index) => rendered(step) ? content(step, index) : null)}
    </>
  )
}
