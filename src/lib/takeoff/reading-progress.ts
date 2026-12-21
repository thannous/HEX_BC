import { z } from "zod";
import { resolveTakeoffRequestUnitState } from "./launch-request-coverage";
import { hasScheduledLocalTakeoffRetry } from "./completion-outcome";

const stages = {
  preparing: "Préparation du plan",
  measuring: "Identification et mesure IA",
  checking: "Contrôle indépendant",
  consolidating: "Consolidation des résultats",
};

const part = z.number().int().positive().max(999999);
export const readingSignal = z.object({
  stage: z.enum(["preparing", "measuring", "checking", "consolidating"]),
  part: part.optional(), total: part.optional(),
}).strict();
export type ReadingProgress = z.infer<typeof readingSignal>;
export type ReportReadingProgress = (progress: ReadingProgress) => Promise<void>;

/** A worker signal only describes a live attempt. The job still decides all outcomes and review rights. */
export function liveReading(job: { status: string; reading_progress?: unknown }) {
  if (job.status !== "processing") return null;
  const parsed = readingSignal.safeParse(job.reading_progress);
  return parsed.success ? parsed.data : null;
}

export function readingStage(job: { status: string; reading_progress?: unknown }) {
  const live = liveReading(job);
  if (!live) return null;
  return describeStage(live);
}

export function describeStage({ stage, part, total }: ReadingProgress) {
  return stages[stage] + (part && total && part <= total && total > 1 ? ` · partie ${part} sur ${total}` : "");
}

export type ReadingStep = { title: string; state: "done" | "current" | "stopped" | "next" | "partial"; time?: string };
export type ReadingLine = {
  issue?: import("./reading-interruption").ReadingIssue;
  reviewHref?: string;
  replaced?: boolean;
  steps?: ReadingStep[];
  recovery?: import("./reading-recovery").ReadingRecovery;
  rereadJobId?: string;
  name: string;
  state: "waiting" | "running" | "failed" | "stopped" | "review" | "sent";
  label: string;
  reason?: string;
};

const clock = new Intl.DateTimeFormat("fr-FR", { timeStyle: "short", timeZone: "Europe/Paris" });

/** Use the ordinal sealed with the plan, without exposing the snapshot. Older jobs use a stable fallback. */
export function readingOrder<T extends { id: string; unit_ordinal?: unknown }>(jobs: readonly T[]) {
  const rank = (job: T) => typeof job.unit_ordinal === "number" && job.unit_ordinal > 0 ? job.unit_ordinal : Number.MAX_SAFE_INTEGER;
  return [...jobs].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/** Only labels already authorized by the reader are passed here. Never use a raw pathname or provider error. */
export function readingLine(job: {
  status: string; reading_progress?: unknown; next_retry_at?: string | null; analysis_outcome?: string | null;
  started_at?: string | null; provider_batch_state?: string | null; error_code?: string | null;
  launch_unit_key?: string | null; execution_provider?: string | null;
}, name: string, reason: string | null): ReadingLine {
  if (job.status === "applied") return { name, state: "sent", label: "Envoyé au devis" };
  const unit = resolveTakeoffRequestUnitState(job);
  if (unit === "succeeded") return { name, state: "review", label: "Prêt à revoir" };
  if (unit === "canceled") return { name, state: "stopped", label: "Annulé" };
  if (unit === "queued" && job.status === "failed" && (job.launch_unit_key || hasScheduledLocalTakeoffRetry(job))) {
    const time = Date.parse(job.next_retry_at ?? "");
    return { name, state: "waiting", label: Number.isFinite(time) ? `Nouvelle tentative prévue à ${clock.format(time)}` : "Reprise en attente",
      ...(reason && { reason }) };
  }
  if (job.status === "failed" || unit === "failed" || unit === "not_started") {
    return { name, state: "failed", label: unit === "not_started" || !job.started_at ? "Lecture non démarrée" : "Lecture interrompue",
      ...(reason && { reason }) };
  }
  if (unit === "running") {
    const pending = ["submitted", "pending", "running"].includes(job.provider_batch_state ?? "");
    return { name, state: "running", label: readingStage(job) ?? (pending ? "En attente du fournisseur IA" : "Traitement en cours") };
  }
  return { name, state: "waiting", label: "En file d’attente" };
}
