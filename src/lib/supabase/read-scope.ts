import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/database";

const authenticatedReadClient = new AsyncLocalStorage<SupabaseClient<Database>>();

export function scopedSupabaseReadClient() {
  return authenticatedReadClient.getStore();
}

/** Gives background reads the already authenticated member client without reading Next request cookies there. */
export function withSupabaseReadClient<T>(client: SupabaseClient<Database>, read: () => Promise<T>) {
  return authenticatedReadClient.run(client, read);
}
