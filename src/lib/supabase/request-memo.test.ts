import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  ...(await import("@/test/react-request-cache")).reactRequestCacheMock,
}));

import { requestMemo } from "@/lib/supabase/request-memo";
import { runInRequestScope } from "@/test/react-request-cache";

// Reads answered by hand: each load waits until the test settles it, so no real delay is involved.
function controlledLoads<Result>() {
  const pending: Array<{ resolve: (value: Result) => void; reject: (error: unknown) => void }> = [];
  const load = vi.fn((key: string) => {
    void key;
    return new Promise<Result>((resolve, reject) => pending.push({ resolve, reject }));
  });
  return { load, pending };
}

/** Lets every reaction already queued run. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function track<T>(promises: Array<Promise<T>>) {
  const outcomes: Array<PromiseSettledResult<T> | undefined> = promises.map(() => undefined);
  promises.forEach((promise, index) => promise.then(
    (value) => { outcomes[index] = { status: "fulfilled", value }; },
    (reason: unknown) => { outcomes[index] = { status: "rejected", reason }; },
  ));
  return outcomes;
}

describe("requestMemo", () => {
  it("gives five readers of a failed read one shared further attempt", async () => {
    const { load, pending } = controlledLoads<string>();
    const read = requestMemo(load);

    await runInRequestScope(async () => {
      const outcomes = track(Array.from({ length: 5 }, () => read("gate")));
      await flush();
      expect(load).toHaveBeenCalledTimes(1);

      pending[0].reject(new Error("statement timeout"));
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
      expect(outcomes.every((outcome) => outcome === undefined)).toBe(true);

      pending[1].resolve("summary");
      await flush();
      expect(outcomes).toEqual(Array.from({ length: 5 }, () => ({ status: "fulfilled", value: "summary" })));
    });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("fails every reader together after two failed reads, and reads afresh for a later reader", async () => {
    const { load, pending } = controlledLoads<string>();
    const read = requestMemo(load);
    const timeout = new Error("statement timeout");

    await runInRequestScope(async () => {
      const outcomes = track(Array.from({ length: 5 }, () => read("gate")));
      await flush();
      pending[0].reject(new Error("first timeout"));
      await flush();
      pending[1].reject(timeout);
      await flush();

      expect(load).toHaveBeenCalledTimes(2);
      expect(outcomes).toEqual(Array.from({ length: 5 }, () => ({ status: "rejected", reason: timeout })));

      const later = track([read("gate")]);
      await flush();
      expect(load).toHaveBeenCalledTimes(3);
      pending[2].resolve("summary");
      await flush();
      expect(later).toEqual([{ status: "fulfilled", value: "summary" }]);
    });
  });

  it("fails a lone reader on its first failed read, as its own read did", async () => {
    const { load, pending } = controlledLoads<string>();
    const read = requestMemo(load);

    await runInRequestScope(async () => {
      const outcomes = track([read("gate")]);
      await flush();
      pending[0].reject(new Error("statement timeout"));
      await flush();
      expect(outcomes[0]?.status).toBe("rejected");
    });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("treats a read answered with an error value as a failed read, and hands that value back", async () => {
    type Answer = { data: string | null; error: { message: string } | null };
    const { load, pending } = controlledLoads<Answer>();
    const read = requestMemo(load, { failed: (answer) => answer.error !== null });
    const failure: Answer = { data: null, error: { message: "statement timeout" } };

    await runInRequestScope(async () => {
      // Two readers: the error value is retried once for both.
      const shared = track([read("version"), read("version")]);
      await flush();
      pending[0].resolve(failure);
      await flush();
      expect(load).toHaveBeenCalledTimes(2);
      pending[1].resolve({ data: "v2", error: null });
      await flush();
      expect(shared).toEqual([
        { status: "fulfilled", value: { data: "v2", error: null } },
        { status: "fulfilled", value: { data: "v2", error: null } },
      ]);
    });

    await runInRequestScope(async () => {
      // A lone reader gets the error value back, and the next reader reads again instead of being served it.
      const lone = track([read("version")]);
      await flush();
      pending[2].resolve(failure);
      await flush();
      expect(lone).toEqual([{ status: "fulfilled", value: failure }]);

      const next = track([read("version")]);
      await flush();
      expect(load).toHaveBeenCalledTimes(4);
      pending[3].resolve({ data: "v2", error: null });
      await flush();
      expect(next).toEqual([{ status: "fulfilled", value: { data: "v2", error: null } }]);
    });
  });
});
