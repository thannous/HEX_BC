"use client";

import { WorkspacePanel, workspaceContent } from "@/components/workspace";
import { cn } from "@/lib/utils";

/**
 * A numbered step of a lab panel: the number quiet in mono before the title, a fact (« 1 page », « 1 / 4 ») at the
 * end of the title line. Steps follow each other under a hairline. A heading, not a landmark: the panel is the one
 * region, and its steps are reached by their headings.
 */
export function LabStep({ index, title, fact, children }: Readonly<{
  index: number;
  title: string;
  fact?: React.ReactNode;
  children: React.ReactNode;
}>) {
  return (
    <section className={cn(workspaceContent.section, "border-t border-border-subtle pt-4 first:border-t-0 first:pt-0")}>
      <h3 className={cn(workspaceContent.sectionTitle, "flex h-6 items-center gap-2")}>
        <span className="typo-data font-normal text-muted-foreground" aria-hidden="true">{index}</span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
        {fact ? <span className="typo-data shrink-0 font-normal text-muted-foreground">{fact}</span> : null}
      </h3>
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
    </section>
  );
}

/** A labelled field of a lab panel: the label on its own line above the control. */
export function LabField({ label, htmlFor, className, children }: Readonly<{
  label: string;
  htmlFor: string;
  className?: string;
  children: React.ReactNode;
}>) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)}>
      <label htmlFor={htmlFor} className="text-xs text-muted-foreground">{label}</label>
      {children}
    </div>
  );
}

/**
 * « Historique et comparaison », under a screen's results: collapsed until opened, the number of reports, if any,
 * describing its button, a register table running to the panel's edges.
 */
export function LabHistoryPanel({ count, children }: Readonly<{ count: number; children: React.ReactNode }>) {
  return (
    <WorkspacePanel title="Historique et comparaison" count={count > 0 ? `${count} rapport${count > 1 ? "s" : ""}` : undefined} defaultCollapsed
      bodyClassName={cn(workspaceContent.flush, "relative")}>
      {children}
    </WorkspacePanel>
  );
}
