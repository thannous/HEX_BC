"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode, Ref } from "react";

import { Button, buttonVariants } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { StateSign, type StateSignKind } from "@/components/ui/state-sign";
import { cn } from "@/lib/utils";

/**
 * The frame of every card in the assistant's conversation, the board's « fiche »: a meta line (what the card concerns,
 * its place at the end), the title and its muted sentence, the body (rows, notes, notices) under a rule, and the
 * actions under another, with the sentence that says what they save. It only lays out what it is given: each card
 * decides its content and actions, and draws them with the parts below.
 */
export function AssistantCard({ label, meta, position, title, titleRef, summary, children, footer, note }: {
  label: string;
  /** The meta line: what the card reads or proposes on (« Calcul enregistré · brouillon », « Ligne à chiffrer »). */
  meta?: string;
  /** At the end of the meta line, in figures: the card's place in its list, the time of its reading. */
  position?: ReactNode;
  /** A string stays on one line, its whole text in its title. */
  title: ReactNode;
  /** The title, for a card whose action removed the control that had the focus. */
  titleRef?: Ref<HTMLHeadingElement>;
  /** The muted sentence under the title: the lot, the quantity, the number of lines. */
  summary?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Under the actions: what is saved, and when (« Rien n’est enregistré avant « Appliquer ». »). */
  note?: ReactNode;
}) {
  return (
    <article aria-label={label} data-slot="assistant-card"
      className="@container flex w-full min-w-0 max-w-(--assistant-card-max-inline-size) flex-col rounded-card border border-(--workbook-composer-border) bg-(--workbook-composer-card) text-sm leading-reading text-(--workbook-composer-text)">
      <header className="flex min-w-0 flex-col gap-1 px-4 py-2">
        {meta || position ? (
          // The meta stays a text of this line, so that the line reads as one phrase: « Ligne à chiffrer 1 / 3 ».
          <p className="typo-meta m-0 flex flex-wrap items-baseline justify-between gap-x-4 text-(--workbook-composer-muted)">
            {meta}{position ? <>{" "}<span className="typo-data ms-auto font-normal normal-case tracking-normal">{position}</span></> : null}
          </p>
        ) : null}
        {/* Focusable by script only: the focus comes here when what had it leaves (a chip row, a « Suivant »). */}
        <h3 ref={titleRef} tabIndex={-1} className="m-0 min-w-0 break-words text-sm font-semibold outline-none">
          {typeof title === "string" ? <OneLine>{title}</OneLine> : title}
        </h3>
        {summary ? <p className="m-0 min-w-0 break-words text-(--workbook-composer-muted)">{summary}</p> : null}
      </header>
      <div data-slot="assistant-card-body" className="flex min-w-0 flex-col gap-2 border-t border-(--workbook-composer-rule) px-4 py-2">
        {children}
      </div>
      {footer || note ? (
        <div data-slot="assistant-card-footer" className="flex min-w-0 flex-col gap-1 border-t border-(--workbook-composer-rule) px-4 py-2">
          {footer ? <div className="flex flex-wrap items-center gap-2">{footer}</div> : null}
          {note ? <p className="m-0 text-xs text-(--workbook-composer-muted)">{note}</p> : null}
        </div>
      ) : null}
    </article>
  );
}

export type AssistantCardRowProps = { label: string; detail?: string; value: string; total?: boolean };

/**
 * Rows of a calculation, read row by row: the term, a muted detail (its operands), the value at the end in figures.
 * A table rather than a definition list, because a row has three cells; in a narrow card the detail goes under its term.
 */
