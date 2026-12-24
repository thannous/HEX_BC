import { describe, expect, it, vi } from "vitest";

import {
  MAX_DURABLE_RECOVERY_ATTEMPTS,
  recoverDurableWorkflows,
} from "@/lib/workflows/durable-recovery";

const TAKEOFF_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const INTAKE_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STORAGE_CLEANUP_RESULT = {
  claimed: 1,
  removed: 1,
  failed: 0,
  skipped: false,
  errors: [],
};
const EMAIL_OUTBOX_RESULT = {
  claimed: 1,
  sent: 1,
  failed: 0,
  dead: 0,
  blocked: 0,
  skipped: false,
  configurationMissing: false,
  givenUp: {},
  errors: [],
};

function createClient(dueRows: unknown[]) {
  return {
    rpc: vi.fn(async (name: string) => {
      if (name === "recover_stale_local_takeoff_jobs") {
        return { data: [{ job_id: TAKEOFF_ID }], error: null };
      }
      return { data: dueRows, error: null };
    }),
  };
}

function createRetryStore() {
  const counts = new Map<string, number>();
  const dead = new Set<string>();
  return {
    counts,
    dead,
    getRetryCount: vi.fn(async (workId: string) => counts.get(workId) ?? 0),
    incrementRetryCount: vi.fn(async (workId: string) => {
      const next = (counts.get(workId) ?? 0) + 1;
      counts.set(workId, next);
      return next;
    }),
    markDead: vi.fn(async (workId: string) => {
      dead.add(workId);
    }),
  };
}

