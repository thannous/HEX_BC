import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

import { askedPage, loginPathFor } from "@/lib/auth/asked-page";
import { READ_ONLY_REQUEST_HEADER } from "@/lib/auth/read-only-request";
import { getSupabasePublicEnv, getSupabaseCookieOptions } from "@/lib/supabase/public-env";

function applySessionResponse(from: NextResponse, to: NextResponse) {
  for (const cookie of from.cookies.getAll()) {
    to.cookies.set(cookie);
  }
  for (const name of ["cache-control", "expires", "pragma"]) {
    const value = from.headers.get(name);
    if (value) to.headers.set(name, value);
  }
  return to;
}

export async function proxy(request: NextRequest) {
  const { supabaseUrl, supabaseAnonKey } = getSupabasePublicEnv();
  // Only a GET or HEAD request may reuse Auth's answer of the last minute about its
  // session (src/lib/auth/session-check.ts). The mark comes from here, never from the client.
  request.headers.delete(READ_ONLY_REQUEST_HEADER);
  if (request.method === "GET" || request.method === "HEAD") request.headers.set(READ_ONLY_REQUEST_HEADER, "1");
  let response = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookieOptions: getSupabaseCookieOptions(),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        const previousResponse = response;
        response = applySessionResponse(previousResponse, NextResponse.next({ request }));
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(name, value, options)
        );
        Object.entries(headers).forEach(([name, value]) => response.headers.set(name, value));
      },
    },
  });

  // getClaims refreshes the session like getUser, then verifies the access token
  // against the project's asymmetric signing keys (cached JWKS) instead of calling
  // Auth on every request, prefetches included. A symmetric token still goes to Auth.
  // Without session cookies it returns no claims and makes no network call.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims ?? null;

  const pathname = request.nextUrl.pathname;

  if (!user && pathname.startsWith("/dashboard")) {
    const redirectResponse = NextResponse.redirect(
      new URL(loginPathFor(request.nextUrl), request.url)
    );
    return applySessionResponse(response, redirectResponse);
  }

  // A valid signature does not prove the account or session still exists. The
  // dashboard checks with Auth (at most a minute ago for a GET, on this instance)
  // and sends such a session back here, so leaving the login page asks Auth too,
  // or the two redirects would loop.
  if (
    user &&
    (pathname === "/login" || pathname === "/signup") &&
    (await supabase.auth.getUser()).data.user
  ) {
    const redirectResponse = NextResponse.redirect(
      new URL(askedPage(request.nextUrl.searchParams.get("next")), request.url)
    );
    return applySessionResponse(response, redirectResponse);
  }

  return response;
}

export const config = {
  // Next clones a matched POST body before invoking proxy. These handlers own authentication,
  // cookie refresh and bounded reads of the original upload stream. Outside this proxy a
  // client can send the read-only mark itself, so their writes ask Auth ("route" cookie mode);
  // src/lib/auth/session-check.test.ts fails when a route is skipped without that guarantee.
  // Files at the root of public/ and public/templates/ need no session.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|templates/|[^/]+\\.(?:svg|png|jpe?g|gif|webp|ico|xlsx)$|api/imports(?:/tabular-pdf/review(?:-file)?)?/?$).*)"],
};
