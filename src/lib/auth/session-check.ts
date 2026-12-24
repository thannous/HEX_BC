import type { AuthError, SupabaseClient, User } from "@supabase/supabase-js";
import { headers } from "next/headers";

import { READ_ONLY_REQUEST_HEADER } from "@/lib/auth/read-only-request";
import type { Database } from "@/types/database";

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
type AuthClient = Pick<SupabaseClient<Database>, "auth">;

// Positive answers of this server instance, keyed by user and session. Never a
// tenant, a membership or a role: those are read per request under RLS.
const remembered = new Map<string, { user: User; askedAt: number }>();
// When a refusal was last heard for a session, oldest first. A positive answer asked
// for before it is not stored: a slow "yes" must not undo a later "no". A marker
// leaves once older than SESSION_CHECK_TTL_MS (an answer asked for before it is then
// too old to reuse anyway), or when MAX_REMEMBERED_SESSIONS newer ones push it out:
// forged tokens with random ids reach Auth too. An evicted marker raises
// refusalFloor, and no answer asked for before the floor is stored for any session.
const refusedAt = new Map<string, number>();
let refusalFloor = -Infinity;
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

// Not unstable_rethrow from next/navigation: that entry creates React contexts when it
// loads, which plain Node under the react-server condition (the Army takeoff command)
// cannot do. Only Next's own "outside a request scope" error means there is no request.
async function currentRequest() {
  try {
    return await headers();
  } catch (error) {
    // Next 16.4.6, throwForMissingRequestStore in work-unit-async-storage.external.js;
    // session-check.no-request.test.ts calls the real headers() to pin it.
    if (error instanceof Error && error.message.includes("was called outside a request scope")) return null;
    throw error;
  }
}

async function askOrReuse(supabase: AuthClient, mayReuse: boolean): Promise<RequestAnswer> {
  const session = await currentSession(supabase);
  // Stored only when Auth named the token's own user, under a key that cannot be shared
  // by another user and session: the entry found here always belongs to this pair.
  const kept = session?.verified ? remembered.get(session.key) : undefined;
  const age = kept ? Date.now() - kept.askedAt : Infinity;
  if (mayReuse && kept && age >= 0 && age < SESSION_CHECK_TTL_MS) {
    return { user: kept.user, error: null, fromAuth: false };
  }

  const askedAt = Date.now();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (session) {
    remembered.delete(session.key);
    // A refusal ends the reuse even when this token could not be verified: forgetting is safe.
    if (!user || error || user.id !== session.userId) refuse(session.key);
    else if (Math.max(refusedAt.get(session.key) ?? -Infinity, refusalFloor) < askedAt) remember(session.key, user, askedAt);
  }
  return { user, error, fromAuth: true };
}

/**
 * User and session named by the request's access token. Only a verified pair, whose
 * signature and expiry checked locally, may reuse an answer; Auth's own positive
 * answer vouches for the token it was asked about, so that answer is stored either way.
 */
async function currentSession(supabase: AuthClient) {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const claims = token ? tokenPart(token, 1) : null;
  if (!token || typeof claims?.sub !== "string" || typeof claims.session_id !== "string") return null;
  // getClaims() itself asks Auth for a symmetric token: such a token goes to getUser() alone.
  const verified = signedWithPublishedKey(token) && !(await supabase.auth.getClaims(token)).error;
  return { key: JSON.stringify([claims.sub, claims.session_id]), userId: claims.sub, verified };
}

function tokenPart(token: string, index: number) {
  try {
    return JSON.parse(Buffer.from(token.split(".")[index], "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

function signedWithPublishedKey(token: string) {
  const header = tokenPart(token, 0);
  return typeof header?.alg === "string" && !header.alg.startsWith("HS") && typeof header.kid === "string" && header.kid !== "";
}

/** How many answers and refusal markers this instance holds: the memory bound. */
export function sessionCheckMemory() {
  return { answers: remembered.size, refusals: refusedAt.size };
}

function refuse(key: string) {
  const now = Date.now();
  for (const [oldKey, heard] of refusedAt) {
    if (now - heard < SESSION_CHECK_TTL_MS) break;
    refusedAt.delete(oldKey);
  }
  refusedAt.delete(key);
  if (refusedAt.size >= MAX_REMEMBERED_SESSIONS) {
    const [oldKey, heard] = refusedAt.entries().next().value!;
    refusedAt.delete(oldKey);
    refusalFloor = Math.max(refusalFloor, heard);
  }
  refusedAt.set(key, now);
}

function remember(key: string, user: User, askedAt: number) {
  // A Map iterates in insertion order, the order Auth answered: the first entry is the oldest.
  remembered.delete(key);
  if (remembered.size >= MAX_REMEMBERED_SESSIONS) remembered.delete(remembered.keys().next().value!);
  remembered.set(key, { user, askedAt });
}