describe("durable workflow recovery", () => {
  it("uses the next sweep for the other due launch after a claim retires an exhausted one", async () => {
    const processLaunch = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(INTAKE_ID);
    const dependencies = { client: createClient([]), processLaunch, drainStorageCleanup: async () => STORAGE_CLEANUP_RESULT,
      drainEmailOutbox: async () => EMAIL_OUTBOX_RESULT };
    expect((await recoverDurableWorkflows(dependencies)).dispatchedCount).toBe(0);
    expect((await recoverDurableWorkflows(dependencies)).dispatchedCount).toBe(1);
    expect(processLaunch).toHaveBeenCalledTimes(2);
  });

  it("carries what each notice drain gave up, and keeps recovering the rest when one fails", async () => {
    const dependencies = { client: createClient([]), drainStorageCleanup: async () => STORAGE_CLEANUP_RESULT,
      drainEmailOutbox: async () => EMAIL_OUTBOX_RESULT };
    const takeoff = { claimed: 5, failed: false, configurationMissing: false, givenUp: { DELIVERY_CONFIGURATION_UNAVAILABLE: 5 } };
    const review = { queued: 3, claimed: 2, failed: false, configurationMissing: true, givenUp: { IDEMPOTENCY_WINDOW_EXPIRED: 2 } };
    expect(await recoverDurableWorkflows({
      ...dependencies, drainCompletionEmails: async () => takeoff, drainReviewEmails: async () => review,
    })).toMatchObject({ takeoffCompletionEmail: takeoff, assemblyReviewEmail: review });

    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const unavailable = async () => { throw new Error("unavailable"); };
    const failed = await recoverDurableWorkflows({ ...dependencies, drainCompletionEmails: unavailable, drainReviewEmails: unavailable });
    expect(failed.takeoffCompletionEmail).toEqual({ claimed: 0, failed: true, configurationMissing: false, givenUp: {} });
    expect(failed.assemblyReviewEmail).toEqual({ queued: 0, claimed: 0, failed: true, configurationMissing: false, givenUp: {} });
    expect(failed.recoveredUnknownTakeoffJobs).toBe(1);
    expect(dependencies.client.rpc).toHaveBeenCalledWith("list_due_affaire_intake_workflows", expect.anything());
    vi.mocked(console.error).mockRestore();
  });

  // The answer was a bare 500 when a step after the drains failed: what they had given up was known nowhere else.
  it.each<[string, string, string]>([
    ["recover_stale_local_takeoff_jobs", "stale-takeoff-jobs", "answers an error"],
    ["list_due_affaire_intake_workflows", "intake-due-list", "answers an error"],
    ...([["recover_stale_local_takeoff_jobs", "stale-takeoff-jobs"], ["recover_takeoff_payment_jobs", "takeoff-payment-queue"],
      ["reconcile_takeoff_launch_requests", "takeoff-launch-requests"], ["list_due_affaire_intake_workflows", "intake-due-list"],
    ] as const).map(([rpc, step]): [string, string, string] => [rpc, step, "is interrupted"]),
  ])("still tells what the drains gave up when %s fails (%s, %s)", async (failing, step, how) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = { rpc: vi.fn(async (name: string) => {
      if (name !== failing) return { data: [], error: null };
      if (how === "is interrupted") throw new Error("socket");
      return { data: null, error: { code: "57014" } };
    }) };
    const processLaunch = vi.fn().mockResolvedValue(null);
    const emailOutbox = { ...EMAIL_OUTBOX_RESULT, sent: 0, failed: 1, givenUp: { ESTIMATE_EMAIL_PROVIDER_REJECTED: 1 } };
    const takeoffCompletionEmail = { claimed: 1, failed: false, configurationMissing: false, givenUp: { PROVIDER_REJECTED: 1 } };
    const assemblyReviewEmail = { queued: 0, claimed: 1, failed: false, configurationMissing: false, givenUp: { RECIPIENT_UNAVAILABLE: 1 } };
    expect(await recoverDurableWorkflows({ client, processLaunch, drainStorageCleanup: async () => STORAGE_CLEANUP_RESULT,
      drainEmailOutbox: async () => emailOutbox, drainCompletionEmails: async () => takeoffCompletionEmail,
      drainReviewEmails: async () => assemblyReviewEmail,
    })).toMatchObject({ emailOutbox, takeoffCompletionEmail, assemblyReviewEmail, failedSteps: [step] });
    // The rest of the sweep went on.
    expect(client.rpc).toHaveBeenCalledTimes(4);
    expect(processLaunch).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith("durable_recovery.step_failed", expect.objectContaining({ step }));
    error.mockRestore();
  });

  // An intake reads many documents, minutes a page: the check stops waiting at 280 s and would lose the account.
  it("answers before the check stops waiting, and lets the intake under way go on", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers();
    let finish!: () => void;
    const processIntake = vi.fn(async () => undefined as never)
      .mockImplementationOnce(() => new Promise<never>((_resolve, reject) => { finish = () => reject(new Error("late")); }));
    const store = createRetryStore();
    const keepAlive = vi.fn();
    const emailOutbox = { ...EMAIL_OUTBOX_RESULT, givenUp: { ESTIMATE_EMAIL_RETRY_CAP: 1 } };
    const due = (work_id: string) => ({ workflow_kind: "affaire_intake", work_id, trigger_kind: "process" });
    const answer = recoverDurableWorkflows({ client: createClient([due(INTAKE_ID), due(TAKEOFF_ID)]), processIntake, keepAlive,
      drainStorageCleanup: async () => STORAGE_CLEANUP_RESULT, drainEmailOutbox: async () => emailOutbox, ...store });
    // Well under the 280 s after which the check gives up.
    await vi.advanceTimersByTimeAsync(250_000);
    const result = await Promise.race([answer, Promise.resolve(null)]);
    vi.useRealTimers();
    expect(result).toMatchObject({ emailOutbox, failedSteps: ["intake-analyses-over-time"], failures: [], failedCount: 0, dueCount: 2 });

    // It ends after the answer: its failure is recorded, the answer given does not change, and no other intake starts.
    expect(keepAlive).toHaveBeenCalledOnce();
    finish();
    await keepAlive.mock.calls[0][0];
    expect(store.counts.get(INTAKE_ID)).toBe(1);
    expect(processIntake).toHaveBeenCalledOnce();
    expect(result?.failures).toEqual([]);
    error.mockRestore();
  });

  it("skips historic takeoff work and caps expensive intake work per run", async () => {
    const client = createClient([
      {
        workflow_kind: "takeoff",
        work_id: TAKEOFF_ID,
        trigger_kind: "create",
      },
      {
        workflow_kind: "affaire_intake",
        work_id: INTAKE_ID,
        trigger_kind: "process",
      },
    ]);
    const processIntake = vi.fn();
    const drainStorageCleanup = vi
      .fn()
      .mockResolvedValue(STORAGE_CLEANUP_RESULT);

    const result = await recoverDurableWorkflows({
      client,
      processIntake,
      now: () => new Date("2026-11-26T12:00:00Z"),
      drainStorageCleanup,
      drainEmailOutbox: async () => EMAIL_OUTBOX_RESULT,
      maxIntakePerRun: 0,
    });

    expect(processIntake).not.toHaveBeenCalled();
    expect(result.dispatchedCount).toBe(0);
    expect(result.failedCount).toBe(0);
    expect(result.skippedCount).toBe(2);
    expect(result.deadCount).toBe(0);
    expect(client.rpc).toHaveBeenCalledWith("recover_takeoff_payment_jobs", { p_now: "2026-11-26T12:00:00.000Z" });
    // A launch request whose units all ended is closed from what was recorded, without any AI call.
    expect(client.rpc).toHaveBeenCalledWith("reconcile_takeoff_launch_requests", { p_limit: 20 });
  });

  it("reserves independent capacity for order documents and request photos even when one claim fails", async () => {
    const drainStorageCleanup = vi.fn()
      .mockResolvedValueOnce(STORAGE_CLEANUP_RESULT)
      .mockResolvedValueOnce({ claimed: 0, removed: 0, failed: 0, skipped: false, errors: ["claim unavailable"] });

    const result = await recoverDurableWorkflows({
      client: createClient([]),
      drainStorageCleanup,
      drainEmailOutbox: async () => EMAIL_OUTBOX_RESULT,
    });

    expect(drainStorageCleanup.mock.calls.map(([args]) => [args.bucketId, args.limit]))
      .toEqual([["devis", 25], ["material-requests", 25]]);
    expect(result.procurementStorageCleanup).toEqual({
      ...STORAGE_CLEANUP_RESULT, skipped: true, errors: ["claim unavailable"],
    });
  });

  it("marks the same workId dead after MAX_DURABLE_RECOVERY_ATTEMPTS failures and does not dispatch again", async () => {
    const client = createClient([
      {
        workflow_kind: "affaire_intake",
        work_id: INTAKE_ID,
        trigger_kind: "process",
      },
    ]);
    const processIntake = vi.fn().mockRejectedValue(new Error("poisoned item"));
    const drainStorageCleanup = vi
      .fn()
      .mockResolvedValue(STORAGE_CLEANUP_RESULT);
    const retryStore = createRetryStore();
    const deps = {
      client,
      processIntake,
      drainStorageCleanup,
      drainEmailOutbox: async () => EMAIL_OUTBOX_RESULT,
      getRetryCount: retryStore.getRetryCount,
      incrementRetryCount: retryStore.incrementRetryCount,
      markDead: retryStore.markDead,
    };

    for (let attempt = 0; attempt < MAX_DURABLE_RECOVERY_ATTEMPTS; attempt += 1) {
      const result = await recoverDurableWorkflows(deps);
      expect(result.dispatchedCount).toBe(0);
      expect(result.failedCount).toBe(1);
      expect(result.deadCount).toBe(
        attempt === MAX_DURABLE_RECOVERY_ATTEMPTS - 1 ? 1 : 0
      );
    }

    expect(processIntake).toHaveBeenCalledTimes(MAX_DURABLE_RECOVERY_ATTEMPTS);
    expect(retryStore.incrementRetryCount).toHaveBeenCalledTimes(
      MAX_DURABLE_RECOVERY_ATTEMPTS
    );
    expect(retryStore.markDead).toHaveBeenCalledWith(INTAKE_ID);
    expect(retryStore.dead.has(INTAKE_ID)).toBe(true);
    expect(retryStore.counts.get(INTAKE_ID)).toBe(MAX_DURABLE_RECOVERY_ATTEMPTS);

    const capped = await recoverDurableWorkflows(deps);

    expect(processIntake).toHaveBeenCalledTimes(MAX_DURABLE_RECOVERY_ATTEMPTS);
    expect(capped.dispatchedCount).toBe(0);
    expect(capped.failedCount).toBe(0);
    expect(capped.deadCount).toBe(1);
    expect(capped.failures).toEqual([]);
  });

  it("persists intake attempt_count and a terminal failed status through the default table store", async () => {
    const client = createClient([
      {
        workflow_kind: "affaire_intake",
        work_id: INTAKE_ID,
        trigger_kind: "process",
      },
    ]);
    const intakeRow: Record<string, unknown> = {
      attempt_count: 0,
      status: "pending",
      next_retry_at: null,
    };
    const filters: Array<[string, unknown]> = [];
    const tableClient = {
      from(table: string) {
        expect(table).toBe("affaire_intake_uploads");
        return {
          select() {
            return {
              eq(column: string, value: unknown) {
                filters.push([column, value]);
                return {
                  async maybeSingle() {
                    return { data: intakeRow, error: null };
                  },
                };
              },
            };
          },
          update(payload: Record<string, unknown>) {
            return {
              eq(column: string, value: unknown) {
                filters.push([column, value]);
                Object.assign(intakeRow, payload);
                return Promise.resolve({ error: null });
              },
            };
          },
        };
      },
    };
    const drainStorageCleanup = vi
      .fn()
      .mockResolvedValue(STORAGE_CLEANUP_RESULT);
    const deps = {
      client,
      tableClient,
      processIntake: vi.fn().mockRejectedValue(new Error("poisoned item")),
      drainStorageCleanup,
      drainEmailOutbox: async () => EMAIL_OUTBOX_RESULT,
      now: () => new Date("2026-08-19T01:00:00.000Z"),
    };

    for (let attempt = 0; attempt < MAX_DURABLE_RECOVERY_ATTEMPTS; attempt += 1) {
      await recoverDurableWorkflows(deps);
    }

    expect(intakeRow.attempt_count).toBe(MAX_DURABLE_RECOVERY_ATTEMPTS);
    expect(intakeRow.status).toBe("failed");
    expect(intakeRow.next_retry_at).toBeNull();
    expect(intakeRow.last_error).toBe("La reprise durable a epuise son budget de tentatives.");
    expect(intakeRow.completed_at).toBe("2026-08-19T01:00:00.000Z");
    // Every read and write of the store names the upload of the workflow, by its id.
    expect(filters.length).toBeGreaterThan(0);
    expect(new Set(filters.map((filter) => JSON.stringify(filter)))).toEqual(new Set([JSON.stringify(["id", INTAKE_ID])]));

    const capped = await recoverDurableWorkflows(deps);
    expect(capped.deadCount).toBe(1);
  });
});
