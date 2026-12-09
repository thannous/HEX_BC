/**
 * A strong entity tag naming bytes by their digest, and whether a request's If-None-Match names it (RFC 9110 §13.1.2: a
 * list of tags compared weakly, or « * » for any current representation). The tag is a SHA-256 in lower case.
 */
export function digestEntityTag(sha256: string) {
  return `"${sha256.toLowerCase()}"`;
}

export function ifNoneMatchHits(header: string | null, tag: string) {
  if (!header) return false;
  return header.split(",").some((part) => {
    const value = part.trim();
    return value === "*" || value.replace(/^W\//u, "") === tag;
  });
}
