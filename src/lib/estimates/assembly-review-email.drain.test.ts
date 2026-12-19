import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, send } = vi.hoisted(() => ({ rpc: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc }) }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { drainAssemblyReviewEmails } from "@/lib/estimates/assembly-review-email";

const row = (n: number) => ({
  id: `9a400000-0000-4000-8000-00000000002${n}`, lease_token: `9a400000-0000-4000-8000-00000000003${n}`,
  recipient_email: `validatrice-${n}@example.test`, pending_count: 2, attempt_count: 1, created_at: new Date().toISOString(),
});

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
    send.mockReset();
  });

  it("queues, then sends each due e-mail under its own key and records it", async () => {
    const settled = database([row(1), row(2)]);

    expect(await drainAssemblyReviewEmails()).toEqual({ queued: 2, claimed: 2, failed: false });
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
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });

    expect(await drainAssemblyReviewEmails()).toEqual({ queued: 0, claimed: 0, failed: false });
    expect(rpc).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledExactlyOnceWith("assembly_review.email.migration_missing");
  });

  it("fails the drain when the deployment cannot write the e-mail, and keeps it for a later attempt", async () => {
    vi.stubEnv("MERGEONE_TAKEOFF_EMAIL_ORIGIN", "");
    const settled = database([row(1)]);

    expect(await drainAssemblyReviewEmails()).toEqual({ queued: 1, claimed: 1, failed: true });
    expect(send).not.toHaveBeenCalled();
    expect(settled[0]).toMatchObject({ p_state: "pending", p_code: "DELIVERY_CONFIGURATION_UNAVAILABLE" });
  });

  it("logs the code of an e-mail it gives up, without failing the others", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    send.mockResolvedValueOnce({ data: null, error: { name: "validation_error", statusCode: 422 } });
    const settled = database([row(1), row(2)]);

    expect(await drainAssemblyReviewEmails()).toEqual({ queued: 2, claimed: 2, failed: false });
    expect(settled.map((entry) => entry.p_state)).toEqual(["failed", "sent"]);
    expect(error).toHaveBeenCalledExactlyOnceWith("assembly_review.email.given_up", { code: "PROVIDER_REJECTED" });
  });

  it("leaves the rest of the queue to the next sweep once its time is spent", async () => {
    database([row(1), row(2), row(3)]);
    let now = 1_000_000;
    // Each send is slow: the second claim starts after the budget of 30 s.
    send.mockImplementation(async () => { now += 31_000; return { data: { id: "fixture-provider-id" }, error: null }; });

    expect(await drainAssemblyReviewEmails({ clock: () => now })).toMatchObject({ claimed: 1, failed: false });
  });

  it.each(["queue_assembly_review_emails", "claim_assembly_review_email", "settle_assembly_review_email"])(
    "stops on a database error of %s", async (failing) => {
      const rows = [row(1)];
      rpc.mockImplementation(async (name: string) => name === failing ? { data: null, error: { code: "57014" } }
        : name === "claim_assembly_review_email" ? { data: rows.splice(0, 1), error: null } : { data: 1, error: null });

      await expect(drainAssemblyReviewEmails()).rejects.toThrow(/ouvrages à valider/);
    });
});
