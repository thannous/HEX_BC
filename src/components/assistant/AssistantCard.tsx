"use client";

import Link from "next/link";
import type { ComponentProps, ReactNode, Ref } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * A card in the assistant's conversation: a header (title, details, a meta
 * pushed to the end), a body, and a footer of pill buttons. It only lays out
 * what it is given: each card decides its own content and actions.
 */
export function AssistantCard({ title, details, meta, label, children, footer, titleRef }: {
  title: ReactNode;
  details?: ReactNode;
  meta?: ReactNode;
  label: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Makes the title focusable, for a card whose action removed the control that had the focus. */
  titleRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <article aria-label={label}
      className="rounded-[12px] border border-(--workbook-composer-border) bg-(--workbook-composer-card) text-[13px] leading-[1.45] text-(--workbook-composer-text)">
      <header className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 border-b border-(--workbook-composer-border) px-3 py-2">
        <h3 ref={titleRef} tabIndex={titleRef ? -1 : undefined} className="min-w-0 break-words font-[650] outline-none">{title}</h3>
        {details ? <span className="tabular-nums">{details}</span> : null}
        {meta ? <small className="ms-auto text-[11.5px] text-(--workbook-composer-muted)">{meta}</small> : null}
      </header>
      <div className="px-3 py-2">{children}</div>
      {footer ? <div className="flex flex-wrap gap-1.5 px-3 pb-2.5 pt-2">{footer}</div> : null}
    </article>
  );
}

export type AssistantCardRowProps = { label: string; detail?: string; value: string; total?: boolean };

/** Rows of a calculation: label, a muted detail aligned right, the value right without wrapping. */
export function AssistantCardRows({ rows }: { rows: readonly AssistantCardRowProps[] }) {
  return (
    <table className="w-full border-collapse tabular-nums">
      <tbody>
        {rows.map(({ label, detail, value, total }, index) => {
          // The first total row opens the total block with its rule.
          const opens = total && !rows[index - 1]?.total;
          const cell = cn("py-[3px]", total && "font-[650]", opens && "border-t border-(--workbook-composer-border) pt-1.5");
          return (
            <tr key={label}>
              <th scope="row" className={cn(cell, "text-start font-normal", total && "font-[650]")}>
                {label}
                {detail ? <span className="block text-[11.5px] font-normal text-(--workbook-composer-muted) min-[520px]:hidden">{detail}</span> : null}
              </th>
              <td className={cn(cell, "hidden pe-3 text-end text-(--workbook-composer-muted) [overflow-wrap:anywhere] min-[520px]:table-cell")}>{detail}</td>
              <td className={cn(cell, "whitespace-nowrap text-end")}>{value}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

const pill = "h-auto rounded-full border px-[11px] py-[5px] text-[12.5px] leading-[1.45] font-normal";

function pillClass(primary: boolean, push: boolean) {
  return cn(pill, primary
    ? "border-(--workbook-composer-send) bg-(--workbook-composer-send) font-[650] text-(--workbook-composer-send-text) hover:bg-(--workbook-composer-send-hover) hover:text-(--workbook-composer-send-text)"
    : "border-(--workbook-composer-border) bg-transparent text-(--workbook-composer-text) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)",
  push && "min-[520px]:ms-auto");
}

/** A pill button of a card footer. `primary` takes the accent; `push` moves it to the end of the row. */
export function AssistantCardButton({ primary = false, push = false, className, ...props }: ComponentProps<typeof Button> & {
  primary?: boolean; push?: boolean;
}) {
  return <Button variant="ghost" size="sm" {...props} className={cn(pillClass(primary, push), className)} />;
}

/** A card action that navigates, drawn as the other pills; `primary` takes the accent. */
export function AssistantCardLink({ primary = false, className, ...props }: ComponentProps<typeof Link> & { primary?: boolean }) {
  return (
    <Link {...props} className={cn(pillClass(primary, false),
      "inline-flex items-center outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", className)} />
  );
}
