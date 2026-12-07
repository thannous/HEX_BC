"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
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

function formatManagerQueueCount(count: number, label: string): string {
  return `${count} affaire${count > 1 ? "s" : ""} ${label}`;
}

function managerQueueSentence({ filter, summary, state }: AffairesManagerQueue): string {
  const counts = summary?.counts ?? { followUp: 0, reservations: 0, revalidation: 0 };
  const incomplete = summary?.incompleteCount ?? 0;
  if (state === "loading" || state === "idle") return "Qualification manager en cours sur le portefeuille.";
  if (state === "unavailable") return "Qualification indisponible pour ce volume, affinez les filtres.";
  if (state === "error") {
    return "Qualification manager indisponible pour ce portefeuille. Affinez les filtres ou rechargez la page pour réessayer.";
  }
  if (incomplete > 0) {
    return `Qualification manager incomplète sur ${incomplete} affaire${incomplete > 1 ? "s" : ""} du portefeuille.`;
  }
  const followUp = formatManagerQueueCount(counts.followUp, "à relancer en priorité");
  const reservations = formatManagerQueueCount(counts.reservations, "à revoir sous réserves");
  const revalidation = formatManagerQueueCount(counts.revalidation, "à rouvrir en revalidation");
  if (filter === "all") return `${followUp}, ${reservations} et ${revalidation} dans le portefeuille.`;
  if (filter === "reservations") return `${reservations} dans le portefeuille.`;
  if (filter === "revalidation") return `${revalidation} dans le portefeuille.`;
  return `${followUp} dans le portefeuille.`;
}

/** The manager's queue as a quiet line of pills at the top of the list's card. */
export default function ManagerQueueFilters({ queue }: Readonly<{ queue: AffairesManagerQueue }>) {
  const counts = queue.summary?.counts ?? { followUp: 0, reservations: 0, revalidation: 0 };
  const disabled = queue.state !== "ready" || (queue.summary?.incompleteCount ?? 0) > 0;
  const chips: Array<{ filter: AffaireManagerQueueFilter; label: string }> = [
    { filter: "all", label: "Toutes" },
    { filter: "follow_up", label: `À relancer en priorité (${counts.followUp})` },
    { filter: "reservations", label: `À revoir sous réserves (${counts.reservations})` },
    { filter: "revalidation", label: `À rouvrir en revalidation (${counts.revalidation})` },
  ];

  return (
    <div className={styles.queue}>
      <p className="typo-meta">Relances manager</p>
      <div className={styles.queueChips} role="group" aria-label="Filtrer par relance manager">
        {chips.map(({ filter, label }) => (
          <Button
            key={filter}
            variant="outline"
            size="sm"
            className={cn(styles.chip, "rounded-full")}
            aria-pressed={queue.filter === filter}
            disabled={filter !== "all" && disabled}
            onClick={() => queue.onFilterChange(filter)}
          >
            {label}
          </Button>
        ))}
      </div>
      <p className={styles.queueNote}>{managerQueueSentence(queue)}</p>
    </div>
  );
}
