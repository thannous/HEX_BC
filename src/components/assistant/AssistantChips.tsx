"use client";

import { Sparkles, X } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { AssistantActionChip } from "@/lib/assistant/dock-presentation";
import { cn } from "@/lib/utils";

/** A pill of the row above the composer: a page action. */
function AssistantChip({ className, children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button type="button" variant="ghost" size="sm" {...props}
      className={cn("h-auto min-h-6 max-w-full gap-2 whitespace-normal rounded-full border border-(--workbook-composer-border) bg-(--workbook-composer-control) px-2 py-1 text-start text-sm font-normal leading-reading text-(--workbook-composer-text) hover:border-(--workbook-composer-muted) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text)", className)}>
      {children}
    </Button>
  );
}

export function AssistantChipRow({ label, children }: { label: string; children: ReactNode }) {
  return <div role="group" aria-label={label} className="flex flex-wrap gap-2 px-4 pt-2">{children}</div>;
}

/** The chips that draw a card in the conversation: one card is read at a time. */
const CARD_CHIPS: ReadonlySet<AssistantActionChip["kind"]> = new Set(["explain", "send_blockers"]);

/** The page's actions, each with its counter in the accent colour. */
export function AssistantActionChips({ chips, onAction, busy = null }: {
  chips: readonly AssistantActionChip[];
  onAction(kind: AssistantActionChip["kind"]): void;
  /**
   * The card being read: its chip says so, and every card chip is disabled until it is drawn, never silently ignored.
   * They stay focusable (`aria-disabled`), so the focus stays where it was; the action ignores a second request.
   */
  busy?: AssistantActionChip["kind"] | null;
}) {
  if (!chips.length) return null;
  return (
    <AssistantChipRow label="Actions de la page">
      {chips.map((chip) => (
        <AssistantChip key={chip.kind} aria-busy={busy === chip.kind || undefined}
          aria-disabled={busy === chip.kind || (busy !== null && CARD_CHIPS.has(busy) && CARD_CHIPS.has(chip.kind)) || undefined}
          onClick={() => onAction(chip.kind)}>
          {chip.kind === "explain"
            ? <Sparkles aria-hidden="true" className="size-[13px] text-(--workbook-composer-send)" />
            : chip.kind === "send_blockers" || chip.count === null ? null
              : <><b className="font-semibold tabular-nums text-(--workbook-composer-send)">{chip.count}</b>{" "}</>}
          {chip.label}
          {/* The send chip reads as a question: its count of blockers follows it. */}
          {chip.kind === "send_blockers" && chip.count !== null
            ? <>{" "}<b className="font-semibold tabular-nums text-(--workbook-composer-send)">{chip.count}</b></> : null}
        </AssistantChip>
      ))}
    </AssistantChipRow>
  );
}

/**
 * What the next message is about, at the top of the composer, and the gesture that removes it: the message then falls
 * to the next label. The button takes the label's place in the tab order.
 */
export function AssistantContextLabel({ label, onRemove, buttonRef }: {
  label: string; onRemove(): void; buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-control bg-(--workbook-composer-control) pl-2 text-xs text-(--workbook-composer-text)">
      <i aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-(--workbook-composer-send)" />
      <span title={label} data-testid="assistant-context-chip" className="truncate">{label}</span>
      <IconButton ref={buttonRef} type="button" size="icon-xs" label={`Retirer ${label} du message`} icon={<X aria-hidden="true" />}
        className="shrink-0 text-(--workbook-composer-text) hover:bg-(--workbook-composer-surface) hover:text-(--workbook-composer-text)"
        onClick={onRemove} />
    </span>
  );
}