export function AssistantCardRows({ rows }: { rows: readonly AssistantCardRowProps[] }) {
  return (
    <table className="w-full border-collapse">
      <tbody>
        {rows.map(({ label, detail, value, total }, index) => {
          // The first total row opens the total block with its rule.
          const opens = total && !rows[index - 1]?.total;
          const cell = cn("py-1 align-baseline", opens && "border-t border-(--workbook-composer-rule) pt-2");
          return (
            <tr key={label}>
              <th scope="row" className={cn(cell, "text-start font-normal text-(--workbook-composer-muted)", total && "font-semibold text-(--workbook-composer-text)")}>
                {label}
                {detail ? <span className="block text-xs font-normal text-(--workbook-composer-muted) @min-[28rem]:hidden">{detail}</span> : null}
              </th>
              <td className={cn(cell, "hidden pe-4 text-end text-xs text-(--workbook-composer-muted) [overflow-wrap:anywhere] @min-[28rem]:table-cell")}>{detail}</td>
              <td className={cn(cell, "typo-data whitespace-nowrap text-end", total && "font-semibold")}>{value}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/**
 * The weight of an action: `ink` is the card's one gesture that writes or decides, `outline` its other answer
 * (« Ignorer »), `quiet` what reads or moves on.
 */
export type AssistantCardTone = "ink" | "outline" | "quiet";

const VARIANTS = { ink: "primary", outline: "outline", quiet: "ghost" } as const satisfies Record<AssistantCardTone, string>;

function actionClass(tone: AssistantCardTone, push: boolean) {
  return cn("font-medium",
    tone === "outline" && "bg-transparent text-(--workbook-composer-text)",
    tone === "quiet" && "px-2 text-foreground-secondary",
    // In a card wide enough, what moves on stands apart at the end of the row; narrower, it follows the others.
    push && "@min-[24rem]:ms-auto");
}

/** An action of a card, 36 px; `push` moves it to the end of the row. */
export function AssistantCardButton({ tone, push = false, className, ...props }: Omit<ComponentProps<typeof Button>, "variant" | "size"> & {
  tone: AssistantCardTone; push?: boolean;
}) {
  return <Button variant={VARIANTS[tone]} size="md" {...props} className={cn(actionClass(tone, push), className)} />;
}

/** A card action that navigates, drawn as the other actions. */
export function AssistantCardLink({ tone, push = false, className, ...props }: ComponentProps<typeof Link> & {
  tone: AssistantCardTone; push?: boolean;
}) {
  return <Link data-variant={VARIANTS[tone]} {...props}
    className={cn(buttonVariants({ variant: VARIANTS[tone], size: "md" }), actionClass(tone, push), className)} />;
}

/** The end of a row of actions when there is nothing left to move on to: a quiet sentence in the place of the action. */
export function AssistantCardEnd({ children }: { children: ReactNode }) {
  return <p className="m-0 py-2 text-(--workbook-composer-muted) @min-[24rem]:ms-auto">{children}</p>;
}

const INLINE = "text-(--workbook-composer-accent) underline underline-offset-2 outline-none hover:text-(--workbook-composer-accent-hover) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** A link inside a card's text: a line named under its flag, a register. */
export function AssistantCardInlineLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link {...props} className={cn(INLINE, "rounded-tag", className)} />;
}

/**
 * A link that opens what a figure comes from (a document at its page, the evidence of a measure) without leaving the
 * page. A `reference` (« CCTP lot 12.pdf, p. 14 ») is written as data, on one line, its whole text in its title.
 */
export function AssistantCardSource({ children, reference = false, onClick }: { children: string; reference?: boolean; onClick(): void }) {
  return (
    <Button type="button" variant="link" size="xs" onClick={onClick}
      className={cn(INLINE, "h-auto min-w-0 max-w-full justify-start rounded-tag p-0 align-baseline text-start font-normal active:not-aria-[haspopup]:scale-100",
        reference ? "typo-data" : "text-[length:inherit]")}>
      {reference ? <OneLine>{children}</OneLine> : children}
    </Button>
  );
}

/** A sentence of a card: muted for what explains, plain for what answers a gesture (a refusal, a result). */
export function AssistantCardNote({ tone = "muted", className, ...props }: ComponentProps<"p"> & { tone?: "muted" | "plain" }) {
  return <p {...props} className={cn("m-0", tone === "muted" ? "text-xs text-(--workbook-composer-muted)" : "text-sm", className)} />;
}

/** A state beside its word: validated, to verify, blocking. The word carries the meaning, the sign its shape. */
export function AssistantCardState({ kind, children }: { kind: StateSignKind; children: ReactNode }) {
  // Inline with the text, so the sign keeps the word's baseline and stays before its first line when it wraps.
  return <span><StateSign kind={kind} className="me-1 inline-block align-[-0.125em]" />{children}</span>;
}
