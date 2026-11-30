// Seconds of selected tests, excluding runner setup. Keep the checked ceiling separate
// from schema validation: a slow journey must still be planned with neverTogether.
export const WARNING_SECONDS = 400;
const HARD_SECONDS = 600;
const exceptions = new Map<string, number>();

export function durationCeiling(file: string) {
  return exceptions.get(file) ?? HARD_SECONDS;
}

export function durationWarnings(seconds: Record<string, number>): string[] {
  return Object.entries(seconds).filter(([, value]) => value > WARNING_SECONDS)
    .sort((a, b) => b[1] - a[1])
    .map(([file, value]) => `⚠ ${file} — ${value} s de tests (seuil d’alerte ${WARNING_SECONDS} s).`);
}

/** The targets of e2e.config.ts: the runner keys its timings history by target and file. */
export const ARMY_TARGETS = ["chromium-desktop", "chromium-mobile"];

/**
 * A timings history (e2e « Cache the timings history ») made of the measured seconds. With several workers the
 * runner starts the longest files first, but only from such a history; a fresh checkout has none, its workers take
 * the files in path order, and a serial file with its own development server then starts minutes into the shard
 * and ends it alone. The longest of the files that compile a server starts before every other one, whatever its
 * duration: it compiles before a journey runs rather than under one. A second server file keeps its own duration,
 * so the two workers do not start two compilations at once. A file without a time would start before the timed
 * ones, so every listed file gets one. Advisory: it orders the files and never changes a result.
 */
export function startOrderTimings(
  durations: { seconds: Record<string, number>; defaultSeconds: number; coldServers?: readonly string[] }, files: readonly string[],
) {
  const listed = files.length ? files : Object.keys(durations.seconds);
  const seconds = (file: string) => durations.seconds[file] ?? durations.defaultSeconds;
  const ahead = Math.max(0, ...listed.map(seconds));
  const cold = new Set(durations.coldServers);
  const [first] = listed.filter((file) => cold.has(file)).sort((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1));
  return { schemaVersion: "timings-1", files: Object.fromEntries(ARMY_TARGETS.flatMap((target) => listed.map((file) =>
    [`${target}::${file}`, Math.round((seconds(file) + (file === first ? ahead : 0)) * 1000)]))) };
}

/** A complete measurement requires a single passing attempt for every selected test of the file. */
export function measuredSeconds(results: Record<string, unknown>[]): Record<string, number> {
  const milliseconds = new Map<string, number>();
  const incomplete = new Set<string>();
  for (const result of results) {
    if (result.selected !== true || typeof result.file !== "string") continue;
    const attempts = result.attempts;
    const attempt = Array.isArray(attempts) && attempts.length === 1 ? attempts[0] : undefined;
    if (result.expectedFailure != null || result.status !== "passed" || attempt?.status !== "passed" ||
        attempt.expectedFailure != null || !Number.isSafeInteger(attempt.durationMs) || attempt.durationMs < 0) {
      incomplete.add(result.file);
      continue;
    }
    milliseconds.set(result.file, (milliseconds.get(result.file) ?? 0) + attempt.durationMs);
  }
  return Object.fromEntries([...milliseconds].filter(([file]) => !incomplete.has(file))
    .map(([file, ms]) => [file, Math.max(1, Math.ceil(ms / 1000))]));
}
