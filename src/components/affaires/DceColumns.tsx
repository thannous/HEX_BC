import type { ReactNode } from "react";

const tones: Record<string, string> = {
  CCTP: "bg-violet-subtle text-violet",
  DPGF: "bg-success-subtle text-success",
  BOQ: "bg-success-subtle text-success",
  DQE: "bg-success-subtle text-success",
  BPU: "bg-success-subtle text-success",
  "Cadre de prix": "bg-success-subtle text-success",
  "Plan d’ensemble": "bg-info-subtle text-info",
  Plan: "bg-info-subtle text-info",
  "Détail / coupe": "bg-info-subtle text-info",
  Synoptique: "bg-warning-subtle text-warning",
};

export function formatTone(ext: string) {
  if (ext === "PDF") return "bg-danger-subtle text-danger";
  if (ext.startsWith("XLS")) return "bg-success-subtle text-success";
  return "bg-primary/10 text-primary";
}

// Shared by the header, linked files and individual files. On narrow screens
// the title can wrap below this strip without separating the nature from the format.
export function DceColumns({ selectable, checkbox, actions, nature, format }: {
  selectable: boolean;
  checkbox?: ReactNode;
  actions?: ReactNode;
  nature?: string;
  format?: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 @2xl:shrink-0">
      {selectable && <div className="flex w-4 items-center">{checkbox}</div>}
      <div className="flex w-16 items-center @2xl:w-28">
        {actions ?? <><span className="w-12 text-center">Favori</span><span className="w-16 text-center">Principale</span></>}
      </div>
      <div className="@2xl:w-32">
        {nature ? (
          <span className={"inline-block rounded-tag px-2 py-1 text-xs font-semibold " +
            (tones[nature] ?? "bg-surface-subtle text-foreground-secondary")}>
            {nature}
          </span>
        ) : "Nature"}
      </div>
      <div className="flex flex-wrap items-center gap-1 @2xl:w-32">{format ?? "Format"}</div>
    </div>
  );
}

export function DceColumnHead({ selectable }: { selectable: boolean }) {
  return (
    <div className="hidden items-center gap-2 border-t border-border-subtle bg-surface-subtle px-4 py-2 text-xs font-medium text-muted-foreground @2xl:flex">
      <DceColumns selectable={selectable} />
      <span>Document</span>
    </div>
  );
}
