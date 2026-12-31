import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, from, send } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc, from }) }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { drainAssemblyReviewEmails } from "@/lib/estimates/assembly-review-email";

const row = (n: number) => ({
  id: `9a400000-0000-4000-8000-00000000002${n}`, lease_token: `9a400000-0000-4000-8000-00000000003${n}`,
  recipient_email: `validatrice-${n}@example.test`, pending_count: 2, attempt_count: 1, created_at: new Date().toISOString(),
});

const HEALTHY = { failed: false, configurationMissing: false, givenUp: {} };

/** Whether an ouvrage waits for a validation, as the drain asks the library. */
function library(waiting: boolean) {
  from.mockImplementation((table: string) => {
    expect(table).toBe("estimate_assemblies");
    return { select: () => ({ in: () => ({ limit: async () => ({ data: waiting ? [{ id: "fixture" }] : [], error: null }) }) }) };
  });
}

/** The three functions of the migration, over a queue of claimable rows. */
function database(rows: ReturnType<typeof row>[], queued = rows.length) {
  const settled: Record<string, unknown>[] = [];
  rpc.mockImplementation(async (name: string, args?: Record<string, unknown>) => {
    if (name === "queue_assembly_review_emails") return { data: queued, error: null };
    if (name === "claim_assembly_review_email") return { data: rows.splice(0, 1), error: null };
    settled.push(args!);
    return { data: true, error: null };
  });
  return settled;
}

