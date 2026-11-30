import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startRecoveryPoll, type RecoveryGate } from "@/lib/workflows/recovery-poll";

/** A gate that says nothing is due until it sees work, and then wakes the loop as the pulse does. */
function closedGate() {
  let due = false;
  let wake: () => void = () => {};
  const gate: RecoveryGate = { due: () => due, onDue: (waker) => { wake = waker; } };
  return { gate, seeWork: () => { due = true; wake(); } };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

it("runs the follow-up of a pass that found work while the gate says nothing is due", async () => {
  const { gate } = closedGate();
  // The first pass found work and asks to come back in 15 seconds; the second found none.
  const delays = [15_000, 60_000];
  const passes: number[] = [];
  startRecoveryPoll({ intervalMs: 60_000, initialDelayMs: 1_000, gate, onError: () => {},
    run: async () => { passes.push(Date.now()); return delays.shift(); } });
  const start = Date.now();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(passes.map((at) => at - start)).toEqual([1_000, 16_000]);
});

it("keeps the backoff of a failed pass when the gate sees work", async () => {
  const { gate, seeWork } = closedGate();
  const passes: number[] = [];
  startRecoveryPoll({ intervalMs: 15_000, gate, onError: () => {},
    run: async () => { passes.push(Date.now()); throw new Error("gateway timeout"); } });
  const start = Date.now();
  await vi.advanceTimersByTimeAsync(15_000);
  seeWork();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(passes.map((at) => at - start)).toEqual([15_000]);
});
