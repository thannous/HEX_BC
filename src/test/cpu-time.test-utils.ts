/**
 * The CPU time this thread has used, in milliseconds. A test that bounds the cost of a computation reads this clock:
 * on a busy machine `performance.now()` also counts the time spent waiting for a core.
 */
export function cpuNow(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1_000;
}
