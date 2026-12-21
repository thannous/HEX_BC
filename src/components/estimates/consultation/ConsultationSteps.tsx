"use client";

import { createPortal } from "react-dom";
import { useSidebarSlot } from "@/components/shell/page-navigation";
import { Button } from "@/components/ui/button";
import { affairePurchasingHref } from "@/lib/affaires/sections";

export type Step = "needs" | "prepare" | "drafts" | "offers" | "costs";

export function ConsultationSteps({ projectId, inline, steps, current, select, pending }: {
  projectId?: string; inline?: boolean; current: Step; pending: boolean;
  steps: readonly { id: Step; label: string; count?: number; disabled?: boolean }[];
  select: (step: Step) => void;
}) {
  const slot = useSidebarSlot(inline && projectId ? affairePurchasingHref(projectId.toLowerCase(), true) : undefined);
  const controls = steps.map(({ id, label, count, disabled }) =>
    <Button key={id} type="button" aria-current={current === id ? "step" : undefined}
      variant={inline ? "ghost" : current === id ? "primary" : "outline"} disabled={disabled || pending}
      className={inline ? "h-auto min-h-11 min-w-0 justify-start rounded-l-none border-l-2 px-2 py-2 text-left whitespace-normal transition-none aria-[current=step]:border-l-primary aria-[current=step]:bg-accent aria-[current=step]:text-primary" : undefined}
      onClick={() => select(id)}>
      {label}{" "}
      {count != null && (inline ? count > 0 && <span className="ml-auto min-w-5 rounded-control bg-muted px-1 text-center text-xs tabular-nums">{count}</span> : " (" + count + ")")}
    </Button>);

  if (!inline) return <div role="group" aria-label="Étapes de la consultation" className="flex flex-wrap gap-2">{controls}</div>;
  const menu = <nav aria-label="Étapes de la consultation" className={slot
    ? "ml-4 grid gap-1 border-l border-border pl-1"
    : "sticky top-0 z-(--z-sticky) grid grid-cols-2 gap-1 rounded-card border border-border bg-surface p-1 sm:grid-cols-5"}>
    {controls}
  </nav>;
  return slot ? createPortal(menu, slot) : menu;
}
