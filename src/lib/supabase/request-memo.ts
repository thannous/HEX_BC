import "server-only";

import { requestCache } from "@/lib/http/route-request-scope";

import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";

type MemoKey = string | number | boolean | null | object;

/** A read answered with an error value (a Supabase `{ data: null, error }`), carried as a failure inside the memo. */
class FailedAnswer<Result> {
  constructor(readonly answer: Result) {}
}

type Slot<Result> = { read?: Promise<Result>; readers: number };

/**
 * A read answered once per server request for the same arguments (React `cache`, or a Route Handler's call in
 * `runInRouteRequestScope`: primitives by value, a client by identity; nothing outlives the request). Its readers share its outcome. When it fails while several readers wait on
 * it, it is read once more, for all of them together; if that read fails too, every reader gets that failure at once.
 * A lone reader fails on its own read, as before. A failure is never held: a reader arriving after it reads afresh.
 * So, whatever the number of readers, at most two reads and two timeouts.
 *
 * `failed` marks an answer that reports a failure as a value (a Supabase result with `error`): it is retried and
 * released like a rejection, and handed back to its readers as the value it is. Outside a React render and a route's
 * request scope it is a plain call, and under a background client (`withSupabaseReadClient`) it is never shared.
 */
export function requestMemo<Args extends MemoKey[], Result>(
  load: (...args: Args) => Promise<Result>,
  options: { failed?: (answer: Result) => boolean } = {}
) {
  const slotFor = requestCache((...args: Args): Slot<Result> => {
    void args;
    return { readers: 0 };
  });
  const attempt = (args: Args) => load(...args).then((answer) =>
    options.failed?.(answer) ? Promise.reject(new FailedAnswer(answer)) : answer);
  const unwrap = (failure: unknown): Result => {
    if (failure instanceof FailedAnswer) return failure.answer as Result;
    throw failure;
  };

  return (...args: Args): Promise<Result> => {
    if (scopedSupabaseReadClient()) return load(...args);
    const slot = slotFor(...args);
    if (!slot.read) {
      slot.readers = 0;
      // One further attempt only, shared by every reader waiting on the failed one; never a loop.
      const shared = attempt(args).catch((failure: unknown) => slot.readers > 1 ? attempt(args) : Promise.reject(failure));
      slot.read = shared;
      shared.catch(() => {
        if (slot.read === shared) slot.read = undefined;
      });
    }
    slot.readers += 1;
    return slot.read.catch(unwrap);
  };
}
