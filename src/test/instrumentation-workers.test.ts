import { afterEach, expect, it, vi } from "vitest";

const { starts } = vi.hoisted(() => ({ starts: [] as string[] }));
vi.mock("@/lib/observability/error-reporter", () => ({ installProcessErrorHooks: () => {}, reportErrorAndWait: async () => {} }));
vi.mock("@/lib/workflows/intake-launch-recovery", () => ({ startLocalIntakeRecovery: () => starts.push("intake") }));
vi.mock("@/lib/takeoff/local-retry-recovery", () => ({ startLocalTakeoffRetryRecovery: () => starts.push("takeoff") }));
vi.mock("@/lib/takeoff/launch-request-consumer", () => ({ startLocalTakeoffLaunchConsumer: () => starts.push("launch") }));

afterEach(() => {
  vi.unstubAllEnvs();
  delete (globalThis as { __mergeoneLocalWorkersStarted?: boolean }).__mergeoneLocalWorkersStarted;
});

it("starts one set of worker loops per process when the hook is registered again", async () => {
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NODE_ENV", "development");
  const { register } = await import("@/instrumentation");
  await register();
  vi.resetModules();
  await (await import("@/instrumentation")).register();
  expect(starts).toEqual(["intake", "takeoff", "launch"]);
});