describe("the sweep's turn for the ouvrages that wait for a validation", () => {
  beforeEach(() => {
    vi.stubEnv("MERGEONE_NOTICE_EMAILS", "1");
    vi.stubEnv("EMAIL_DELIVERY_MODE", "live");
    vi.stubEnv("EMAIL_FROM", "Ouvrages <no-reply@example.test>");
    vi.stubEnv("RESEND_API_KEY", "fictional-key");
    vi.stubEnv("MERGEONE_TAKEOFF_EMAIL_ORIGIN", "https://estimates.example.test");
    send.mockResolvedValue({ data: { id: "fixture-provider-id" }, error: null });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rpc.mockReset();
    from.mockReset();
    send.mockReset();
  });

  it("queues, then sends each due e-mail under its own key and records it", async () => {
    const settled = database([row(1), row(2)]);

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 2, claimed: 2 });
    expect(send.mock.calls.map(([message, options]) => [message.to, options.idempotencyKey])).toEqual([
      ["validatrice-1@example.test", "assembly-review/9a400000-0000-4000-8000-000000000021"],
      ["validatrice-2@example.test", "assembly-review/9a400000-0000-4000-8000-000000000022"],
    ]);
    expect(settled).toEqual([1, 2].map((n) => ({
      p_id: row(n).id, p_lease_token: row(n).lease_token, p_state: "sent", p_code: undefined,
      p_provider_id: "fixture-provider-id", p_retry_at: undefined,
    })));
  });

  it("has nothing to do, and says so once, on a database without the migration", async () => {
    vi.stubEnv("EMAIL_FROM", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 0, claimed: 0 });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith("assembly_review.email.migration_missing");
  });

  // A claim counts as an attempt: made without a configuration, it would say of a key the provider never saw that it is old.
  it("says the configuration is missing when it cannot write the e-mail, and leaves it unclaimed", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_EMAIL_ORIGIN", "");
    library(true);
    const rows = [row(1)];
    const settled = database(rows, 1);

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 1, claimed: 0, configurationMissing: true });
    expect(send).not.toHaveBeenCalled();
    expect(settled).toEqual([]);
    expect(rows).toHaveLength(1);
  });

  it("sends late, on its first attempt, an e-mail that waited longer than the provider keeps a key", async () => {
    const settled = database([{ ...row(1), created_at: new Date(Date.now() - 48 * 3_600_000).toISOString() }]);

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 1, claimed: 1 });
    expect(settled.map((entry) => entry.p_state)).toEqual(["sent"]);
  });

  // Between two attempts the sweep claims nothing: a green one there would close the alert of a lasting failure.
  it("still says so when no attempt is due, as long as an ouvrage waits for a validation", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    library(true);
    database([], 0);
    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 0, claimed: 0, configurationMissing: true });

    library(false);
    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 0, claimed: 0 });
  });

  // The production sweep that gave up its e-mails, their key too old for another attempt, reported a healthy run.
  it("reports by code the e-mails it gives up, without failing the others", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    send.mockResolvedValueOnce({ data: null, error: { name: "validation_error", statusCode: 422 } });
    const old = { attempt_count: 2, created_at: new Date(Date.now() - 27 * 3_600_000).toISOString() };
    const settled = database([row(1), row(2), { ...row(3), ...old }, { ...row(4), ...old }]);

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 4, claimed: 4,
      givenUp: { PROVIDER_REJECTED: 1, IDEMPOTENCY_WINDOW_EXPIRED: 2 } });
    expect(settled.map((entry) => entry.p_state)).toEqual(["failed", "sent", "failed", "failed"]);
    expect(error.mock.calls).toEqual(["PROVIDER_REJECTED", "IDEMPOTENCY_WINDOW_EXPIRED", "IDEMPOTENCY_WINDOW_EXPIRED"]
      .map((code) => ["assembly_review.email.given_up", { code }]));
  });

  it.each([undefined, "", "0"])("queues nothing and reports nothing while the notices are off (%s)", async (setting) => {
    vi.stubEnv("MERGEONE_NOTICE_EMAILS", setting);
    vi.stubEnv("RESEND_API_KEY", "");
    library(true);
    database([row(1)]);

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 0, claimed: 0 });
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("closes without a send or an alert what was queued before a long pause, and sends today's e-mail", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const before = new Date(Date.now() - 60 * 24 * 3_600_000).toISOString();
    const settled = database([{ ...row(1), created_at: before }, row(2)]);

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 2, claimed: 2 });
    expect(send.mock.calls.map(([message]) => message.to)).toEqual(["validatrice-2@example.test"]);
    expect(settled.map((entry) => [entry.p_state, entry.p_code])).toEqual([["failed", "NOTICE_STALE"], ["sent", undefined]]);
    expect(error).not.toHaveBeenCalled();
  });

  it("leaves the rest of the queue to the next sweep once its time is spent", async () => {
    database([row(1), row(2), row(3)]);
    let now = 1_000_000;
    // Each send is slow: the second claim starts after the budget of 30 s.
    send.mockImplementation(async () => { now += 31_000; return { data: { id: "fixture-provider-id" }, error: null }; });

    expect(await drainAssemblyReviewEmails({ clock: () => now })).toMatchObject({ claimed: 1, failed: false });
  });

  it.each(["queue_assembly_review_emails", "claim_assembly_review_email", "settle_assembly_review_email"])(
    "stops on a database error of %s, and says the drain failed", async (failing) => {
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const rows = [row(1), row(2)];
      rpc.mockImplementation(async (name: string) => name === failing ? { data: null, error: { code: "57014" } }
        : name === "claim_assembly_review_email" ? { data: rows.splice(0, 1), error: null } : { data: 1, error: null });

      expect(await drainAssemblyReviewEmails()).toMatchObject({ failed: true, givenUp: {} });
      expect(rows.length).toBeGreaterThan(0);
      expect(error).toHaveBeenCalledExactlyOnceWith("assembly_review.email.drain_failed");
    });

  it("keeps the account of what it gave up when the database fails afterwards", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    send.mockResolvedValue({ data: null, error: { name: "validation_error", statusCode: 422 } });
    let claims = 0;
    rpc.mockImplementation(async (name: string) => name !== "claim_assembly_review_email" ? { data: 1, error: null }
      : (claims += 1) === 1 ? { data: [row(1)], error: null } : { data: null, error: { code: "57014" } });

    expect(await drainAssemblyReviewEmails()).toEqual({ ...HEALTHY, queued: 1, claimed: 1, failed: true,
      givenUp: { PROVIDER_REJECTED: 1 } });
  });
});
