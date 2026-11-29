"use client";

import { useState } from "react";

import { SKIPPED_CORRECTION_LABELS, type WorkbookCorrectionsRead } from "@/lib/catalogue/costing-workbook-corrections";

import { boundedPage, DECISIONS_PER_PAGE, formatCount, ReviewPager } from "./shared";

/** The lines of a corrections file the screen did not apply, and why. */
export type SkippedCorrection = WorkbookCorrectionsRead["skipped"][number];

export function SkippedCorrections({ entries }: Readonly<{ entries: SkippedCorrection[] }>) {
  const [page, setPage] = useState(0);
  const current = boundedPage(page, entries.length);
  const start = current * DECISIONS_PER_PAGE;
  if (entries.length === 0) return null;
  return (
    <details className="space-y-2 text-xs text-muted-foreground">
      <summary className="cursor-pointer">Voir les corrections écartées</summary>
      <ReviewPager page={current} total={entries.length} onSelect={setPage} />
      <ul className="space-y-1">
        {entries.slice(start, start + DECISIONS_PER_PAGE).map(({ line, address, reason }) => (
          <li key={line}>{`Ligne ${formatCount(line)}${address ? ` · ${address}` : ""} · ${SKIPPED_CORRECTION_LABELS[reason]}`}</li>
        ))}
      </ul>
    </details>
  );
}
