import { createHash } from "node:crypto";

/**
 * A strong entity tag for bytes the server verified: their SHA-256 and the identity of the stored object they were read
 * from (its Storage version, a new one at each upload), so that an object replaced or uploaded again never answers 304 to
 * a copy of the one before, even under the same sealed digest. The identity is hashed: the tag names it without showing it.
 */
export function storedDigestEntityTag(sha256: string, objectIdentity: string) {
  const identity = createHash("sha256").update(objectIdentity).digest("hex").slice(0, 32);
  return `"${sha256.toLowerCase()}-${identity}"`;
}

/**
 * Whether a request's If-None-Match names `tag` (RFC 9110 §13.1.2: a list of tags compared weakly). « * » is not honoured:
 * only a tag this server sent for verified bytes vouches for the copy a browser holds.
 */
export function ifNoneMatchHits(header: string | null, tag: string) {
  if (!header) return false;
  return header.split(",").some((part) => part.trim().replace(/^W\//u, "") === tag);
}
