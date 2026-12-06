"use client";

import { X } from "lucide-react";
import { useState, type ComponentProps, type ReactNode, type Ref } from "react";

import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { AssistantActionChip } from "@/lib/assistant/dock-presentation";
import { cn } from "@/lib/utils";

/**
 * A pill of the row above the field (board, « Ce que l'écran attend »): 28 px, paper and hairline, its count in figures;
 * 44 px under 64rem, where it is touched.
 */
function AssistantChip({ className, children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button type="button" variant="ghost" size="xs" {...props}
      className={cn("h-auto min-h-7 max-w-full gap-1 whitespace-normal rounded-full border border-(--workbook-composer-border) bg-(--workbook-composer-surface) px-2 py-1 text-start text-xs font-normal leading-tight text-(--workbook-composer-text) hover:border-(--workbook-composer-muted) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text) max-lg:min-h-11", className)}>
      {children}
    </Button>
  );
}

export function AssistantChipRow({ label, children }: { label: string; children: ReactNode }) {
  return <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">{children}</div>;
}

/** The chips that draw a card in the conversation: one card is read at a time. */
const CARD_CHIPS: ReadonlySet<AssistantActionChip["kind"]> = new Set(["explain", "send_blockers"]);
/** Three actions at most in the row; the others wait behind one quiet control. */
const SHOWN_CHIPS = 3;

const count = (value: string) => <b className="font-mono font-medium tabular-nums">{value}</b>;

/**
 * The page's actions, nearest to the selection first (the order `assistantActionChips` gives): three in the row, the
 * others behind « +n », which shows them in the row.
 */
export function AssistantActionChips({ chips, onAction, busy = null, held = false }: {
  chips: readonly AssistantActionChip[];
  onAction(kind: AssistantActionChip["kind"]): void;
  /**
   * The card being read: its chip says so, and every card chip is disabled until it is drawn, never silently ignored.
   * They stay focusable (`aria-disabled`), so the focus stays where it was; the action ignores a second request.
   */
  busy?: AssistantActionChip["kind"] | null;
  /** The conversation is held while it is read: every chip is disabled the same way, and comes back once it is read. */
  held?: boolean;
}) {
  const [all, setAll] = useState(false);
  if (!chips.length) return null;
  const more = chips.length - SHOWN_CHIPS;
  const shown = all || more <= 0 ? chips : chips.slice(0, SHOWN_CHIPS);
  return (
    <AssistantChipRow label="Actions de la page">
      {shown.map((chip) => (
        <AssistantChip key={chip.kind} aria-busy={busy === chip.kind || undefined}
          aria-disabled={held || busy === chip.kind || (busy !== null && CARD_CHIPS.has(busy) && CARD_CHIPS.has(chip.kind)) || undefined}
          onClick={() => { if (!held) onAction(chip.kind); }}>
          {chip.kind === "explain" || chip.kind === "send_blockers" || chip.count === null ? null : <>{count(chip.count)}{" "}</>}
          {chip.label}
          {/* The send chip reads as a question: its count of blockers follows it. */}
          {chip.kind === "send_blockers" && chip.count !== null ? <>{" "}{count(chip.count)}</> : null}
        </AssistantChip>
      ))}
      {more > 0 ? (
        <Button type="button" variant="ghost" size="xs" aria-expanded={all} onClick={() => setAll((current) => !current)}
          aria-label={all ? "Moins d’actions" : more > 1 ? `${more} autres actions` : "1 autre action"}
          className="h-7 rounded-full px-2 font-mono text-xs font-normal text-(--workbook-composer-muted) hover:bg-(--workbook-composer-control) hover:text-(--workbook-composer-text) max-lg:h-11 max-lg:min-w-11">
          {all ? "−" : `+${more}`}
        </Button>
      ) : null}
    </AssistantChipRow>
  );
}

/**
 * What the next message is about, at the start of the field, and the gesture that removes it: the message then falls to
 * the next label. The button takes the label's place in the tab order.
 */
export function AssistantContextLabel({ label, onRemove, buttonRef }: {
  label: string; onRemove(): void; buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <span className="inline-flex h-6 min-w-0 max-w-full items-center gap-1 rounded-tag bg-(--workbook-composer-control) ps-2 text-xs text-(--workbook-composer-text)">
      <span title={label} data-testid="assistant-context-chip" className="truncate">{label}</span>
      {/* 16 px in the tag; under 64rem its target grows to 44 px around it, the tag keeping its height. */}
      <IconButton ref={buttonRef} type="button" size="icon-xs" label={`Retirer ${label} du message`} icon={<X aria-hidden="true" className="size-3" />}
        onClick={onRemove}
        className="me-1 size-4 shrink-0 rounded-tag text-(--workbook-composer-muted) hover:bg-transparent hover:text-(--workbook-composer-text) max-lg:-my-(--assistant-tag-target-overhang) max-lg:me-0 max-lg:size-11" />
    </span>
  );
}
