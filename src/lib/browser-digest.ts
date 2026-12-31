/** The SHA-256 of bytes as lower-case hex, for the browser: `takeoff/sha256.ts` would bring node:crypto into the page. */
export async function sha256Hex(bytes: ArrayBuffer | Uint8Array) {
  const source = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  // Web Crypto refuses a view on a shared buffer.
  const view = source.buffer instanceof ArrayBuffer
    ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", view));
  return Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
}
