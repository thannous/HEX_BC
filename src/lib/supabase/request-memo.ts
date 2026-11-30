import "server-only";

import { cache } from "react";

import { scopedSupabaseReadClient } from "@/lib/supabase/read-scope";

type MemoKey = string | number | boolean | null | object;

/**
 * A read answered once per server request for the same arguments (React `cache`: primitives by value, a client by
 * identity; nothing outlives the request), that never holds a failure: when the shared read rejects, its caller gets
 * the rejection and every other reader of it reads again, as each did on its own before. Those new reads are shared
 * again. Outside a React render it is a plain call, and under a background client (`withSupabaseReadClient`) it is
 * never shared.
 */
export function requestMemo<Args extends MemoKey[], Result>(load: (...args: Args) => Promise<Result>) {
  const slotFor = cache((...args: Args): { read?: Promise<Result> } => {
    void args;
    return {};
  });

  function read(...args: Args): Promise<Result> {
    if (scopedSupabaseReadClient()) return load(...args);
    const slot = slotFor(...args);
    if (slot.read) return slot.read.catch(() => read(...args));
    const attempt = load(...args);
    slot.read = attempt;
    attempt.catch(() => {
      if (slot.read === attempt) slot.read = undefined;
    });
    return attempt;
  }

  return read;
}
