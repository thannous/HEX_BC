"use client";

import { Chip, ChipRow } from "@/components/ui/chips";
import type { AffaireManagerQueueFilter, AffaireManagerQueueSummary } from "./types";
import styles from "./AffairesList.module.css";

type ManagerQueueSummaryState = "idle" | "loading" | "ready" | "error" | "unavailable";

/** The manager's follow-up queue, read in expert mode only. */
export type AffairesManagerQueue = {
  filter: AffaireManagerQueueFilter;
  onFilterChange: (nextFilter: AffaireManagerQueueFilter) => void;
  summary: AffaireManagerQueueSummary | null;
  state: ManagerQueueSummaryState;
};

/** Why the counts are missing or partial; nothing once they are all there. */
function managerQueueNote({ summary, state }: AffairesManagerQueue): string | null {
  const incomplete = summary?.incompleteCount ?? 0;
  if (state === "loading" || state === "idle") return "Calcul des relances en cours…";
  if (state === "unavailable") return "Trop d’affaires pour calculer les relances. Affinez les filtres.";
  if (state === "error") return "Relances indisponibles. Rechargez la page.";
  if (incomplete > 0) return `Relances non calculées pour ${incomplete} affaire${incomplete > 1 ? "s" : ""}.`;
  return null;
}

/** The manager's queue as one line of filter chips above the table. */
export default function ManagerQueueFilters({ queue }: Readonly<{ queue: AffairesManagerQueue }>) {
  const counts = queue.state === "ready" ? queue.summary?.counts : undefined;
  const disabled = queue.state !== "ready" || (queue.summary?.incompleteCount ?? 0) > 0;
  const note = managerQueueNote(queue);
  const chips: Array<{ filter: AffaireManagerQueueFilter; label: string; count?: number }> = [
    { filter: "all", label: "Toutes" },
    { filter: "follow_up", label: "À relancer", count: counts?.followUp },
    { filter: "reservations", label: "Sous réserves", count: counts?.reservations },
    { filter: "revalidation", label: "À revalider", count: counts?.revalidation },
  ];

  return (
    <div className={styles.queue}>
      <p className="typo-meta">Relances</p>
      <ChipRow label="Filtrer par relance manager">
        {chips.map(({ filter, label, count }) => (
          <Chip
            key={filter}
            variant="filter"
            count={count}
            aria-pressed={queue.filter === filter}
            disabled={filter !== "all" && disabled}
            onClick={() => queue.onFilterChange(filter)}
          >
            {label}
          </Chip>
        ))}
      </ChipRow>
      {note ? <p className={styles.queueNote}>{note}</p> : null}
    </div>
  );
}
