import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/takeoff/async-worker", () => ({ processTakeoffJobAttempt: vi.fn() }));
import { headers } from "next/headers";
import { after } from "next/server";
import { processTakeoffJobAttempt } from "@/lib/takeoff/async-worker";
import { triggerTakeoffJobProcessing } from "@/lib/takeoff/edge-trigger";

beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("CI", ""); vi.stubEnv("VERCEL", ""); vi.stubEnv("MERGEONE_CHATGPT_LOCAL", "1");
  vi.stubEnv("PORT", ""); vi.stubEnv("MERGEONE_DEV_HOSTS", "");
  vi.mocked(headers).mockResolvedValue(new Headers({ host: "127.0.0.1:3000" }) as never);
  vi.mocked(processTakeoffJobAttempt).mockResolvedValue({ should_requeue: false } as never);
});
it("follows worker retry outcomes locally without an Edge invocation", async () => {
  vi.mocked(processTakeoffJobAttempt)
    .mockResolvedValueOnce({ should_requeue: true, requeue_reason: "retry", next_run_in_seconds: 0 } as never)
    .mockResolvedValueOnce({ should_requeue: true, requeue_reason: "retry", next_run_in_seconds: 0 } as never);
  await triggerTakeoffJobProcessing({ jobId: "fixture-job" });
  await (vi.mocked(after).mock.calls[0][0] as () => Promise<void>)();
  expect(vi.mocked(processTakeoffJobAttempt).mock.calls.map(([, options]) => options.trigger)).toEqual(["create", "retry", "retry"]);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
it("schedules a job on the declared HTTPS proxy port only with the matching scheme and port", async () => {
  vi.stubEnv("NODE_ENV", "development");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("PORT", "3019");
  vi.stubEnv("MERGEONE_DEV_HOSTS", "example.test");
  vi.stubEnv("NEXT_PUBLIC_MERGEONE_DEV_HTTPS_ORIGINS", "https://example.test:8443");
  const dispatch = (host: string, protocol: string) => {
    vi.mocked(headers).mockResolvedValue(new Headers({ host, "x-forwarded-proto": protocol }) as never);
    return triggerTakeoffJobProcessing({ jobId: "fixture-job" });
  };
  await expect(dispatch("example.test:8443", "http")).rejects.toThrow();
  await expect(dispatch("example.test:8444", "https")).rejects.toThrow();
  expect(after).not.toHaveBeenCalled();
  await expect(dispatch("example.test:8443", "https")).resolves.toMatchObject({ triggered: true });
  expect(after).toHaveBeenCalledOnce();
  expect(processTakeoffJobAttempt).not.toHaveBeenCalled();
});

it("rejects a foreign host before scheduling or calling any provider", async () => {
  for (const host of ["evil.test", "user@evil.test"]) {
    vi.mocked(headers).mockResolvedValue(new Headers({ host }) as never);
    vi.mocked(after).mockClear();
    await expect(triggerTakeoffJobProcessing({ jobId: "fixture-job" })).rejects.toThrow();
    expect(after).not.toHaveBeenCalled();
  }
});
