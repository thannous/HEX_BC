import type { ReactNode } from "react";

/**
 * The scroll region of a list table. From md the region is bounded by the screen (above the shell's bottom band) and
 * scrolls both ways under its stuck header row: its sideways scrollbar stays on screen instead of under the last of up
 * to 100 rows. On a phone the page scrolls the rows and a swipe the columns. The table's `thead` carries
 * `sticky top-0 z-10`.
 */
export function TableScrollRegion({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      className="relative overflow-x-auto md:max-h-[calc(100dvh-var(--shell-bottom-offset)-var(--space-4))] md:overflow-y-auto"
      role="region"
      aria-label={label}
      tabIndex={0}
    >
      {children}
    </div>
  );
}
