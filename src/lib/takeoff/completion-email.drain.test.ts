import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, from, send } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), send: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ rpc, from }) }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ isTakeoffEnabled: async () => true }));
vi.mock("resend", () => ({ Resend: class { emails = { send }; } }));

import { drainTakeoffCompletionEmails } from "@/lib/takeoff/completion-email";

type Notice = { id: string; state: string; code: string | null; attempts: number; due: boolean; email: string;
  /** When its next attempt is due, or its lease ends. */
  dueAt: string };
const notice = (n: number, overrides: Partial<Notice> = {}): Notice => ({
  id: `8f400000-0000-4000-8000-00000000002${n}`, state: "pending", code: null, attempts: 0, due: true,
  email: `demandeur-${n}@example.test`, dueAt: new Date(Date.now() - n * 60_000).toISOString(), ...overrides,
});

/** The queue as the claim, prepare and confirm functions and the settling update keep it. */
function database(rows: Notice[], options: { prepare?: (row: Notice) => boolean; failing?: string } = {}) {
  const byId = (id: unknown) => rows.find((row) => row.id === id)!;
  /** The rows still to send whose date passes the filter the drain wrote. */
  const waiting = (states: string[], filter: string) => {
    const since = /^next_attempt_at\.gte\.(\S+),lease_expires_at\.gte\.\1$/.exec(filter)![1];
    return rows.filter((row) => states.includes(row.state) && Date.parse(row.dueAt) >= Date.parse(since))
      .map((row) => ({ id: row.id, next_attempt_at: row.state === "pending" ? row.dueAt : null,
        lease_expires_at: row.state === "sending" ? row.dueAt : null }));
  };
  rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === options.failing) return { data: null, error: { code: "57014" } };
    if (name === "claim_takeoff_completion_email") {
      const row = byId(args.p_id);
      if (row.state !== "pending" || !row.due) return { data: [], error: null };
      Object.assign(row, { state: "sending", attempts: row.attempts + 1, due: false });
      return { data: [{ id: row.id, lease_token: "8f400000-0000-4000-8000-000000000099", tenant_id: "8f400000-0000-4000-8000-000000000001",
        project_id: "8f400000-0000-4000-8000-000000000010", job_id: "8f400000-0000-4000-8000-000000000031", recipient_email: row.email,
        outcome: "success", provider_key: `takeoff-completion/${row.id}`, attempt_count: row.attempts, first_send_at: null }], error: null };
    }
    if (name === "prepare_takeoff_completion_email") return { data: options.prepare?.(byId(args.p_id)) ?? true, error: null };
    return { data: 100_000, error: null };
  });
  from.mockImplementation((table: string) => {
    expect(table).toBe("takeoff_completion_notifications");
    return {
      update: (result: { delivery_state: string; last_delivery_code: string | null }) => {
        const query = { eq: (column: string, value: string) => {
          if (column === "id") Object.assign(byId(value), { state: result.delivery_state, code: result.last_delivery_code });
          return query;
        }, gt: async () => ({ error: null }) };
        return query;
      },
      select: () => ({
        eq: (_column: string, id: string) => ({
          maybeSingle: async () => ({ data: { delivery_state: byId(id).state, last_delivery_code: byId(id).code }, error: null }),
        }),
        in: (_column: string, states: string[]) => ({ or: (filter: string) => {
          let found = waiting(states, filter);
          const query = { eq: (_id: string, id: string) => { found = found.filter((row) => row.id === id); return query; },
            order: () => query, limit: async () => ({ data: found, error: null }) };
          return query;
        } }),
      }),
    };
  });
  return rows;
}

