import { reportErrorAndWait, type ReportErrorInput } from "@/lib/observability/error-reporter";

const INTERVAL_MS = 60_000;
const MAX_KEYS = 200;

type Sent = { at: number; heldBack: number };

// One table for the whole process: Next loads this module once per bundle.
const TABLE = Symbol.for("mergeone.repeated-reports");
const table = () => (globalThis as { [TABLE]?: Map<string, Sent> })[TABLE] ??= new Map<string, Sent>();

/**
 * Reports a failure that screens reading again and again would repeat with each call: `key` names it, and the same one
 * goes out at most once a minute per process. The next report says how many were held back since. A new failure always
 * goes out at once. Past 200 different ones, the oldest is forgotten, and would simply be sent again.
 *
 * For what a request meets. A report made on purpose uses `reportError`, which holds nothing back.
 */
export async function reportRepeatedError(key: string, input: ReportErrorInput): Promise<void> {
  const sent = table();
  const name = key.slice(0, 1_000);
  const last = sent.get(name);
  const now = Date.now();
  if (last && now - last.at < INTERVAL_MS) {
    last.heldBack += 1;
    return;
  }
  // Removed first, so that the table stays in the order of the reports.
  sent.delete(name);
  if (sent.size >= MAX_KEYS) sent.delete(sent.keys().next().value!);
  sent.set(name, { at: now, heldBack: 0 });
  await reportErrorAndWait(last?.heldBack ? { ...input, context: { ...input.context, held_back: last.heldBack } } : input);
}
