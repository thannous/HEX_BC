const HOME = "/dashboard";

/** The login page, keeping the dashboard page asked by a signed-out member (`next`), its home left unsaid. */
export function loginPathFor({ pathname, search }: { pathname: string; search: string }) {
  const query = new URLSearchParams(search);
  // Next's own mark on a client navigation, not part of the page asked.
  query.delete("_rsc");
  const asked = pathname + (query.size ? `?${query}` : "");
  return asked === HOME ? "/login" : `/login?${new URLSearchParams({ next: asked })}`;
}

/** The page to open once signed in: the one asked, when it is a dashboard page of this application, else its home. */
export function askedPage(next: string | null) {
  if (!next?.startsWith(HOME)) return HOME;
  const base = "https://app.invalid";
  const url = URL.canParse(next, base) ? new URL(next, base) : null;
  // Read back from the parsed address: « /dashboard/../login » is not a dashboard page.
  if (url?.origin !== base || (url.pathname !== HOME && !url.pathname.startsWith(`${HOME}/`))) return HOME;
  return url.pathname + url.search + url.hash;
}