describe("the sweep's turn for the notices of a finished takeoff", () => {
  beforeEach(() => {
    vi.stubEnv("MERGEONE_NOTICE_EMAILS", "1");
    vi.stubEnv("EMAIL_DELIVERY_MODE", "live");
    vi.stubEnv("EMAIL_FROM", "Métrés <no-reply@example.test>");
    vi.stubEnv("RESEND_API_KEY", "fictional-key");
    vi.stubEnv("MERGEONE_TAKEOFF_EMAIL_ORIGIN", "https://estimates.example.test");
    send.mockResolvedValue({ data: { id: "fixture-provider-id" }, error: null });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rpc.mockReset();
    from.mockReset();
    send.mockReset();
  });

  it("sends what is due and has nothing to report", async () => {
    const rows = database([notice(1), notice(2)]);
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 2, failed: false, configurationMissing: false, givenUp: {} });
    expect(rows.map((row) => row.state)).toEqual(["sent", "sent"]);
  });

  // Eight sweeps claimed the same notices without an e-mail configuration and gave them up with a healthy report.
  it("says the configuration is missing from the first sweep, between two attempts too, then what it gave up", async () => {
    vi.stubEnv("EMAIL_FROM", "");
    const [row] = database([notice(1)]);
    for (let attempt = 1; attempt < 8; attempt += 1) {
      row.due = true;
      expect(await drainTakeoffCompletionEmails(), `attempt ${attempt}`)
        .toEqual({ claimed: 1, failed: false, configurationMissing: true, givenUp: {} });
      // The next attempt is not due yet: nothing is claimed, and the notice still waits.
      expect(await drainTakeoffCompletionEmails(), `after attempt ${attempt}`)
        .toEqual({ claimed: 0, failed: false, configurationMissing: true, givenUp: {} });
    }
    row.due = true;
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 1, failed: false, configurationMissing: false,
      givenUp: { DELIVERY_CONFIGURATION_UNAVAILABLE: 1 } });
    expect(row.state).toBe("failed");
    // Nothing waits any more.
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 0, failed: false, configurationMissing: false, givenUp: {} });
    expect(send).not.toHaveBeenCalled();
  });

  it("counts by code each notice that ends without a delivery, whoever ended it", async () => {
    send.mockResolvedValueOnce({ data: null, error: { name: "validation_error", statusCode: 422 } })
      .mockResolvedValueOnce({ data: null, error: { name: "invalid_idempotent_request", statusCode: 409 } });
    database([notice(1), notice(2), notice(3, { email: "" }), notice(4), notice(5)], {
      // The database refuses the fourth: its reader lost the affaire. The fifth only gave its attempt back.
      prepare: (row) => {
        if (row.id === notice(4).id) Object.assign(row, { state: "unavailable", code: "RECIPIENT_UNAVAILABLE" });
        if (row.id === notice(5).id) Object.assign(row, { state: "pending", code: null });
        return row.state === "sending";
      },
    });
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 5, failed: false, configurationMissing: false,
      givenUp: { PROVIDER_REJECTED: 1, PROVIDER_IDEMPOTENCY_CONFLICT: 1, RECIPIENT_UNAVAILABLE: 2 } });
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/@|8f400000/);
  });

  it("keeps the account of what it gave up when the database fails afterwards", async () => {
    send.mockResolvedValue({ data: null, error: { name: "validation_error", statusCode: 422 } });
    database([notice(1), notice(2)]);
    const answer = rpc.getMockImplementation()!;
    let claims = 0;
    rpc.mockImplementation(async (name: string, args: unknown) => name === "claim_takeoff_completion_email" && (claims += 1) > 1
      ? { data: null, error: { code: "57014" } } : answer(name, args));
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 1, failed: true, configurationMissing: false,
      givenUp: { PROVIDER_REJECTED: 1 } });
  });

  // No deployment sends these notices unless it says so, and one that does not has nothing to alert about.
  it.each([undefined, "", "0"])("touches nothing and reports nothing while the notices are off (%s)", async (setting) => {
    vi.stubEnv("MERGEONE_NOTICE_EMAILS", setting);
    vi.stubEnv("EMAIL_FROM", "");
    const rows = database([notice(1)]);
    const before = structuredClone(rows);
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 0, failed: false, configurationMissing: false, givenUp: {} });
    expect(await drainTakeoffCompletionEmails({ id: rows[0].id })).toMatchObject({ claimed: 0 });
    expect(rows).toEqual(before);
    expect(rpc).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  // The end of a métré writes its row whether or not the notices leave: months of them wait when they are turned on again.
  it("sends only the recent notices once turned on again, and leaves the old ones as the application shows them", async () => {
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 3_600_000).toISOString();
    const old = Array.from({ length: 7 }, (_, index) => notice(index + 1, { dueAt: daysAgo(100 - index * 16) }));
    const interrupted = notice(8, { state: "sending", attempts: 1, due: false, dueAt: daysAgo(90) });
    const recent = notice(9, { dueAt: daysAgo(1) });
    const before = structuredClone([...old, interrupted]);
    database([...old, interrupted, recent]);

    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 1, failed: false, configurationMissing: false, givenUp: {} });
    expect(send.mock.calls.map(([message]) => message.to)).toEqual([recent.email]);
    expect(recent.state).toBe("sent");
    expect([...old, interrupted]).toEqual(before);

    // Nor do they raise the alert of a missing configuration.
    vi.stubEnv("EMAIL_FROM", "");
    expect(await drainTakeoffCompletionEmails()).toEqual({ claimed: 0, failed: false, configurationMissing: false, givenUp: {} });
  });
});
