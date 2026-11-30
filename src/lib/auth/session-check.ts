import type { AuthError, SupabaseClient, User } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";

import { READ_ONLY_REQUEST_HEADER } from "@/lib/auth/read-only-request";

/**
 * How long a request that only reads may reuse Auth's positive answer about a
 * session, counted from the moment that answer was asked for.
 */
export const SESSION_CHECK_TTL_MS = 60_000;
const MAX_REMEMBERED_SESSIONS = 1_000;

/** "fresh" always asks Auth: changes to membership, roles, collaborators, keys, credentials or money. */
export type SessionCheck = "fresh" | "reuse-on-read";

type AuthAnswer = { user: User | null; error: AuthError | null };
type RequestAnswer = AuthAnswer & { fromAuth: boolean };
type AuthClient = Pick<SupabaseClient, "auth">;

// Positive answers of this server instance, keyed by user and session. Never a
// tenant, a membership or a role: those are read per request under RLS.
const remembered = new Map<string, { user: User; askedAt: number }>();
// When a refusal was last heard for a session. A positive answer asked for before
// it is not stored: a slow "yes" must not undo a later "no".
const refusedAt = new Map<string, number>();
// One answer per request whatever the cookie mode of its client. React cache()
// does not memoize in route handlers; the request headers object does identify it.
const requestAnswers = new WeakMap<object, Promise<RequestAnswer>>();

/**
 * Asks Auth whether the session of this request's cookies is still live. A GET
 * or HEAD request (marked by the proxy) may instead reuse a positive answer of
 * the last SESSION_CHECK_TTL_MS for the same user and session, once the access
 * token of the request has been verified locally against the published signing
 * keys. Anything else, and every symmetric token, asks Auth.
 */
export async function checkSessionWithAuth(supabase: AuthClient, check: SessionCheck): Promise<AuthAnswer> {
  const request = await currentRequest();
  if (!request) {
    // Outside a request (a script, a test) nothing marks a read: ask Auth.
    const { data: { user }, error } = await supabase.auth.getUser();
    return { user, error };
  }
  const mayReuse = check === "reuse-on-read" && request.get(READ_ONLY_REQUEST_HEADER) === "1";
  const earlier = requestAnswers.get(request);
  if (earlier) {
    const { user, error, fromAuth } = await earlier;
    if (fromAuth || mayReuse) return { user, error };
  }
  const answer = askOrReuse(supabase, mayReuse);
  requestAnswers.set(request, answer);
  const { user, error } = await answer;
  return { user, error };
}

async function currentRequest() {
  try {
    return await headers();
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}

async function askOrReuse(supabase: AuthClient, mayReuse: boolean): Promise<RequestAnswer> {
  const session = await verifiedSession(supabase);
  // Stored only when Auth named the token's own user, under a key that cannot be shared
  // by another user and session: the entry found here always belongs to this pair.
  const kept = session && remembered.get(session.key);
  const age = kept ? Date.now() - kept.askedAt : Infinity;
  if (mayReuse && kept && age >= 0 && age < SESSION_CHECK_TTL_MS) {
    return { user: kept.user, error: null, fromAuth: false };
  }

  const askedAt = Date.now();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (session) {
    remembered.delete(session.key);
    if (!user || error || user.id !== session.userId) keep(refusedAt, session.key, Date.now());
    else if ((refusedAt.get(session.key) ?? -Infinity) < askedAt) keep(remembered, session.key, { user, askedAt });
  }
  return { user, error, fromAuth: true };
}

/** User and session of the current access token, when its signature and expiry check locally. */
async function verifiedSession(supabase: AuthClient) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  // getClaims() itself asks Auth for a symmetric token: such a token goes to getUser() alone.
  if (!token || !signedWithPublishedKey(token)) return null;
  const { data: verified, error } = await supabase.auth.getClaims(token);
  const claims = verified?.claims;
  if (error || typeof claims?.sub !== "string" || typeof claims.session_id !== "string") return null;
  return { key: JSON.stringify([claims.sub, claims.session_id]), userId: claims.sub };
}

function signedWithPublishedKey(token: string) {
  try {
    const header = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8"));
    return typeof header.alg === "string" && !header.alg.startsWith("HS") && typeof header.kid === "string" && header.kid !== "";
  } catch {
    return false;
  }
}

function keep<T>(map: Map<string, T>, key: string, value: T) {
  // A Map iterates in insertion order, the order Auth answered: the first entry is the oldest.
  if (map.size >= MAX_REMEMBERED_SESSIONS) map.delete(map.keys().next().value!);
  map.set(key, value);
}
