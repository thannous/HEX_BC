/**
 * Set by src/proxy.ts on GET and HEAD requests only, after removing any copy the
 * client sent. A request without it may change data and always asks Auth.
 */
export const READ_ONLY_REQUEST_HEADER = "x-mergeone-read-only";
