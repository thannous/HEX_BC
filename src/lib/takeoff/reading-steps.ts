import { describeStage, liveReading, type ReadingProgress, type ReadingLine, type ReadingStep } from "./reading-progress";
import type { ReadingRecovery } from "./reading-recovery";
import { controlFailure } from "./visible-status";

type Request = { created_at: string; admitted_at: string | null };
type Metric = { chunk_index: number | null; duration_ms: number | null; created_at: string; status: unknown };
type Job = {
  status: string; started_at: string | null; completed_at: string | null; analysis_finished_at: string | null;
  reading_progress: unknown; method?: unknown; error_code: string | null; error_message?: string | null;
  metrics?: Metric[];
};

const clock = new Intl.DateTimeFormat("fr-FR", { timeStyle: "medium", timeZone: "Europe/Paris" });
function time(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? clock.format(new Date(value)) : undefined;
}

// Only completed calls from this attempt. A metric is a duration, never its insertion time.
function calls(job: Job, parity: number) {
  const started = Date.parse(job.started_at ?? "");
  return (job.metrics ?? []).filter(metric => Date.parse(metric.created_at) >= started &&
    metric.chunk_index != null && metric.chunk_index % 2 === parity);
}

function duration(metrics: Metric[]) {
  const ms = metrics.reduce((total, entry) => total + (entry.duration_ms ?? 0), 0);
  if (!ms) return undefined;
  const seconds = Math.max(1, Math.round(ms / 1000));
  return seconds < 60 ? seconds + " s" : Math.floor(seconds / 60) + " min " + seconds % 60 + " s";
}

/** The live lease, recorded calls and outcome are authoritative. Never advance on elapsed time. */
export function readingSteps(job: Job, line: ReadingLine, request?: Request, saved?: ReadingRecovery, stop?: ReadingProgress, held = false): ReadingStep[] {
  const steps: ReadingStep[] = [];
  if (request) {
    steps.push({ title: "Demande enregistrée", state: "done", time: time(request.created_at) });
    if (request.admitted_at) steps.push({ title: "Prérequis vérifiés", state: "done", time: time(request.admitted_at) });
  }
  const end = time(job.analysis_finished_at ?? job.completed_at);
  if (line.state === "waiting" || line.state === "stopped" || !job.started_at) {
    steps.push({ title: line.label, state: line.state === "waiting" ? "current" : "stopped", time: end });
    return steps;
  }
  const live = liveReading(job);
  const completed = line.state === "review" || line.state === "sent";
  const interrupted = line.state === "failed";
  const controlStopped = interrupted && !!controlFailure(job.error_code, job.error_message);
  const automatic = saved?.mode === "automatic" || job.method === "automatic" || live?.stage === "checking" || controlStopped;
  const measures = automatic && (interrupted || completed) ? calls(job, 0) : [];
  const checks = automatic && (interrupted || completed) ? calls(job, 1) : [];
  if (interrupted && stop) {
    // The failed attempt's last worker signal survives the release of its lease.
    if (stop.stage !== "preparing") steps.push({ title: "Préparation du plan", state: "done", time: time(job.started_at) });
    if (stop.stage === "checking" || stop.stage === "consolidating") {
      steps.push({ title: "Identification et mesure IA", state: "done", time: duration(measures) });
    }
    if (stop.stage === "consolidating" && automatic) {
      steps.push({ title: "Contrôle indépendant", state: "done", time: duration(checks) });
    }
    const metric = stop.stage === "measuring" ? measures : stop.stage === "checking" ? checks : [];
    steps.push({ title: describeStage(stop), state: "stopped",
      time: duration(metric.filter(call => call.status === "failed")) ?? end });
    return steps;
  }
  const measured = !!saved || measures.some(call => call.status === "success");
  const inControl = live?.stage === "checking";
  const consolidated = live?.stage === "consolidating" || completed;
  const failedCall = [...measures, ...checks].find(call => call.status === "failed")?.chunk_index;
  const failedPart = failedCall != null && saved?.mode === "automatic" && saved.total > 2
    ? ` · partie ${Math.floor(failedCall / 2) + 1} sur ${saved.total / 2}` : "";
  const part = live?.total && live.part && live.total > 1 && live.part <= live.total
    ? ` · partie ${live.part} sur ${live.total}` : failedPart;
  const reached = live && live.stage !== "preparing" || completed || measured || controlStopped || checks.length > 0;
  steps.push({ title: reached || live ? "Préparation du plan" : "Prise en charge",
    state: live?.stage === "preparing" ? "current" : "done", time: time(job.started_at) });
  if (saved || live || completed || controlStopped || measures.length || checks.length) {
    const failedMeasure = measures.some(call => call.status === "failed");
    steps.push({ title: "Identification et mesure IA" + part, time: duration(measures),
      state: failedMeasure ? "stopped" : live?.stage === "measuring" ? "current"
        : inControl || consolidated || measured || controlStopped ? "done" : "next" });
    if (automatic && (!interrupted || checks.length || controlStopped || (saved && saved.calls === saved.total))) steps.push({ title: "Contrôle indépendant" + part + (held ? " · partiel" : ""), time: duration(checks),
      state: held ? "partial" : controlStopped || checks.some(call => call.status === "failed") ? "stopped" : inControl ? "current"
        : consolidated || (saved && saved.calls === saved.total) || checks.some(call => call.status === "success") ? "done" : "next" });
    if (interrupted && saved && saved.calls === saved.total && failedCall == null) {
      steps.push({ title: "Consolidation des résultats", state: "stopped", time: end });
    }
    if (!interrupted) steps.push({ title: "Consolidation des résultats",
      state: completed ? "done" : consolidated ? "current" : "next" });
  }
  if (interrupted) {
    if (!steps.some(step => step.state === "stopped")) steps.push({ title: "Lecture interrompue", state: "stopped", time: end });
  } else {
    if (!live && !completed) steps.push({ title: "Étape détaillée non transmise par le poste", state: "current" });
    steps.push({ title: "Revue des quantités", state: line.state === "sent" ? "done" : completed ? "current" : "next",
      time: completed ? end : undefined });
    if (line.state === "sent") steps.push({ title: "Envoyé au devis", state: "done" });
  }
  return steps;
}
