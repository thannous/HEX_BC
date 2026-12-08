"use client";

import { Select, SelectContent, SelectItem, SelectItemIndicator, SelectList, SelectTrigger, SelectValue } from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import { useId, useState } from "react";

import { controlSizes, controlSurface, type ControlSize } from "@/components/ui/input";
import { usePopupContainer } from "@/components/ui/popup-container";
import { cn } from "@/lib/utils";

export type ImportChoice<Value extends string> = { value: Value; label: string; help: string };

export function ItemTemplateImportSelect<Value extends string>({ id, label, value, choices, onChange, disabled, size = "md" }: {
  id?: string;
  label?: string;
  value: Value;
  choices: ImportChoice<Value>[];
  onChange: (value: Value) => void;
  disabled?: boolean;
  size?: ControlSize;
}) {
  const descriptionId = useId();
  const container = usePopupContainer(undefined);
  const [highlighted, setHighlighted] = useState<Value | null>(null);
  const active = choices.find((choice) => choice.value === (highlighted ?? value));

  return <Select<Value> items={choices} value={value} disabled={disabled} onHighlight={setHighlighted}
    onOpenChange={(open) => { if (!open) setHighlighted(null); }}
    onValueChange={(next) => { if (next !== null) onChange(next); }}>
    <SelectTrigger id={id} aria-label={label}
      className={cn(controlSurface, controlSizes[size], "flex w-full cursor-pointer items-center justify-between gap-2 pointer-coarse:h-11 pointer-coarse:text-base")}>
      <SelectValue className="truncate text-start" />
      <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </SelectTrigger>
    <SelectContent container={container} align="start" sideOffset={4} alignItemWithTrigger={false}
      className="flex max-h-[min(24rem,var(--available-height))] w-[max(18rem,var(--anchor-width))] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-control border border-border bg-surface text-foreground shadow-modal outline-none">
      <SelectList className="min-h-0 overflow-y-auto overscroll-contain p-1">
        {choices.map((choice, index) => <SelectItem key={choice.value} value={choice.value} label={choice.label}
          aria-label={choice.label} aria-describedby={`${descriptionId}-${index}`}
          className="flex cursor-pointer items-start justify-between gap-3 rounded-tag px-3 py-1.5 text-sm outline-none data-highlighted:bg-muted pointer-coarse:min-h-11 pointer-coarse:py-2">
          <span className="min-w-0">
            <span className="block wrap-anywhere">{choice.label}</span>
            <span id={`${descriptionId}-${index}`} className="sr-only text-xs text-muted-foreground pointer-coarse:not-sr-only pointer-coarse:mt-0.5 pointer-coarse:block pointer-coarse:wrap-anywhere">
              {choice.help}
            </span>
          </span>
          <SelectItemIndicator className="mt-0.5 shrink-0">
            <Check aria-hidden="true" className="size-4" />
          </SelectItemIndicator>
        </SelectItem>)}
      </SelectList>
      {/* A separate description area keeps the options in place when the pointer or keyboard highlight moves. */}
      <div data-slot="import-choice-help" aria-hidden="true" className="h-20 shrink-0 overflow-y-auto border-t border-border bg-surface-subtle px-4 py-2 text-xs wrap-anywhere text-muted-foreground pointer-coarse:hidden">
        <p className="truncate font-medium text-foreground">{active?.label}</p>
        <p>{active?.help}</p>
      </div>
    </SelectContent>
  </Select>;
}
