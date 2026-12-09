import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { notFound } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";

import {
  IDENTICAL_SYMBOLS_LIMITS, identicalSymbolsResponseSchema, type IdenticalSymbolsRequest, type IdenticalSymbolsResponse,
} from "./identical-symbols-contracts";
import type { IdenticalSymbolsReading } from "./identical-symbols-match";
import { getAuthenticatedTakeoffContext } from "./job-read-server";
import { sharedBytes, toInstant } from "./symbol-thread-protocol";
import { identicalSymbolsThread, SymbolThreadStopped } from "./symbol-thread-server";
import { checkAttestedTakeoffPlan, readAttestedTakeoffPlan } from "./vectors/read-server";

/**
 * « Symboles identiques », the server's side (identical-symbols-contracts.ts): read access to the affaire is enough, as
 * nothing is written. The plan is the reading's attested copy, found from the identifiers the client holds, the reading
 * filtered by the member's tenant and the affaire, its copy checked as the attested bytes' route checks it: another
 * tenant's or affaire's plan is not found. Nothing is written to the database or to storage.
 *
 * The rights are checked and the taps ordered here; the page is read and matched in the symbol thread
 * (identical-symbols-pages.ts), which asks this process for the plan's bytes, read with the waiting request's own rights.
 * A request has:
 * - its own deadline (IDENTICAL_SYMBOLS_LIMITS.elapsedMs from its start) and its own abort (the member left, or tapped
 *   again on the same page in the same tab: that newer tap, newer by its arrival, replaces it and takes its place);
 * - a place among at most MAX_WAITING requests per process past their rights check: beyond, the answer is `busy`, at once.
 *   A request aborted leaves its place once the thread has had ANSWER_AFTER_ABORT_MS to answer, even if a step it cannot
 *   interrupt holds the thread; the thread stopped past its grace (symbol-thread-server.ts), its other requests answer `busy`.
 */

const NOT_FOUND = "Plan introuvable.";
/** Requests past their rights check, waiting or computing at once in this process. */
const MAX_WAITING = 6;
/** After its abort, the time a request's call has to answer what it found (a match's copies so far, at its deadline). */
const ANSWER_AFTER_ABORT_MS = 250;

/** The tap computing for a member's tab on a page, and when it arrived: only a newer tap replaces it. */
const computing = new Map<string, { controller: AbortController; arrival: number }>();
let arrivals = 0;
let waiting = 0;

/** For tests: forget every page, request and read under way. */
export function forgetIdenticalSymbolPages() {
  identicalSymbolsThread.terminate();
  for (const { controller } of computing.values()) controller.abort();
  computing.clear();
  arrivals = 0;
  waiting = 0;
}

async function attestedPlan(projectId: string, jobId: string, planFileId: string) {
  const { supabase, tenantId, userId } = await getAuthenticatedTakeoffContext();
  await requireAffaireAccess(projectId, "read");
  const { data: job, error } = await supabase.from("takeoff_jobs").select("id")
    .eq("id", jobId).eq("tenant_id", tenantId).eq("project_id", projectId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire le plan.");
  if (!job) throw notFound(NOT_FOUND);
  const attested = await checkAttestedTakeoffPlan(supabase, tenantId, jobId, planFileId);
  if (!attested.ok) throw notFound(NOT_FOUND);
  return { tenantId, userId, contentHash: attested.contentHash };
}

const empty = (status: IdenticalSymbolsReading["status"]): IdenticalSymbolsReading => ({ status, example: null, occurrences: [] });

export async function findIdenticalSymbols(projectId: string, request: IdenticalSymbolsRequest,
  signal: AbortSignal = new AbortController().signal): Promise<IdenticalSymbolsResponse> {
  const started = performance.now();
  const deadline = started + IDENTICAL_SYMBOLS_LIMITS.elapsedMs;
  // The order taps arrived in, taken before the rights check: a later check's end does not make a tap newer.
  const arrival = ++arrivals;
  // As the attested bytes' route reads them (read-server.ts): identifiers in lower case.
  const [jobId, planFileId, page] = [request.jobId.toLowerCase(), request.planFileId.toLowerCase(), request.page];
  const { tenantId, userId, contentHash } = await attestedPlan(projectId, jobId, planFileId);
  // The member left (or tapped again) while the rights were checked: nothing more is done for this tap.
  if (signal.aborted) return answer(started, empty("limited"));
  const key = `${tenantId}:${contentHash}:${page}`;
  // A newer tap of the same member on the same page in the same tab replaces an older one, and takes its place; an
  // older tap meeting a newer one leaves it be (its client has already dropped it).
  const own = request.tab ? `${userId}:${request.tab}:${key}` : null;
  const replaced = own ? computing.get(own) : undefined;
  if (replaced && replaced.arrival > arrival) return answer(started, empty("limited"));
  replaced?.controller.abort();
  if (!replaced && waiting >= MAX_WAITING) return answer(started, empty("busy"));
  const mine = new AbortController();
  if (own) computing.set(own, { controller: mine, arrival });
  // The answer's deadline, from the request's start, ends its work.
  const timer = setTimeout(() => mine.abort(), Math.max(0, deadline - performance.now()));
  const aborted = AbortSignal.any([signal, mine.signal]);
  waiting++;
  // The bytes, when the thread asks for them: read with this request's rights, shared with the thread without a copy.
  const bytes = () => readAttestedTakeoffPlan(jobId, planFileId).then(sharedBytes, () => null);
  const late = new Promise<null>((resolve) => {
    const settle = () => setTimeout(() => resolve(null), ANSWER_AFTER_ABORT_MS);
    if (aborted.aborted) settle();
    else aborted.addEventListener("abort", settle, { once: true });
  });
  try {
    const reading = await Promise.race([identicalSymbolsThread.call("identical.find",
      { key, request, page, deadline: toInstant(deadline) }, { signal: aborted, callbacks: { bytes } }), late]);
    return answer(started, reading ?? empty("limited"));
  } catch (error) {
    // Nothing a tap asks is worth an error page: a thread stopped held is said `busy` (try again), another failure as such.
    return answer(started, empty(aborted.aborted ? "limited" : error instanceof SymbolThreadStopped ? "busy" : "unreadable"));
  } finally {
    clearTimeout(timer);
    waiting--;
    if (own && computing.get(own)?.controller === mine) computing.delete(own);
  }
}

function answer(started: number, reading: IdenticalSymbolsReading) {
  return identicalSymbolsResponseSchema.parse({ ...reading, elapsedMs: Math.round(performance.now() - started) });
}
