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

it("keeps #697's cap on a failing pass while the gate keeps seeing work", async () => {
  const { gate, seeWork } = closedGate();
  const passes: number[] = [];
  startRecoveryPoll({ intervalMs: 15_000, gate, onError: () => {},
    run: async () => { passes.push(Date.now()); throw new Error("gateway timeout"); } });
  const start = Date.now();
  // A flag that turns true at every pulse (every 30 s) wakes the loop each time.
  for (let at = 30_000; at <= 15 * 60_000; at += 30_000) {
    await vi.advanceTimersByTimeAsync(at - (Date.now() - start));
    seeWork();
  }
  const gaps = passes.slice(1).map((at, index) => at - passes[index]);
  expect(gaps.slice(0, 3)).toEqual([30_000, 60_000, 120_000]);
  expect(new Set(gaps.slice(2))).toEqual(new Set([120_000]));
});

it("returns to its cadence and its first backoff when a woken pass succeeds after a failure", async () => {
  const { gate, seeWork } = closedGate();
  const passes: number[] = [];
  let failing = true;
  startRecoveryPoll({ intervalMs: 15_000, gate, onError: () => {},
    run: async () => { passes.push(Date.now()); if (failing) throw new Error("gateway timeout"); } });
  const start = Date.now();
  // The safety pass at start-up fails; five minutes later, with the database back, the gate sees work.
  await vi.advanceTimersByTimeAsync(300_000);
  failing = false;
  seeWork();
  await vi.advanceTimersByTimeAsync(31_000);
  // A later failure backs off from the interval again (30 s), not from the earlier backoff.
  failing = true;
  await vi.advanceTimersByTimeAsync(50_000);
  expect(passes.map((at) => at - start)).toEqual([15_000, 300_000, 315_000, 330_000, 345_000, 375_000]);
});
