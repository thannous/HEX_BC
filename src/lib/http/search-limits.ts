import { cutToCodeUnits } from "@/lib/text-cut";

/** Keep pasted text out of oversized GET requests, allowing for percent encoding and router headers.
 * Only for search fields whose endpoint does not specify a shorter limit. */
export const URL_SEARCH_MAX_LENGTH = 500;

/** Orders, articles and prices use the same limit for the q parameter. */
export const DIRECTORY_SEARCH_MAX_LENGTH = 200;

/** Saved links bypass the field's maxLength. Use the same term for the request and subsequent links. */
export function directorySearchParams(params: URLSearchParams): URLSearchParams {
  const term = params.get("q");
  if (!term || term.length <= DIRECTORY_SEARCH_MAX_LENGTH) return params;
  const next = new URLSearchParams(params);
  next.set("q", cutToCodeUnits(term.trim(), DIRECTORY_SEARCH_MAX_LENGTH));
  return next;
}
