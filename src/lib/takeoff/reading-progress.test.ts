import { describe, expect, it, vi } from "vitest";

import { readingLine, readingStage } from "./reading-progress";
import { readingReporter } from "./report-reading-progress";

describe("progression réelle du métré", () => {
  const live = { status: "processing", reading_progress: { stage: "checking", part: 2, total: 3 } };
  const failure = { status: "failed", started_at: "2026-12-19T13:00:00Z", analysis_outcome: null };
  it("only attributes a known stage to a running attempt", () => {
    expect(readingStage(live)).toBe("Contrôle indépendant · partie 2 sur 3");
    expect(readingStage({ ...live, status: "failed" })).toBeNull();
    expect(readingStage({ ...live, reading_progress: { stage: "checking", prompt: "privé" } })).toBeNull();
    expect(readingStage({ ...live, reading_progress: { stage: "unknown" } })).toBeNull();
    expect(readingLine({ status: "processing" }, "Plan", null).label).toBe("Traitement en cours");
    expect(readingLine({ status: "processing", provider_batch_state: "submitted" }, "Plan", null).label)
      .toBe("En attente du fournisseur IA");
  });

  it("distinguishes an undecided retry from a terminal failure, including jobs outside a request", () => {
    const unit = { ...failure, launch_unit_key: "grouped" };
    expect(readingLine(unit, "Plan", "Cause")).toMatchObject({ state: "waiting", label: "Reprise en attente", reason: "Cause" });
    expect(readingLine({ ...unit, next_retry_at: "2026-12-19T13:02:00Z" }, "Plan", null).label)
      .toBe("Nouvelle tentative prévue à 14:02");
    expect(readingLine(failure, "Plan", null).state).toBe("failed");
    expect(readingLine({ ...unit, analysis_outcome: "failure", error_code: "TAKEOFF_WORKER_QUEUE_EXPIRED" }, "Plan", null))
      .toMatchObject({ state: "failed", label: "Lecture non démarrée" });
  });

  it("does not imply an approval, an estimate change or a running control after completion", () => {
    expect(readingLine({ ...live, status: "canceled" }, "Plan", null).state).toBe("stopped");
    expect(readingLine({ ...live, status: "completed" }, "Plan", null)).toEqual({ name: "Plan", state: "review", label: "Prêt à revoir" });
    expect(readingLine({ ...live, status: "applied" }, "Plan", null).state).toBe("sent");
  });

  it("skips a missing lease and never replays a provider call on a telemetry error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const from = vi.fn(() => { throw new Error("détail confidentiel"); });
      const client = { from } as unknown as Parameters<typeof readingReporter>[0];
      const job = { id: "job", tenant_id: "tenant" } as Parameters<typeof readingReporter>[1];
      await readingReporter(client, job)({ stage: "preparing" });
      expect(from).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledExactlyOnceWith("Étape du métré sans bail actif.", { jobId: "job" });
      warn.mockClear();
      const report = readingReporter(client, { ...job, processing_lease_token: "lease" });
      await report({ stage: "measuring" });
      await report({ stage: "consolidating" });
      expect(from).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledExactlyOnceWith("Étape du métré non enregistrée.", { jobId: "job" });
    } finally { warn.mockRestore(); }
  });
});
