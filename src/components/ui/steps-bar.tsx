"use client"

import * as React from "react"

import { NavigationLink } from "@/components/navigation/NavigationFeedback"
import { StepMarker, type Step } from "@/components/ui/steps"
import { cn } from "@/lib/utils"

import styles from "./numbered.module.css"

/** A step as `Steps` takes it. Its state is what the caller knows: a step before the current one is « upcoming » until
 *  its work is known to be « done ». */
export type StepsBarStep = Pick<Step, "id" | "title" | "state" | "href">

const STATE_WORD: Partial<Record<Step["state"], string>> = { done: "terminée", blocked: "bloquée", skipped: "sans objet" }

/**
 * The same steps as `Steps`, on one line over the work they lead to: a wizard, an import. On a narrow column only the
 * title of the current step shows; the others are still read out. Steps with an `href` are links, in a navigation of
 * that name.
 */
export function StepsBar({ label, steps, className }: Readonly<{
  /** Names the trail: « Étapes de l’import ». */
  label: string
  steps: readonly StepsBarStep[]
  className?: string
}>) {
  const navigation = steps.some(({ href }) => href)
  const Frame = navigation ? "nav" : "div"
  return (
    <Frame data-slot="steps-bar" aria-label={navigation ? label : undefined} className={cn(styles.barFrame, className)}>
      <ol aria-label={navigation ? undefined : label} className={styles.bar}>
        {steps.map((step, index) => {
          const current = step.state === "current" || step.state === "blocked" ? "step" as const : undefined
          const word = STATE_WORD[step.state]
          // The spaces separate the rank, the title and the state in the link's name; the flex row ignores them.
          const body = (
            <>
              <StepMarker number={index + 1} state={step.state} />{" "}
              <span className={styles.barTitle}>{step.title}</span>
              {word ? <>{" "}<span className="sr-only">({word})</span></> : null}
            </>
          )
          return (
            <li key={step.id} className={styles.barStep} data-state={step.state} aria-current={step.href ? undefined : current}>
              {step.href
                ? <NavigationLink href={step.href} className={styles.barRow} aria-current={current}>{body}</NavigationLink>
                : <span className={styles.barRow}>{body}</span>}
            </li>
          )
        })}
      </ol>
    </Frame>
  )
}
